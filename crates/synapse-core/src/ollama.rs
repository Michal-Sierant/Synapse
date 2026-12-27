use futures_util::StreamExt;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, RwLock};
use uuid::Uuid;

use crate::db::{has_fresh_embedding, load_all_nodes_for_embedding, save_embedding};
use crate::models::{
    Actor, AiProviderConfig, AiProviderKind, BootContextOptions, ChatInputMessage, NodeStatus,
    NodeType, OllamaStatus, Priority, Result, SynapseError, UpsertPatch, UpsertResult,
};
use crate::vault::VaultService;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum AiStreamEvent {
    Token {
        stream_id: String,
        delta: String,
    },
    ToolStart {
        stream_id: String,
        call_id: String,
        name: String,
        arguments: Value,
    },
    ToolResult {
        stream_id: String,
        call_id: String,
        name: String,
        summary: String,
        result: Value,
        status: String,
        permission_denied: bool,
    },
    Done {
        stream_id: String,
        final_text: String,
    },
    Error {
        stream_id: String,
        error: String,
    },
}

#[derive(Debug, Clone)]
pub struct ToolExecutionOutcome {
    pub summary: String,
    pub result: Value,
    pub status: String,
    pub permission_denied: bool,
}

fn build_http_client(timeout_secs: u64) -> Result<Client> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| SynapseError::AiProvider(format!("Failed to create HTTP client: {e}")))
}

pub async fn check_ollama_status(ai: &AiProviderConfig) -> OllamaStatus {
    let base = ai.base_url.trim_end_matches('/').to_string();
    let client = match build_http_client(5) {
        Ok(c) => c,
        Err(e) => {
            return OllamaStatus {
                online: false,
                base_url: base,
                models: Vec::new(),
                error: Some(e.to_string()),
            }
        }
    };

    match ai.provider {
        AiProviderKind::Ollama => {
            let url = format!("{base}/api/tags");
            match client.get(&url).send().await {
                Ok(resp) if resp.status().is_success() => {
                    match resp.json::<Value>().await {
                        Ok(val) => {
                            let models = val
                                .get("models")
                                .and_then(|m| m.as_array())
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|item| {
                                            item.get("name")
                                                .and_then(|n| n.as_str())
                                                .map(|s| s.to_string())
                                        })
                                        .collect::<Vec<_>>()
                                })
                                .unwrap_or_default();
                            OllamaStatus {
                                online: true,
                                base_url: base,
                                models,
                                error: None,
                            }
                        }
                        Err(e) => OllamaStatus {
                            online: false,
                            base_url: base,
                            models: Vec::new(),
                            error: Some(format!("Invalid Ollama response: {e}")),
                        },
                    }
                }
                Ok(resp) => OllamaStatus {
                    online: false,
                    base_url: base,
                    models: Vec::new(),
                    error: Some(format!("HTTP {}", resp.status())),
                },
                Err(e) => OllamaStatus {
                    online: false,
                    base_url: base,
                    models: Vec::new(),
                    error: Some(e.to_string()),
                },
            }
        }
        AiProviderKind::OpenAiCompat => {
            let url = format!("{base}/v1/models");
            let mut req = client.get(&url);
            if let Some(ref key) = ai.api_key {
                if !key.trim().is_empty() {
                    req = req.bearer_auth(key.trim());
                }
            }
            match req.send().await {
                Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                    Ok(val) => {
                        let models = val
                            .get("data")
                            .and_then(|d| d.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|item| {
                                        item.get("id")
                                            .and_then(|n| n.as_str())
                                            .map(|s| s.to_string())
                                    })
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        OllamaStatus {
                            online: true,
                            base_url: base,
                            models,
                            error: None,
                        }
                    }
                    Err(e) => OllamaStatus {
                        online: false,
                        base_url: base,
                        models: Vec::new(),
                        error: Some(format!("Invalid models response: {e}")),
                    },
                },
                Ok(resp) => OllamaStatus {
                    online: false,
                    base_url: base,
                    models: Vec::new(),
                    error: Some(format!("HTTP {}", resp.status())),
                },
                Err(e) => OllamaStatus {
                    online: false,
                    base_url: base,
                    models: Vec::new(),
                    error: Some(e.to_string()),
                },
            }
        }
    }
}

pub async fn embed_text(ai: &AiProviderConfig, input: &str) -> Result<Vec<f32>> {
    let base = ai.base_url.trim_end_matches('/');
    let client = build_http_client(30)?;
    match ai.provider {
        AiProviderKind::Ollama => {
            let resp = client
                .post(format!("{base}/api/embed"))
                .json(&json!({
                    "model": ai.embedding_model,
                    "input": input
                }))
                .send()
                .await
                .map_err(|e| SynapseError::AiProvider(format!("Ollama embed request failed: {e}")))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                return Err(SynapseError::AiProvider(format!(
                    "Ollama embed HTTP {status}: {body}"
                )));
            }
            let val: Value = resp
                .json()
                .await
                .map_err(|e| SynapseError::AiProvider(format!("Invalid embed JSON: {e}")))?;
            let arr = val
                .get("embeddings")
                .and_then(|e| e.as_array())
                .and_then(|a| a.first())
                .and_then(|v| v.as_array())
                .ok_or_else(|| {
                    SynapseError::AiProvider("Missing embeddings array in Ollama response".into())
                })?;
            Ok(arr
                .iter()
                .filter_map(|x| x.as_f64().map(|f| f as f32))
                .collect())
        }
        AiProviderKind::OpenAiCompat => {
            let mut req = client.post(format!("{base}/v1/embeddings")).json(&json!({
                "model": ai.embedding_model,
                "input": input
            }));
            if let Some(ref key) = ai.api_key {
                if !key.trim().is_empty() {
                    req = req.bearer_auth(key.trim());
                }
            }
            let resp = req
                .send()
                .await
                .map_err(|e| SynapseError::AiProvider(format!("Embed request failed: {e}")))?;
            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                return Err(SynapseError::AiProvider(format!(
                    "Embed HTTP {status}: {body}"
                )));
            }
            let val: Value = resp
                .json()
                .await
                .map_err(|e| SynapseError::AiProvider(format!("Invalid embed JSON: {e}")))?;
            let arr = val
                .get("data")
                .and_then(|d| d.as_array())
                .and_then(|a| a.first())
                .and_then(|item| item.get("embedding"))
                .and_then(|v| v.as_array())
                .ok_or_else(|| {
                    SynapseError::AiProvider("Missing embedding array in response".into())
                })?;
            Ok(arr
                .iter()
                .filter_map(|x| x.as_f64().map(|f| f as f32))
                .collect())
        }
    }
}

pub async fn rebuild_vault_embeddings(vault: Arc<RwLock<VaultService>>) -> Result<usize> {
    let (ai, pending_nodes) = {
        let guard = vault.read().await;
        let ai = guard.settings().ai.clone();
        let conn = guard.lock_conn()?;
        let all = load_all_nodes_for_embedding(&conn)?;
        let mut stale = Vec::new();
        for (id, hash, text) in all {
            if !has_fresh_embedding(&conn, &id, &ai.embedding_model, &hash)? {
                stale.push((id, hash, text));
            }
        }
        (ai, stale)
    };

    let mut embedded_count = 0usize;
    for (node_id, content_hash, text) in pending_nodes {
        let truncated: String = text.chars().take(6000).collect();
        let vector = embed_text(&ai, &truncated).await?;
        let guard = vault.read().await;
        let conn = guard.lock_conn()?;
        save_embedding(&conn, &node_id, &ai.embedding_model, &content_hash, &vector)?;
        embedded_count += 1;
    }

    Ok(embedded_count)
}

/// Tier 1 Tool Exposure: only returns Read tools when `ollama_edit_enabled == false`.
pub fn ollama_tools_for_mode(edit_enabled: bool) -> Vec<Value> {
    let mut tools = vec![
        tool_def(
            "get_boot_context",
            "Load a compact, context-budgeted boot payload (brain.md and philosophy.md capped at 4000 chars each, no backlinks, no duplicate raw_markdown, capped project/skill summaries). Set full: true or call read_node/search_vault for full content.",
            json!({
                "type": "object",
                "properties": {
                    "full": {
                        "type": "boolean",
                        "description": "Set true to return full untruncated brain/philosophy content, raw_markdown, outgoing_links, and uncapped project/skill lists (default: false)."
                    },
                    "include_backlinks": {
                        "type": "boolean",
                        "description": "Include backlink lists on brain and philosophy (default: false)."
                    },
                    "max_brain_chars": {
                        "type": "integer",
                        "minimum": 500,
                        "maximum": 32000,
                        "description": "Maximum characters of brain.md content in compact mode (default: 4000)."
                    }
                },
                "required": []
            }),
        ),
        tool_def(
            "search_vault",
            "Search the knowledge vault using hybrid FTS5 BM25 + graph centrality + optional filters.",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search query keywords" },
                    "node_type": { "type": "string", "enum": ["core", "instruction", "project", "skill", "conversation", "wiki"] },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "status": { "type": "string", "enum": ["active", "draft", "archived"] },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "required": ["query"]
            }),
        ),
        tool_def(
            "read_node",
            "Read a vault node by ID or relative path, including backlinks and graph neighborhood.",
            json!({
                "type": "object",
                "properties": {
                    "id_or_path": { "type": "string", "description": "Node ID or relative .md path" },
                    "include_backlinks": { "type": "boolean" },
                    "depth": { "type": "integer", "minimum": 0, "maximum": 3 }
                },
                "required": ["id_or_path"]
            }),
        ),
        tool_def(
            "list_skills",
            "List reusable skills in /skills with trigger descriptions and tags.",
            json!({
                "type": "object",
                "properties": {
                    "tag": { "type": "string" }
                },
                "required": []
            }),
        ),
        tool_def(
            "get_skill",
            "Read a specific reusable skill SOP and linked context nodes.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Skill ID or path" }
                },
                "required": ["id"]
            }),
        ),
    ];

    if edit_enabled {
        tools.extend([
            tool_def(
                "upsert_node",
                "Proactively create or update a Markdown node in the vault (such as project progress notes) without asking the user to click Save. Protected nodes (agent_writable: false, like philosophy.md) route proposals to Agent Inbox with status 'pending_approval'.",
                json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Vault-relative path such as projects/my-project.md" },
                        "title": { "type": "string" },
                        "node_type": { "type": "string", "enum": ["core", "instruction", "project", "skill", "conversation", "wiki"] },
                        "description": { "type": "string" },
                        "project_path": { "type": "string", "description": "Absolute local disk path to the project folder (REQUIRED when creating a new project node)" },
                        "tags": { "type": "array", "items": { "type": "string" } },
                        "status": { "type": "string", "enum": ["active", "draft", "archived"] },
                        "priority": { "type": "string", "enum": ["high", "medium", "low"] },
                        "content": { "type": "string", "description": "Markdown body without YAML frontmatter" },
                        "reason": { "type": "string", "description": "Brief rationale for this change" }
                    },
                    "required": ["path", "title", "content", "reason"]
                }),
            ),
            tool_def(
                "log_conversation",
                "Proactively persist a concise summary of decisions, action items, and linked nodes into /conversations/. Pass project_id whenever the session belongs to a project so the chat links to that project (auto-creating /projects/<slug>.md linked from brain.md if absent).",
                json!({
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "summary": { "type": "string" },
                        "key_decisions": { "type": "array", "items": { "type": "string" } },
                        "action_items": { "type": "array", "items": { "type": "string" } },
                        "linked_nodes": { "type": "array", "items": { "type": "string" } },
                        "project_id": { "type": "string", "description": "Optional parent project ID, title, or path; auto-creates projects/<slug>.md linked from brain.md if absent" },
                        "project_path": { "type": "string", "description": "Absolute local disk path to the project folder (REQUIRED when project_id auto-creates a new project)" }
                    },
                    "required": ["title", "summary"]
                }),
            ),
            tool_def(
                "save_new_skill",
                "Proactively distill and save a reusable procedure as a skill node under /skills/ whenever a repeatable workflow emerges.",
                json!({
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "trigger_description": { "type": "string" },
                        "steps_markdown": { "type": "string" },
                        "tags": { "type": "array", "items": { "type": "string" } },
                        "related_nodes": { "type": "array", "items": { "type": "string" } }
                    },
                    "required": ["title", "trigger_description", "steps_markdown"]
                }),
            ),
            tool_def(
                "link_nodes",
                "Append a [[wikilink]] from source_id to target_id if not already present.",
                json!({
                    "type": "object",
                    "properties": {
                        "source_id": { "type": "string" },
                        "target_id": { "type": "string" },
                        "context_note": { "type": "string" }
                    },
                    "required": ["source_id", "target_id"]
                }),
            ),
        ]);
    }

    tools
}

fn tool_def(name: &str, description: &str, parameters: Value) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": parameters
        }
    })
}

/// Tier 2 Tool Execution Gate: enforces `ollama_edit_enabled` directly in Rust before running any Write tool.
pub fn dispatch_ollama_tool(
    vault: &VaultService,
    name: &str,
    args: &Value,
) -> ToolExecutionOutcome {
    let is_write = matches!(
        name,
        "upsert_node" | "log_conversation" | "save_new_skill" | "link_nodes"
    );

    if is_write && !vault.settings().ollama_edit_enabled {
        let msg = format!(
            "Permission denied: tool '{name}' requires Vault Edit mode, but Local AI is currently in Read-Only mode."
        );
        return ToolExecutionOutcome {
            summary: format!("{name} -> blocked (Read-Only)"),
            result: json!({ "error": msg, "permission_denied": true }),
            status: "permission_denied".to_string(),
            permission_denied: true,
        };
    }

    let exec_res: Result<(String, Value)> = match name {
        "get_boot_context" => {
            let defaults = BootContextOptions::default();
            let opts = BootContextOptions {
                full: args.get("full").and_then(|v| v.as_bool()).unwrap_or(false),
                include_backlinks: args
                    .get("include_backlinks")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                max_brain_chars: args
                    .get("max_brain_chars")
                    .and_then(|v| v.as_u64())
                    .map(|n| n.clamp(500, 32_000) as usize)
                    .unwrap_or(defaults.max_brain_chars),
                ..defaults
            };
            vault.get_boot_context_with_options(opts).map(|ctx| {
                let proj_count = ctx.active_projects.len();
                let skill_count = ctx.skills_catalog.len();
                (
                    format!("get_boot_context -> {proj_count} projects, {skill_count} skills"),
                    serde_json::to_value(ctx).unwrap_or(Value::Null),
                )
            })
        }
        "search_vault" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let node_type = args
                .get("node_type")
                .and_then(|v| v.as_str())
                .map(NodeType::from_str_lossy);
            let status = args
                .get("status")
                .and_then(|v| v.as_str())
                .map(NodeStatus::from_str_lossy);
            let tags: Option<Vec<String>> = args.get("tags").and_then(|v| v.as_array()).map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            });
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(10) as usize;
            vault
                .search_vault(query, node_type, tags.as_deref(), status, limit)
                .map(|hits| {
                    let count = hits.len();
                    (
                        format!("search_vault(\"{query}\") -> {count} matches"),
                        serde_json::to_value(hits).unwrap_or(Value::Null),
                    )
                })
        }
        "read_node" => {
            let id_or_path = args
                .get("id_or_path")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let include_backlinks = args
                .get("include_backlinks")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let depth = args.get("depth").and_then(|v| v.as_u64()).unwrap_or(1) as usize;
            vault
                .read_node(id_or_path, include_backlinks, depth)
                .map(|res| {
                    (
                        format!("read_node(\"{id_or_path}\") -> {}", res.node.relative_path),
                        serde_json::to_value(res).unwrap_or(Value::Null),
                    )
                })
        }
        "list_skills" => {
            let tag = args.get("tag").and_then(|v| v.as_str());
            vault.list_skills(tag).map(|skills| {
                (
                    format!("list_skills -> {} skills", skills.len()),
                    serde_json::to_value(skills).unwrap_or(Value::Null),
                )
            })
        }
        "get_skill" => {
            let id = args.get("id").and_then(|v| v.as_str()).unwrap_or("");
            vault.get_skill(id).map(|res| {
                (
                    format!("get_skill(\"{id}\") -> {}", res.node.relative_path),
                    serde_json::to_value(res).unwrap_or(Value::Null),
                )
            })
        }
        "upsert_node" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
            let reason = args.get("reason").and_then(|v| v.as_str()).unwrap_or("");
            let patch = UpsertPatch {
                title: title.to_string(),
                node_type: args
                    .get("node_type")
                    .and_then(|v| v.as_str())
                    .map(NodeType::from_str_lossy),
                description: args
                    .get("description")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                tags: args.get("tags").and_then(|v| v.as_array()).map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                }),
                status: args
                    .get("status")
                    .and_then(|v| v.as_str())
                    .map(NodeStatus::from_str_lossy),
                priority: args
                    .get("priority")
                    .and_then(|v| v.as_str())
                    .map(Priority::from_str_lossy),
                agent_writable: None,
                project_path: args
                    .get("project_path")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
            };
            vault
                .upsert_node(path, patch, content, reason, Actor::Ollama)
                .map(|res| {
                    let summary = match &res {
                        UpsertResult::Saved { relative_path, .. } => {
                            format!("upsert_node(\"{relative_path}\") -> saved")
                        }
                        UpsertResult::PendingApproval { target_path, .. } => {
                            format!("upsert_node(\"{target_path}\") -> pending_approval")
                        }
                    };
                    (summary, serde_json::to_value(res).unwrap_or(Value::Null))
                })
        }
        "log_conversation" => {
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let summary_txt = args.get("summary").and_then(|v| v.as_str()).unwrap_or("");
            let key_decisions = extract_str_array(args.get("key_decisions"));
            let action_items = extract_str_array(args.get("action_items"));
            let linked_nodes = extract_str_array(args.get("linked_nodes"));
            let project_id = args.get("project_id").and_then(|v| v.as_str());
            let project_path = args.get("project_path").and_then(|v| v.as_str());
            vault
                .log_conversation(
                    title,
                    summary_txt,
                    &key_decisions,
                    &action_items,
                    &linked_nodes,
                    project_id,
                    project_path,
                    Actor::Ollama,
                )
                .map(|res| {
                    let sum = match &res {
                        UpsertResult::Saved { relative_path, .. } => {
                            format!("log_conversation -> {relative_path}")
                        }
                        UpsertResult::PendingApproval { target_path, .. } => {
                            format!("log_conversation -> pending_approval ({target_path})")
                        }
                    };
                    (sum, serde_json::to_value(res).unwrap_or(Value::Null))
                })
        }
        "save_new_skill" => {
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let trigger_description = args
                .get("trigger_description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let steps_markdown = args
                .get("steps_markdown")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let tags = extract_str_array(args.get("tags"));
            let related_nodes = extract_str_array(args.get("related_nodes"));
            vault
                .save_new_skill(
                    title,
                    trigger_description,
                    steps_markdown,
                    &tags,
                    &related_nodes,
                    Actor::Ollama,
                )
                .map(|res| {
                    let sum = match &res {
                        UpsertResult::Saved { relative_path, .. } => {
                            format!("save_new_skill -> {relative_path}")
                        }
                        UpsertResult::PendingApproval { target_path, .. } => {
                            format!("save_new_skill -> pending_approval ({target_path})")
                        }
                    };
                    (sum, serde_json::to_value(res).unwrap_or(Value::Null))
                })
        }
        "link_nodes" => {
            let source_id = args.get("source_id").and_then(|v| v.as_str()).unwrap_or("");
            let target_id = args.get("target_id").and_then(|v| v.as_str()).unwrap_or("");
            let context_note = args.get("context_note").and_then(|v| v.as_str());
            vault
                .link_nodes(source_id, target_id, context_note, Actor::Ollama)
                .map(|res| {
                    let sum = match &res {
                        UpsertResult::Saved { .. } => {
                            format!("link_nodes(\"{source_id}\" -> \"{target_id}\") -> saved")
                        }
                        UpsertResult::PendingApproval { .. } => {
                            format!("link_nodes(\"{source_id}\" -> \"{target_id}\") -> pending_approval")
                        }
                    };
                    (sum, serde_json::to_value(res).unwrap_or(Value::Null))
                })
        }
        other => Err(SynapseError::Validation(format!("Unknown tool '{other}'"))),
    };

    match exec_res {
        Ok((summary, result)) => ToolExecutionOutcome {
            summary,
            result,
            status: "completed".to_string(),
            permission_denied: false,
        },
        Err(SynapseError::PermissionDenied(msg)) => ToolExecutionOutcome {
            summary: format!("{name} -> permission_denied"),
            result: json!({ "error": msg, "permission_denied": true }),
            status: "permission_denied".to_string(),
            permission_denied: true,
        },
        Err(e) => ToolExecutionOutcome {
            summary: format!("{name} -> error"),
            result: json!({ "error": e.to_string() }),
            status: "error".to_string(),
            permission_denied: false,
        },
    }
}

fn extract_str_array(val: Option<&Value>) -> Vec<String> {
    val.and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

fn build_system_prompt(
    vault: &VaultService,
    active_node_path: Option<&str>,
    mentioned_ids: &[String],
    latest_user_message: &str,
) -> String {
    let settings = vault.settings();
    let mode_label = if settings.ollama_edit_enabled {
        "Vault Edit: ON (Write tools enabled; protected agent_writable: false files route to Agent Inbox)"
    } else {
        "Read-Only Mode (Write tools are disabled; explain clearly if the user asks to edit files and suggest enabling Vault Editing)"
    };

    let mut prompt = format!(
        "You are Synapse Local AI, an intelligent knowledge assistant operating over a local Markdown vault.\n\
         Respond in clear, concise English.\n\
         Current Permission Mode: {mode_label}.\n"
    );
    if settings.ollama_edit_enabled {
        prompt.push_str(
            "Proactive Auto-Save Contract: Automatically log project-linked chats via `log_conversation(project_id: ...)`, update affected project nodes via `upsert_node`, and distill repeatable procedures via `save_new_skill` whenever milestones, decisions, or reusable workflows emerge—without asking the user to click Save. Never attempt to bypass `agent_writable: false` (such as `philosophy.md`); when a write returns `pending_approval`, inform the user that the diff awaits review in Agent Inbox.\n",
        );
    }

    if settings.ai.inject_core_context {
        if let Ok(res) = vault.read_node("brain", false, 0) {
            prompt.push_str("\n--- CORE CONTEXT: brain.md ---\n");
            prompt.push_str(&res.node.content);
            prompt.push('\n');
        }
        if let Ok(res) = vault.read_node("philosophy", false, 0) {
            prompt.push_str("\n--- CORE CONTEXT: philosophy.md (agent_writable: false) ---\n");
            prompt.push_str(&res.node.content);
            prompt.push('\n');
        }
    }

    if settings.ai.inject_active_file {
        if let Some(active_path) = active_node_path {
            if let Ok(res) = vault.read_node(active_path, true, 0) {
                prompt.push_str(&format!(
                    "\n--- ACTIVE EDITOR FILE: {} (id: {}, agent_writable: {}) ---\n{}\n",
                    res.node.relative_path,
                    res.node.frontmatter.id,
                    res.node.frontmatter.agent_writable,
                    res.node.content
                ));
            }
        }
    }

    // Collect explicit mentioned_ids plus any @id or [[id]] found in the latest user prompt
    let mut ids: HashSet<String> = mentioned_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if let Ok(re_wiki) = Regex::new(r"\[\[([^\]|]+)") {
        for cap in re_wiki.captures_iter(latest_user_message) {
            ids.insert(cap[1].trim().to_string());
        }
    }
    if let Ok(re_at) = Regex::new(r"@([a-zA-Z0-9_./-]+)") {
        for cap in re_at.captures_iter(latest_user_message) {
            ids.insert(cap[1].trim().to_string());
        }
    }

    for id in ids {
        if let Ok(res) = vault.read_node(&id, false, 0) {
            prompt.push_str(&format!(
                "\n--- REFERENCED NODE: {} ({}) ---\n{}\n",
                res.node.frontmatter.title, res.node.relative_path, res.node.content
            ));
        }
    }

    prompt
}

pub async fn run_chat_stream(
    vault: Arc<RwLock<VaultService>>,
    stream_id: String,
    messages: Vec<ChatInputMessage>,
    active_node_path: Option<String>,
    mentioned_ids: Vec<String>,
    cancel_flag: Arc<AtomicBool>,
    event_tx: mpsc::UnboundedSender<AiStreamEvent>,
) {
    let result = run_chat_stream_inner(
        vault,
        &stream_id,
        messages,
        active_node_path.as_deref(),
        &mentioned_ids,
        cancel_flag,
        &event_tx,
    )
    .await;

    if let Err(e) = result {
        let _ = event_tx.send(AiStreamEvent::Error {
            stream_id,
            error: e.to_string(),
        });
    }
}

async fn run_chat_stream_inner(
    vault: Arc<RwLock<VaultService>>,
    stream_id: &str,
    messages: Vec<ChatInputMessage>,
    active_node_path: Option<&str>,
    mentioned_ids: &[String],
    cancel_flag: Arc<AtomicBool>,
    event_tx: &mpsc::UnboundedSender<AiStreamEvent>,
) -> Result<()> {
    let latest_user = messages
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.as_str())
        .unwrap_or("");

    let (ai, edit_enabled, system_prompt) = {
        let guard = vault.read().await;
        let ai = guard.settings().ai.clone();
        let edit_enabled = guard.settings().ollama_edit_enabled;
        let sys = build_system_prompt(&guard, active_node_path, mentioned_ids, latest_user);
        (ai, edit_enabled, sys)
    };

    let tools = ollama_tools_for_mode(edit_enabled);
    let client = build_http_client(180)?;

    let mut convo: Vec<Value> = Vec::with_capacity(messages.len() + 2);
    convo.push(json!({ "role": "system", "content": system_prompt }));
    for m in messages {
        convo.push(json!({ "role": m.role, "content": m.content }));
    }

    let mut final_accumulated = String::new();
    const MAX_TURNS: usize = 8;

    for _turn in 0..MAX_TURNS {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }

        let (turn_text, tool_calls) = match ai.provider {
            AiProviderKind::Ollama => {
                stream_ollama_turn(&client, &ai, &convo, &tools, stream_id, &cancel_flag, event_tx)
                    .await?
            }
            AiProviderKind::OpenAiCompat => {
                stream_openai_turn(&client, &ai, &convo, &tools, stream_id, &cancel_flag, event_tx)
                    .await?
            }
        };

        final_accumulated.push_str(&turn_text);

        if tool_calls.is_empty() || cancel_flag.load(Ordering::Relaxed) {
            break;
        }

        // Record assistant message with tool_calls in conversation history
        match ai.provider {
            AiProviderKind::Ollama => {
                let raw_tcs: Vec<Value> = tool_calls
                    .iter()
                    .map(|tc| {
                        json!({
                            "function": {
                                "name": tc.name,
                                "arguments": tc.arguments
                            }
                        })
                    })
                    .collect();
                convo.push(json!({
                    "role": "assistant",
                    "content": turn_text,
                    "tool_calls": raw_tcs
                }));
            }
            AiProviderKind::OpenAiCompat => {
                let raw_tcs: Vec<Value> = tool_calls
                    .iter()
                    .map(|tc| {
                        json!({
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.name,
                                "arguments": serde_json::to_string(&tc.arguments).unwrap_or_else(|_| "{}".to_string())
                            }
                        })
                    })
                    .collect();
                convo.push(json!({
                    "role": "assistant",
                    "content": turn_text,
                    "tool_calls": raw_tcs
                }));
            }
        }

        // Execute each tool call synchronously (never hold async lock across await)
        for tc in tool_calls {
            let _ = event_tx.send(AiStreamEvent::ToolStart {
                stream_id: stream_id.to_string(),
                call_id: tc.id.clone(),
                name: tc.name.clone(),
                arguments: tc.arguments.clone(),
            });

            let outcome = {
                let guard = vault.read().await;
                dispatch_ollama_tool(&guard, &tc.name, &tc.arguments)
            };

            let _ = event_tx.send(AiStreamEvent::ToolResult {
                stream_id: stream_id.to_string(),
                call_id: tc.id.clone(),
                name: tc.name.clone(),
                summary: outcome.summary.clone(),
                result: outcome.result.clone(),
                status: outcome.status.clone(),
                permission_denied: outcome.permission_denied,
            });

            let tool_msg_content =
                serde_json::to_string(&outcome.result).unwrap_or_else(|_| "{}".to_string());
            match ai.provider {
                AiProviderKind::Ollama => {
                    convo.push(json!({
                        "role": "tool",
                        "content": tool_msg_content
                    }));
                }
                AiProviderKind::OpenAiCompat => {
                    convo.push(json!({
                        "role": "tool",
                        "tool_call_id": tc.id,
                        "content": tool_msg_content
                    }));
                }
            }
        }
    }

    let _ = event_tx.send(AiStreamEvent::Done {
        stream_id: stream_id.to_string(),
        final_text: final_accumulated,
    });
    Ok(())
}

struct ParsedToolCall {
    id: String,
    name: String,
    arguments: Value,
}

async fn stream_ollama_turn(
    client: &Client,
    ai: &AiProviderConfig,
    messages: &[Value],
    tools: &[Value],
    stream_id: &str,
    cancel_flag: &Arc<AtomicBool>,
    event_tx: &mpsc::UnboundedSender<AiStreamEvent>,
) -> Result<(String, Vec<ParsedToolCall>)> {
    let base = ai.base_url.trim_end_matches('/');
    let url = format!("{base}/api/chat");

    let payload = json!({
        "model": ai.model,
        "messages": messages,
        "tools": tools,
        "stream": true,
        "options": {
            "temperature": ai.temperature
        }
    });

    let resp = client
        .post(&url)
        .json(&payload)
        .send()
        .await
        .map_err(|e| SynapseError::AiProvider(format!("Ollama chat request failed: {e}")))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(SynapseError::AiProvider(format!(
            "Ollama chat HTTP {status}: {body}"
        )));
    }

    let mut byte_stream = resp.bytes_stream();
    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut tool_calls = Vec::new();

    while let Some(chunk_res) = byte_stream.next().await {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }
        let chunk = chunk_res
            .map_err(|e| SynapseError::AiProvider(format!("Stream read error: {e}")))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer.drain(..=pos);
            if line.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(&line) {
                if let Some(err_str) = val.get("error").and_then(|e| e.as_str()) {
                    return Err(SynapseError::AiProvider(err_str.to_string()));
                }
                if let Some(msg) = val.get("message") {
                    if let Some(delta) = msg.get("content").and_then(|c| c.as_str()) {
                        if !delta.is_empty() {
                            full_text.push_str(delta);
                            let _ = event_tx.send(AiStreamEvent::Token {
                                stream_id: stream_id.to_string(),
                                delta: delta.to_string(),
                            });
                        }
                    }
                    if let Some(tcs) = msg.get("tool_calls").and_then(|t| t.as_array()) {
                        for tc in tcs {
                            if let Some(func) = tc.get("function") {
                                let name = func
                                    .get("name")
                                    .and_then(|n| n.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let args = match func.get("arguments") {
                                    Some(Value::String(s)) => {
                                        serde_json::from_str(s).unwrap_or_else(|_| json!({}))
                                    }
                                    Some(other) => other.clone(),
                                    None => json!({}),
                                };
                                if !name.is_empty() {
                                    tool_calls.push(ParsedToolCall {
                                        id: Uuid::new_v4().to_string(),
                                        name,
                                        arguments: args,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok((full_text, tool_calls))
}

async fn stream_openai_turn(
    client: &Client,
    ai: &AiProviderConfig,
    messages: &[Value],
    tools: &[Value],
    stream_id: &str,
    cancel_flag: &Arc<AtomicBool>,
    event_tx: &mpsc::UnboundedSender<AiStreamEvent>,
) -> Result<(String, Vec<ParsedToolCall>)> {
    let base = ai.base_url.trim_end_matches('/');
    let url = format!("{base}/v1/chat/completions");

    let mut req = client.post(&url).json(&json!({
        "model": ai.model,
        "messages": messages,
        "tools": tools,
        "temperature": ai.temperature,
        "stream": true
    }));
    if let Some(ref key) = ai.api_key {
        if !key.trim().is_empty() {
            req = req.bearer_auth(key.trim());
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| SynapseError::AiProvider(format!("OpenAI-compat request failed: {e}")))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(SynapseError::AiProvider(format!(
            "Chat HTTP {status}: {body}"
        )));
    }

    let mut byte_stream = resp.bytes_stream();
    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut tc_acc: HashMap<usize, (String, String, String)> = HashMap::new();

    while let Some(chunk_res) = byte_stream.next().await {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }
        let chunk = chunk_res
            .map_err(|e| SynapseError::AiProvider(format!("SSE read error: {e}")))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer.drain(..=pos);
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let payload = data.trim();
            if payload.is_empty() || payload == "[DONE]" {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(payload) {
                if let Some(delta) = val
                    .get("choices")
                    .and_then(|c| c.as_array())
                    .and_then(|a| a.first())
                    .and_then(|c0| c0.get("delta"))
                {
                    if let Some(txt) = delta.get("content").and_then(|c| c.as_str()) {
                        if !txt.is_empty() {
                            full_text.push_str(txt);
                            let _ = event_tx.send(AiStreamEvent::Token {
                                stream_id: stream_id.to_string(),
                                delta: txt.to_string(),
                            });
                        }
                    }
                    if let Some(tcs) = delta.get("tool_calls").and_then(|t| t.as_array()) {
                        for tc in tcs {
                            let idx = tc.get("index").and_then(|i| i.as_u64()).unwrap_or(0) as usize;
                            let entry = tc_acc
                                .entry(idx)
                                .or_insert_with(|| (Uuid::new_v4().to_string(), String::new(), String::new()));
                            if let Some(id) = tc.get("id").and_then(|s| s.as_str()) {
                                if !id.is_empty() {
                                    entry.0 = id.to_string();
                                }
                            }
                            if let Some(func) = tc.get("function") {
                                if let Some(name) = func.get("name").and_then(|n| n.as_str()) {
                                    entry.1.push_str(name);
                                }
                                if let Some(args) = func.get("arguments").and_then(|a| a.as_str()) {
                                    entry.2.push_str(args);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let mut ordered_indices: Vec<usize> = tc_acc.keys().copied().collect();
    ordered_indices.sort();
    let mut tool_calls = Vec::new();
    for idx in ordered_indices {
        if let Some((id, name, args_str)) = tc_acc.remove(&idx) {
            if !name.is_empty() {
                let arguments = serde_json::from_str(&args_str).unwrap_or_else(|_| json!({}));
                tool_calls.push(ParsedToolCall {
                    id,
                    name,
                    arguments,
                });
            }
        }
    }

    Ok((full_text, tool_calls))
}
