use serde_json::{json, Value};

use crate::protocol::McpState;

pub fn list_prompts_json() -> Value {
    json!({
        "prompts": [
            {
                "name": "boot-agent",
                "description": "Initialize an AI session by loading core vault context (brain.md, philosophy.md, active projects, skills catalog), enforcing the Proactive Auto-Save Contract (log_conversation with project_id, upsert_node, save_new_skill), and protecting agent_writable: false nodes.",
                "arguments": []
            },
            {
                "name": "end-session-sync",
                "description": "Proactively persist session decisions, action items, and project-linked chats via log_conversation(project_id: ...), update affected project nodes via upsert_node, and distill reusable skills via save_new_skill without asking the user to click Save.",
                "arguments": []
            },
            {
                "name": "load-project-context",
                "description": "Load a target project node along with its 2-hop graph neighborhood of instructions, skills, and reference wiki pages.",
                "arguments": [
                    {
                        "name": "project_id",
                        "description": "Target project node ID or relative path (e.g., 'synapse-knowledge-engine').",
                        "required": true
                    }
                ]
            },
            {
                "name": "distill-skill",
                "description": "Check skill-authoring-guide and persist a repeatable workflow or playbook as a reusable skill via save_new_skill.",
                "arguments": []
            }
        ]
    })
}

pub async fn get_prompt(
    state: &McpState,
    name: &str,
    arguments: &Value,
) -> Result<Value, (i64, String)> {
    match name {
        "boot-agent" => {
            let vault_summary = {
                let vault = state.vault.read().await;
                vault.get_boot_context().ok().map(|ctx| {
                    format!(
                        "Vault: {} ({})\nActive projects: {}\nIndexed skills: {}\nPending Agent Inbox items: {}\nMCP permission mode: {:?}",
                        ctx.vault_name,
                        ctx.vault_path,
                        ctx.active_projects.len(),
                        ctx.skills_catalog.len(),
                        ctx.pending_inbox_count,
                        ctx.mcp_permission_mode
                    )
                })
            };
            let extra = vault_summary
                .map(|s| format!("\n\nCurrent Vault Snapshot:\n{s}"))
                .unwrap_or_default();

            Ok(json!({
                "description": "Boot protocol for initializing an AI agent session with Synapse.",
                "messages": [
                    {
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!(
                                "Start this session by following the Synapse boot protocol:\n\
                                 1. Call `get_boot_context` to load `brain.md`, `philosophy.md`, active projects, the skills catalog, and active permission flags.\n\
                                 2. Check `list_skills` before reinventing any recurring workflow, and use `search_vault` or `read_node` for deep project context.\n\
                                 3. Follow the Proactive Auto-Save Contract: automatically attach project-linked chats via `log_conversation(project_id: ...)`, keep affected project nodes updated via `upsert_node`, and distill repeatable procedures via `save_new_skill` without asking the user to click Save (open desktop editors sync MCP writes live).\n\
                                 4. Respect Protected Nodes: strictly obey `philosophy.md` and never bypass `agent_writable: false` files; if any call returns `pending_approval`, inform the user that the diff awaits review in Agent Inbox.{extra}"
                            )
                        }
                    }
                ]
            }))
        }

        "end-session-sync" => Ok(json!({
            "description": "End-of-session knowledge distillation and conversation logging workflow.",
            "messages": [
                {
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": "Perform a proactive end-of-session Synapse sync (Proactive Auto-Save Contract — do not ask the user to click Save):\n\
                                 1. Read `conversation-memory-protocol` via `get_skill(id: \"conversation-memory-protocol\")` if you have not already loaded it.\n\
                                 2. Automatically attach the session by calling `log_conversation` with a concise title, 2-5 sentence summary, `project_id` (when related to a project so `[[<project_id>]]` links cleanly and nests under that project), `key_decisions`, `action_items`, and `linked_nodes`.\n\
                                 3. Update any affected project nodes using `upsert_node` (or `link_nodes` to add missing `[[wikilinks]]`), and distill any repeatable workflow via `save_new_skill`.\n\
                                 4. Protected Node Governance: never attempt to bypass `agent_writable: false` (such as `philosophy.md`); if any call returns `pending_approval`, inform the user clearly that the diff awaits review in Agent Inbox."
                    }
                }
            ]
        })),

        "load-project-context" => {
            let project_id = arguments
                .get("project_id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    (
                        -32602,
                        "Prompt 'load-project-context' requires a non-empty 'project_id' argument."
                            .to_string(),
                    )
                })?;

            let neighbor_hint = {
                let vault = state.vault.read().await;
                vault.read_node(project_id, true, 2).ok().map(|res| {
                    let neighbors: Vec<String> = res
                        .neighborhood
                        .iter()
                        .map(|n| format!("- {} (`{}` — {})", n.title, n.id, n.node_type.as_str()))
                        .collect();
                    if neighbors.is_empty() {
                        format!("Resolved project: {} (`{}`)", res.node.frontmatter.title, res.node.frontmatter.id)
                    } else {
                        format!(
                            "Resolved project: {} (`{}`)\n2-hop neighborhood nodes:\n{}",
                            res.node.frontmatter.title,
                            res.node.frontmatter.id,
                            neighbors.join("\n")
                        )
                    }
                })
            };

            let context_block = neighbor_hint
                .map(|h| format!("\n\n{h}"))
                .unwrap_or_default();

            Ok(json!({
                "description": format!("Load project '{project_id}' and its 2-hop neighborhood context."),
                "messages": [
                    {
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!(
                                "Load full working context for project `{project_id}`:\n\
                                 1. Call `read_node` with `id_or_path: \"{project_id}\"`, `include_backlinks: true`, and `depth: 2`.\n\
                                 2. Read any linked `instruction` or `skill` nodes returned in the 2-hop neighborhood using `read_node` or `get_skill`.\n\
                                 3. Summarize the active objective, governing standards, and immediate next actions before making changes.{context_block}"
                            )
                        }
                    }
                ]
            }))
        }

        "distill-skill" => Ok(json!({
            "description": "Distill a repeatable procedure into a reusable skill node in /skills/.",
            "messages": [
                {
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": "Distill a reusable skill into the Synapse vault:\n\
                                 1. Call `get_skill(id: \"skill-authoring-guide\")` to review trigger formatting and required sections.\n\
                                 2. Call `list_skills` (or `search_vault`) to confirm an equivalent skill does not already exist.\n\
                                 3. Persist the new procedure via `save_new_skill` with a specific `trigger_description`, clear numbered `steps_markdown`, relevant `tags`, and `related_nodes` for `[[wikilink]]` graph connectivity."
                    }
                }
            ]
        })),

        other => Err((-32602, format!("Unknown prompt '{other}'"))),
    }
}
