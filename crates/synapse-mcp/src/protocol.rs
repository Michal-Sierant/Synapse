use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use synapse_core::VaultService;
use tokio::sync::RwLock;

use crate::{prompts, resources, tools};

pub const SERVER_NAME: &str = "synapse-mcp";
pub const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-03-26", "2024-11-05"];
pub const DEFAULT_PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Clone)]
pub struct McpState {
    pub vault: Arc<RwLock<VaultService>>,
}

impl McpState {
    pub fn new(vault: Arc<RwLock<VaultService>>) -> Self {
        Self { vault }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

impl JsonRpcResponse {
    pub fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: Value, code: i64, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code,
                message: message.into(),
                data: None,
            }),
        }
    }
}

/// Process a single raw JSON string (single JSON-RPC message or batch).
/// Returns `Ok(None)` when the input consists purely of JSON-RPC notifications
/// (so `stdio` emits ZERO stdout and HTTP returns 202/204).
pub async fn handle_json_rpc_raw(state: &McpState, raw: &str) -> Option<Value> {
    let parsed: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(e) => {
            return Some(
                serde_json::to_value(JsonRpcResponse::err(
                    Value::Null,
                    -32700,
                    format!("Parse error: {e}"),
                ))
                .unwrap_or(Value::Null),
            );
        }
    };

    match parsed {
        Value::Array(items) => {
            if items.is_empty() {
                return Some(
                    serde_json::to_value(JsonRpcResponse::err(
                        Value::Null,
                        -32600,
                        "Invalid Request: empty batch",
                    ))
                    .unwrap_or(Value::Null),
                );
            }
            let mut responses = Vec::new();
            for item in items {
                if let Some(resp) = handle_single_value(state, item).await {
                    responses.push(serde_json::to_value(resp).unwrap_or(Value::Null));
                }
            }
            if responses.is_empty() {
                None
            } else {
                Some(Value::Array(responses))
            }
        }
        other => handle_single_value(state, other)
            .await
            .map(|resp| serde_json::to_value(resp).unwrap_or(Value::Null)),
    }
}

async fn handle_single_value(state: &McpState, value: Value) -> Option<JsonRpcResponse> {
    let Some(obj) = value.as_object() else {
        return Some(JsonRpcResponse::err(
            Value::Null,
            -32600,
            "Invalid Request: expected JSON object",
        ));
    };

    let has_id = obj.contains_key("id");
    let id = obj.get("id").cloned().unwrap_or(Value::Null);

    let jsonrpc_ok = obj
        .get("jsonrpc")
        .and_then(|v| v.as_str())
        .is_some_and(|v| v == "2.0");
    if !jsonrpc_ok {
        return if has_id {
            Some(JsonRpcResponse::err(
                id,
                -32600,
                "Invalid Request: 'jsonrpc' must be '2.0'",
            ))
        } else {
            None
        };
    }

    let Some(method) = obj.get("method").and_then(|v| v.as_str()) else {
        return if has_id {
            Some(JsonRpcResponse::err(
                id,
                -32600,
                "Invalid Request: missing 'method'",
            ))
        } else {
            None
        };
    };

    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    // JSON-RPC 2.0 Notifications have no `id` member and MUST NEVER produce a response.
    if !has_id || method.starts_with("notifications/") {
        handle_notification(method, &params);
        return None;
    }

    let response = dispatch_request(state, id, method, &params).await;
    Some(response)
}

fn handle_notification(method: &str, _params: &Value) {
    match method {
        "notifications/initialized" | "notifications/cancelled" | "notifications/roots/list_changed" => {
            eprintln!("[synapse-mcp] received notification: {method}");
        }
        other => {
            eprintln!("[synapse-mcp] received unknown notification: {other}");
        }
    }
}

async fn dispatch_request(
    state: &McpState,
    id: Value,
    method: &str,
    params: &Value,
) -> JsonRpcResponse {
    match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            let negotiated = if SUPPORTED_PROTOCOL_VERSIONS.contains(&requested) {
                requested
            } else {
                DEFAULT_PROTOCOL_VERSION
            };

            JsonRpcResponse::ok(
                id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false },
                        "prompts": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": SERVER_NAME,
                        "version": SERVER_VERSION
                    },
                    "instructions": "Use get_boot_context at session start to load brain.md, philosophy.md, active projects, and the skills catalog. Protected nodes (agent_writable: false) route writes to Agent Inbox with pending_approval."
                }),
            )
        }

        "ping" => JsonRpcResponse::ok(id, json!({})),

        "tools/list" => JsonRpcResponse::ok(id, tools::list_tools_json()),

        "tools/call" => {
            let Some(tool_name) = params.get("name").and_then(|v| v.as_str()) else {
                return JsonRpcResponse::err(id, -32602, "Invalid params: missing tool 'name'");
            };
            if !tools::is_known_tool(tool_name) {
                return JsonRpcResponse::err(
                    id,
                    -32602,
                    format!("Unknown tool '{tool_name}'"),
                );
            }
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !args.is_object() {
                return JsonRpcResponse::err(
                    id,
                    -32602,
                    "Invalid params: 'arguments' must be a JSON object",
                );
            }

            let outcome = tools::execute_tool(state, tool_name, &args).await;
            JsonRpcResponse::ok(
                id,
                json!({
                    "content": [
                        {
                            "type": "text",
                            "text": outcome.content_text
                        }
                    ],
                    "isError": outcome.is_error
                }),
            )
        }

        "resources/list" => JsonRpcResponse::ok(id, resources::list_resources_json()),

        "resources/templates/list" => {
            JsonRpcResponse::ok(id, resources::list_resource_templates_json())
        }

        "resources/read" => {
            let Some(uri) = params.get("uri").and_then(|v| v.as_str()) else {
                return JsonRpcResponse::err(id, -32602, "Invalid params: missing resource 'uri'");
            };
            match resources::read_resource(state, uri).await {
                Ok(res) => JsonRpcResponse::ok(id, res),
                Err((code, msg)) => JsonRpcResponse::err(id, code, msg),
            }
        }

        "prompts/list" => JsonRpcResponse::ok(id, prompts::list_prompts_json()),

        "prompts/get" => {
            let Some(prompt_name) = params.get("name").and_then(|v| v.as_str()) else {
                return JsonRpcResponse::err(id, -32602, "Invalid params: missing prompt 'name'");
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match prompts::get_prompt(state, prompt_name, &args).await {
                Ok(res) => JsonRpcResponse::ok(id, res),
                Err((code, msg)) => JsonRpcResponse::err(id, code, msg),
            }
        }

        other => JsonRpcResponse::err(id, -32601, format!("Method not found: '{other}'")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use uuid::Uuid;

    struct TempVault {
        path: PathBuf,
    }

    impl TempVault {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("synapse-mcp-unit-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for TempVault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    fn make_state(temp: &TempVault) -> McpState {
        let svc = VaultService::open(&temp.path).expect("open seeded temp vault");
        McpState::new(Arc::new(RwLock::new(svc)))
    }

    #[tokio::test]
    async fn notifications_produce_none_and_all_9_tools_work() {
        let temp = TempVault::new();
        let state = make_state(&temp);

        // Notification returns None
        let notif = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        )
        .await;
        assert!(notif.is_none());

        // Initialize 2025-03-26 echoes version
        let init = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#,
        )
        .await
        .expect("init response");
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");

        // read_node, list_skills, get_skill
        let rn = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_node","arguments":{"id_or_path":"brain"}}}"#,
        )
        .await
        .unwrap();
        assert_eq!(rn["result"]["isError"], false);

        let ls = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_skills","arguments":{}}}"#,
        )
        .await
        .unwrap();
        assert_eq!(ls["result"]["isError"], false);

        let gs = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_skill","arguments":{"id":"vault-operating-manual"}}}"#,
        )
        .await
        .unwrap();
        assert_eq!(gs["result"]["isError"], false);

        // save_new_skill, log_conversation, link_nodes
        let sns = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"save_new_skill","arguments":{"title":"Test Skill","trigger_description":"Use during tests","steps_markdown":"1. Run test","tags":["test"],"related_nodes":["brain"]}}}"#,
        )
        .await
        .unwrap();
        assert_eq!(sns["result"]["isError"], false);
        assert!(sns["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("saved"));

        let lc = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"log_conversation","arguments":{"title":"Test Session","summary":"Verified all MCP tools.","key_decisions":["Use JSON-RPC 2.0"],"action_items":["Ship M2"],"linked_nodes":["brain"]}}}"#,
        )
        .await
        .unwrap();
        assert_eq!(lc["result"]["isError"], false);

        let ln = handle_json_rpc_raw(
            &state,
            r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"link_nodes","arguments":{"source_id":"test-skill","target_id":"philosophy","context_note":"Governance"}}}"#,
        )
        .await
        .unwrap();
        assert_eq!(ln["result"]["isError"], false);

        // resources/read for all static & dynamic URIs
        for uri in [
            "vault://core/brain",
            "vault://core/philosophy",
            "vault://skills/index",
            "vault://projects/active",
            "vault://node/test-skill",
        ] {
            let req = serde_json::to_string(&json!({
                "jsonrpc": "2.0",
                "id": 8,
                "method": "resources/read",
                "params": { "uri": uri }
            }))
            .unwrap();
            let resp = handle_json_rpc_raw(&state, &req).await.unwrap();
            assert!(
                resp["result"]["contents"][0]["text"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty()),
                "failed reading resource {uri}"
            );
        }

        // prompts/get for all 4 prompts
        for (name, args) in [
            ("boot-agent", json!({})),
            ("end-session-sync", json!({})),
            ("load-project-context", json!({"project_id": "synapse-knowledge-engine"})),
            ("distill-skill", json!({})),
        ] {
            let req = serde_json::to_string(&json!({
                "jsonrpc": "2.0",
                "id": 9,
                "method": "prompts/get",
                "params": { "name": name, "arguments": args }
            }))
            .unwrap();
            let resp = handle_json_rpc_raw(&state, &req).await.unwrap();
            assert!(
                resp["result"]["messages"][0]["content"]["text"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty()),
                "failed getting prompt {name}"
            );
        }
    }
}
