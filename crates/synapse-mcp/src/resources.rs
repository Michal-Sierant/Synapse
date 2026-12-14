use serde_json::{json, Value};
use synapse_core::models::{NodeStatus, NodeType};

use crate::protocol::McpState;

pub fn list_resources_json() -> Value {
    json!({
        "resources": [
            {
                "uri": "vault://core/brain",
                "name": "Brain — Core Knowledge Map",
                "description": "Primary entry point, active focus, project index, and navigation map for the vault.",
                "mimeType": "text/markdown"
            },
            {
                "uri": "vault://core/philosophy",
                "name": "Philosophy — Agent Constitution",
                "description": "Non-negotiable operating principles, autonomy boundaries, and knowledge integrity rules.",
                "mimeType": "text/markdown"
            },
            {
                "uri": "vault://skills/index",
                "name": "Skills Catalog Index",
                "description": "JSON index of all reusable skills in /skills/ with trigger descriptions, tags, and priorities.",
                "mimeType": "application/json"
            },
            {
                "uri": "vault://projects/active",
                "name": "Active Projects Index",
                "description": "JSON index of all active project nodes in the vault.",
                "mimeType": "application/json"
            },
            {
                "uri": "vault://node/{id}",
                "name": "Vault Node by ID",
                "description": "Template URI to read any vault Markdown node by its ID or relative slug.",
                "mimeType": "text/markdown"
            }
        ]
    })
}

pub fn list_resource_templates_json() -> Value {
    json!({
        "resourceTemplates": [
            {
                "uriTemplate": "vault://node/{id}",
                "name": "Vault Node by ID",
                "description": "Read any vault node by its ID or relative slug.",
                "mimeType": "text/markdown"
            }
        ]
    })
}

fn decode_percent(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub async fn read_resource(state: &McpState, uri: &str) -> Result<Value, (i64, String)> {
    let vault = state.vault.read().await;

    match uri {
        "vault://core/brain" => {
            let res = vault
                .read_node("brain", true, 0)
                .map_err(|e| (-32002, format!("Failed to read brain.md: {e}")))?;
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "text/markdown",
                        "text": res.node.raw_markdown
                    }
                ]
            }))
        }
        "vault://core/philosophy" => {
            let res = vault
                .read_node("philosophy", true, 0)
                .map_err(|e| (-32002, format!("Failed to read philosophy.md: {e}")))?;
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "text/markdown",
                        "text": res.node.raw_markdown
                    }
                ]
            }))
        }
        "vault://skills/index" => {
            let skills = vault
                .list_skills(None)
                .map_err(|e| (-32603, format!("Failed to list skills: {e}")))?;
            let text = serde_json::to_string_pretty(&skills)
                .map_err(|e| (-32603, format!("Serialization error: {e}")))?;
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": text
                    }
                ]
            }))
        }
        "vault://projects/active" => {
            let all = vault
                .list_nodes()
                .map_err(|e| (-32603, format!("Failed to list active projects: {e}")))?;
            let active_projects: Vec<_> = all
                .into_iter()
                .filter(|n| n.node_type == NodeType::Project && n.status == NodeStatus::Active)
                .collect();
            let text = serde_json::to_string_pretty(&active_projects)
                .map_err(|e| (-32603, format!("Serialization error: {e}")))?;
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": text
                    }
                ]
            }))
        }
        _ if uri.starts_with("vault://node/") => {
            let raw_id = &uri["vault://node/".len()..];
            let decoded_id = decode_percent(raw_id);
            let trimmed = decoded_id.trim();
            if trimmed.is_empty() || trimmed == "{id}" {
                return Err((
                    -32602,
                    "Resource URI 'vault://node/{id}' requires a concrete node ID or slug."
                        .to_string(),
                ));
            }
            let res = vault
                .read_node(trimmed, true, 0)
                .map_err(|e| (-32002, format!("Resource not found '{uri}': {e}")))?;
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "text/markdown",
                        "text": res.node.raw_markdown
                    }
                ]
            }))
        }
        _ => Err((-32002, format!("Unknown resource URI: '{uri}'"))),
    }
}
