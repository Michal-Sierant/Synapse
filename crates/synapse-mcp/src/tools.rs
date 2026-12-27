use serde_json::{json, Value};
use synapse_core::models::{
    Actor, BootContextOptions, NodeStatus, NodeType, Priority, SynapseError, UpsertPatch,
    UpsertResult,
};
use synapse_core::ollama::embed_text;

use crate::protocol::McpState;

#[derive(Debug, Clone)]
pub struct ToolCallOutcome {
    pub content_text: String,
    pub is_error: bool,
}

pub fn list_tools_json() -> Value {
    json!({
        "tools": [
            {
                "name": "get_boot_context",
                "description": "Load a compact, context-budgeted boot payload (brain.md and philosophy.md capped at 4000 chars each, no backlinks, no duplicate raw_markdown, capped project/skill summaries, pending Agent Inbox count, and active permission flags). Pass full: true or use read_node/search_vault for full content.",
                "inputSchema": {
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
                    "required": [],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Get Boot Context",
                    "readOnlyHint": true,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            },
            {
                "name": "search_vault",
                "description": "Search across the local knowledge vault using hybrid FTS5 BM25 ranking, graph centrality, priority boosts, optional semantic embeddings, and metadata filters.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "Search keywords or phrase (can be empty when filtering by node_type, tags, or status)."
                        },
                        "node_type": {
                            "type": "string",
                            "enum": ["core", "instruction", "project", "skill", "conversation", "wiki"],
                            "description": "Optional filter by node type."
                        },
                        "tags": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Optional list of tags; matching nodes must include all specified tags."
                        },
                        "status": {
                            "type": "string",
                            "enum": ["active", "draft", "archived"],
                            "description": "Optional filter by node status."
                        },
                        "limit": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 100,
                            "description": "Maximum number of search results to return (default: 10)."
                        }
                    },
                    "required": ["query"],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Search Vault",
                    "readOnlyHint": true,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            },
            {
                "name": "read_node",
                "description": "Read a vault Markdown node by its ID or vault-relative path, along with parsed YAML frontmatter, outgoing wikilinks, incoming backlinks, and optional N-hop neighborhood summaries.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id_or_path": {
                            "type": "string",
                            "description": "Node ID (e.g., 'brain', 'philosophy') or relative path (e.g., 'projects/synapse-knowledge-engine.md')."
                        },
                        "include_backlinks": {
                            "type": "boolean",
                            "description": "Whether to include incoming backlink snippets (default: true)."
                        },
                        "depth": {
                            "type": "integer",
                            "minimum": 0,
                            "maximum": 3,
                            "description": "Graph neighborhood traversal depth in hops (0 to 3, default: 1)."
                        }
                    },
                    "required": ["id_or_path"],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Read Node",
                    "readOnlyHint": true,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            },
            {
                "name": "list_skills",
                "description": "List all reusable skill SOPs in /skills/ with their IDs, titles, trigger descriptions, tags, and priorities.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "tag": {
                            "type": "string",
                            "description": "Optional tag filter (case-insensitive)."
                        }
                    },
                    "required": [],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "List Skills",
                    "readOnlyHint": true,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            },
            {
                "name": "get_skill",
                "description": "Read the full Standard Operating Procedure (SOP) and linked context nodes for a specific skill by ID or path.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": {
                            "type": "string",
                            "description": "Skill node ID (e.g., 'vault-operating-manual') or relative path."
                        }
                    },
                    "required": ["id"],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Get Skill",
                    "readOnlyHint": true,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            },
            {
                "name": "upsert_node",
                "description": "Proactively create or update a Markdown node in the vault (such as project progress notes) without asking the user to click Save (open desktop editors sync MCP writes live). Existing IDs, agent_writable flags, project_path, and omitted optional frontmatter fields are preserved. REQUIRED for new project nodes (type: 'project' or 'projects/*.md'): you MUST pass 'project_path' (the absolute folder path on disk where the project codebase lives) so agents in other conversations can locate it. Protected nodes (agent_writable: false, such as philosophy.md) and inbox_only vaults route proposals to Agent Inbox and return status 'pending_approval'.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": {
                            "type": "string",
                            "description": "Vault-relative Markdown path (e.g., 'projects/my-project.md' or 'philosophy.md')."
                        },
                        "title": {
                            "type": "string",
                            "description": "Human-readable node title."
                        },
                        "node_type": {
                            "type": "string",
                            "enum": ["core", "instruction", "project", "skill", "conversation", "wiki"],
                            "description": "Optional node type; inferred from folder or preserved from existing node if omitted."
                        },
                        "description": {
                            "type": "string",
                            "description": "Optional concise summary of the node's purpose."
                        },
                        "project_path": {
                            "type": "string",
                            "description": "Absolute local disk path to the project workspace (e.g., 'D:\\\\my-project'). REQUIRED when creating a new project node so future agents know where the codebase lives."
                        },
                        "tags": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Optional list of tags."
                        },
                        "status": {
                            "type": "string",
                            "enum": ["active", "draft", "archived"],
                            "description": "Optional lifecycle status."
                        },
                        "priority": {
                            "type": "string",
                            "enum": ["high", "medium", "low"],
                            "description": "Optional search ranking priority."
                        },
                        "content": {
                            "type": "string",
                            "description": "Markdown body content (without YAML frontmatter)."
                        },
                        "reason": {
                            "type": "string",
                            "description": "Concise rationale for creating or updating this node (shown in Agent Inbox diffs when approval is required)."
                        }
                    },
                    "required": ["path", "title", "content", "reason"],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Upsert Node",
                    "readOnlyHint": false,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            },
            {
                "name": "log_conversation",
                "description": "Proactively record a concise, high-signal session summary under /conversations/YYYY-MM-DD-<slug>.md with key decisions, action items, and [[wikilinks]]—without asking the user to click Save. Pass project_id whenever the session belongs to a project so the chat nests under that project (auto-creating projects/<slug>.md linked from brain.md if absent). Protected or inbox_only targets route to Agent Inbox with status 'pending_approval'.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "title": {
                            "type": "string",
                            "description": "Short descriptive session title."
                        },
                        "summary": {
                            "type": "string",
                            "description": "Concise narrative summary of the session outcomes."
                        },
                        "key_decisions": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Optional list of key architectural or product decisions made."
                        },
                        "action_items": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Optional list of follow-up tasks."
                        },
                        "linked_nodes": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Optional list of related node IDs to link via [[wikilinks]]."
                        },
                        "project_id": {
                            "type": "string",
                            "description": "Optional parent project ID, title, or path; auto-creates projects/<slug>.md linked from brain.md if absent and prepends [[<project_id>]] to ## Related Nodes."
                        },
                        "project_path": {
                            "type": "string",
                            "description": "Absolute local disk path to the project workspace (e.g., 'D:\\\\my-project'). REQUIRED when project_id refers to a brand-new project that does not yet exist in the vault."
                        }
                    },
                    "required": ["title", "summary"],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Log Conversation",
                    "readOnlyHint": false,
                    "destructiveHint": false,
                    "idempotentHint": false,
                    "openWorldHint": false
                }
            },
            {
                "name": "save_new_skill",
                "description": "Proactively distill and persist a reusable workflow or debugging playbook as a skill node under /skills/<slug>.md whenever a repeatable procedure emerges—without asking the user to click Save. Protected or inbox_only targets route to Agent Inbox with status 'pending_approval'.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "title": {
                            "type": "string",
                            "description": "Clear skill title."
                        },
                        "trigger_description": {
                            "type": "string",
                            "description": "Specific trigger condition explaining when future agents should apply this skill."
                        },
                        "steps_markdown": {
                            "type": "string",
                            "description": "Numbered or structured Markdown steps for the procedure."
                        },
                        "tags": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Optional tags for categorizing the skill."
                        },
                        "related_nodes": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Optional list of related node IDs to link via [[wikilinks]]."
                        }
                    },
                    "required": ["title", "trigger_description", "steps_markdown"],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Save New Skill",
                    "readOnlyHint": false,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            },
            {
                "name": "link_nodes",
                "description": "Append a [[wikilink]] from source_id to target_id if not already linked. Respects agent_writable and MCP permission policies.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "source_id": {
                            "type": "string",
                            "description": "ID or relative path of the source node where the link will be added."
                        },
                        "target_id": {
                            "type": "string",
                            "description": "ID or relative path of the target node to link to."
                        },
                        "context_note": {
                            "type": "string",
                            "description": "Optional short explanation appended alongside the link."
                        }
                    },
                    "required": ["source_id", "target_id"],
                    "additionalProperties": false
                },
                "annotations": {
                    "title": "Link Nodes",
                    "readOnlyHint": false,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            }
        ]
    })
}

pub fn is_known_tool(name: &str) -> bool {
    matches!(
        name,
        "get_boot_context"
            | "search_vault"
            | "read_node"
            | "list_skills"
            | "get_skill"
            | "upsert_node"
            | "log_conversation"
            | "save_new_skill"
            | "link_nodes"
    )
}

fn require_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("Missing required string argument '{key}'"))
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

fn format_synapse_error(err: SynapseError) -> ToolCallOutcome {
    match err {
        SynapseError::PermissionDenied(msg) => ToolCallOutcome {
            content_text: json!({
                "error": msg,
                "permission_denied": true
            })
            .to_string(),
            is_error: true,
        },
        other => ToolCallOutcome {
            content_text: json!({
                "error": other.to_string()
            })
            .to_string(),
            is_error: true,
        },
    }
}

fn serialize_upsert_result(res: UpsertResult) -> ToolCallOutcome {
    match serde_json::to_string_pretty(&res) {
        Ok(text) => ToolCallOutcome {
            content_text: text,
            is_error: false,
        },
        Err(e) => ToolCallOutcome {
            content_text: json!({ "error": e.to_string() }).to_string(),
            is_error: true,
        },
    }
}

pub async fn execute_tool(state: &McpState, name: &str, args: &Value) -> ToolCallOutcome {
    // Dynamically reload .synapse/settings.json on every tools/call so UI permission changes apply immediately.
    let ai_for_embed = {
        let mut vault = state.vault.write().await;
        if let Err(e) = vault.reload_settings() {
            eprintln!("[synapse-mcp] warning: failed to reload settings.json: {e}");
        }
        let cfg = vault.settings().ai.clone();
        if name == "search_vault" && cfg.embeddings_enabled {
            Some(cfg)
        } else {
            None
        }
    };

    // Optionally compute query embedding outside of any lock so no lock is held across .await.
    let query_embedding = if let Some(ai_cfg) = ai_for_embed {
        let query_str = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
        if !query_str.trim().is_empty() {
            embed_text(&ai_cfg, query_str).await.ok()
        } else {
            None
        }
    } else {
        None
    };

    let vault = state.vault.write().await;

    match name {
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
            match vault.get_boot_context_with_options(opts) {
                Ok(ctx) => ToolCallOutcome {
                    content_text: serde_json::to_string_pretty(&ctx).unwrap_or_else(|_| "{}".into()),
                    is_error: false,
                },
                Err(e) => format_synapse_error(e),
            }
        }

        "search_vault" => {
            let query = match require_str(args, "query") {
                Ok(q) => q,
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let node_type = args
                .get("node_type")
                .and_then(|v| v.as_str())
                .map(NodeType::from_str_lossy);
            let status = args
                .get("status")
                .and_then(|v| v.as_str())
                .map(NodeStatus::from_str_lossy);
            let tags = args.get("tags").and_then(|v| v.as_array()).map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect::<Vec<_>>()
            });
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(10)
                .clamp(1, 100) as usize;

            match vault.search_vault_with_embedding(
                query,
                node_type,
                tags.as_deref(),
                status,
                limit,
                query_embedding.as_deref(),
            ) {
                Ok(hits) => ToolCallOutcome {
                    content_text: serde_json::to_string_pretty(&hits)
                        .unwrap_or_else(|_| "[]".into()),
                    is_error: false,
                },
                Err(e) => format_synapse_error(e),
            }
        }

        "read_node" => {
            let id_or_path = match require_str(args, "id_or_path") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'id_or_path' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let include_backlinks = args
                .get("include_backlinks")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let depth = args
                .get("depth")
                .and_then(|v| v.as_u64())
                .unwrap_or(1)
                .min(3) as usize;

            match vault.read_node(id_or_path, include_backlinks, depth) {
                Ok(res) => ToolCallOutcome {
                    content_text: serde_json::to_string_pretty(&res)
                        .unwrap_or_else(|_| "{}".into()),
                    is_error: false,
                },
                Err(e) => format_synapse_error(e),
            }
        }

        "list_skills" => {
            let tag = args.get("tag").and_then(|v| v.as_str());
            match vault.list_skills(tag) {
                Ok(skills) => ToolCallOutcome {
                    content_text: serde_json::to_string_pretty(&skills)
                        .unwrap_or_else(|_| "[]".into()),
                    is_error: false,
                },
                Err(e) => format_synapse_error(e),
            }
        }

        "get_skill" => {
            let id = match require_str(args, "id") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'id' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            match vault.get_skill(id) {
                Ok(res) => ToolCallOutcome {
                    content_text: serde_json::to_string_pretty(&res)
                        .unwrap_or_else(|_| "{}".into()),
                    is_error: false,
                },
                Err(e) => format_synapse_error(e),
            }
        }

        "upsert_node" => {
            let path = match require_str(args, "path") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'path' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let title = match require_str(args, "title") {
                Ok(s) => s,
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let content = match require_str(args, "content") {
                Ok(s) => s,
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let reason = match require_str(args, "reason") {
                Ok(s) => s,
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };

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

            match vault.upsert_node(path, patch, content, reason, Actor::Mcp) {
                Ok(res) => serialize_upsert_result(res),
                Err(e) => format_synapse_error(e),
            }
        }

        "log_conversation" => {
            let title = match require_str(args, "title") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'title' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let summary = match require_str(args, "summary") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'summary' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };

            let key_decisions = extract_str_array(args.get("key_decisions"));
            let action_items = extract_str_array(args.get("action_items"));
            let linked_nodes = extract_str_array(args.get("linked_nodes"));
            let project_id = args.get("project_id").and_then(|v| v.as_str());
            let project_path = args.get("project_path").and_then(|v| v.as_str());

            match vault.log_conversation(
                title,
                summary,
                &key_decisions,
                &action_items,
                &linked_nodes,
                project_id,
                project_path,
                Actor::Mcp,
            ) {
                Ok(res) => serialize_upsert_result(res),
                Err(e) => format_synapse_error(e),
            }
        }

        "save_new_skill" => {
            let title = match require_str(args, "title") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'title' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let trigger_description = match require_str(args, "trigger_description") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'trigger_description' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let steps_markdown = match require_str(args, "steps_markdown") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'steps_markdown' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };

            let tags = extract_str_array(args.get("tags"));
            let related_nodes = extract_str_array(args.get("related_nodes"));

            match vault.save_new_skill(
                title,
                trigger_description,
                steps_markdown,
                &tags,
                &related_nodes,
                Actor::Mcp,
            ) {
                Ok(res) => serialize_upsert_result(res),
                Err(e) => format_synapse_error(e),
            }
        }

        "link_nodes" => {
            let source_id = match require_str(args, "source_id") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'source_id' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let target_id = match require_str(args, "target_id") {
                Ok(s) if !s.trim().is_empty() => s,
                Ok(_) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": "Argument 'target_id' cannot be empty" })
                            .to_string(),
                        is_error: true,
                    };
                }
                Err(msg) => {
                    return ToolCallOutcome {
                        content_text: json!({ "error": msg }).to_string(),
                        is_error: true,
                    };
                }
            };
            let context_note = args.get("context_note").and_then(|v| v.as_str());

            match vault.link_nodes(source_id, target_id, context_note, Actor::Mcp) {
                Ok(res) => serialize_upsert_result(res),
                Err(e) => format_synapse_error(e),
            }
        }

        other => ToolCallOutcome {
            content_text: json!({ "error": format!("Unknown tool '{other}'") }).to_string(),
            is_error: true,
        },
    }
}
