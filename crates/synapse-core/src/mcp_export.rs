use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

use crate::models::{AutoConnectResult, McpBinaryStatus, McpClientSnippet, Result, SynapseError};

pub fn resolve_mcp_executable_path() -> (String, bool) {
    if let Ok(curr) = std::env::current_exe() {
        if let Some(dir) = curr.parent() {
            let sibling = dir.join(if cfg!(windows) {
                "synapse-mcp.exe"
            } else {
                "synapse-mcp"
            });
            if sibling.exists() {
                return (sibling.to_string_lossy().to_string(), true);
            }
        }
    }

    for candidate in [
        r"D:\synapse\target\release\synapse-mcp.exe",
        r"D:\synapse\target\debug\synapse-mcp.exe",
    ] {
        let p = Path::new(candidate);
        if p.exists() {
            return (p.to_string_lossy().to_string(), true);
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        let exe_name = if cfg!(windows) {
            "synapse-mcp.exe"
        } else {
            "synapse-mcp"
        };
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join(exe_name);
            if cand.exists() {
                return (cand.to_string_lossy().to_string(), true);
            }
        }
    }

    ("synapse-mcp.exe".to_string(), false)
}

pub fn get_mcp_binary_status() -> McpBinaryStatus {
    let (executable_path, available) = resolve_mcp_executable_path();
    McpBinaryStatus {
        available,
        executable_path,
    }
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn appdata_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| user_home_dir().map(|h| h.join("AppData").join("Roaming")))
}

fn client_config_path(client_id: &str) -> Option<PathBuf> {
    let home = user_home_dir();
    let appdata = appdata_dir();
    match client_id {
        "claude_desktop" => appdata.map(|a| a.join("Claude").join("claude_desktop_config.json")),
        "cursor" => home.map(|h| h.join(".cursor").join("mcp.json")),
        "windsurf" => home.map(|h| h.join(".codeium").join("windsurf").join("mcp_config.json")),
        "claude_code" => home.map(|h| h.join(".claude.json")),
        "vscode" => appdata.map(|a| a.join("Code").join("User").join("mcp.json")),
        "zed" => appdata.map(|a| a.join("Zed").join("settings.json")),
        "antigravity" => home.map(|h| {
            h.join(".gemini")
                .join("config")
                .join("plugins")
                .join("synapse")
        }),
        _ => None,
    }
}

fn build_standard_mcp_entry(exe_path: &str, vault_path: &str) -> Value {
    json!({
        "command": exe_path,
        "args": ["--vault", vault_path]
    })
}

fn build_vscode_mcp_entry(exe_path: &str, vault_path: &str) -> Value {
    json!({
        "type": "stdio",
        "command": exe_path,
        "args": ["--vault", vault_path]
    })
}

fn build_zed_mcp_entry(exe_path: &str, vault_path: &str) -> Value {
    json!({
        "source": "custom",
        "command": exe_path,
        "args": ["--vault", vault_path]
    })
}

fn check_already_configured(client_id: &str, path: &Path) -> bool {
    if client_id == "antigravity" {
        return path.join("plugin.json").exists() && path.join("mcp_config.json").exists();
    }
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    let root_key = match client_id {
        "vscode" => "servers",
        "zed" => "context_servers",
        _ => "mcpServers",
    };
    val.get(root_key)
        .and_then(|v| v.get("synapse"))
        .is_some()
}

pub fn get_mcp_client_snippets(vault_path: &str) -> Vec<McpClientSnippet> {
    let (exe_path, _) = resolve_mcp_executable_path();
    let specs: Vec<(&str, &str, &str, bool, String, String)> = vec![
        (
            "claude_desktop",
            "Claude Desktop",
            "stdio",
            true,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "synapse": build_standard_mcp_entry(&exe_path, vault_path)
                }
            }))
            .unwrap_or_default(),
            "Add this server block to claude_desktop_config.json and restart Claude Desktop.".to_string(),
        ),
        (
            "cursor",
            "Cursor",
            "stdio",
            true,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "synapse": build_standard_mcp_entry(&exe_path, vault_path)
                }
            }))
            .unwrap_or_default(),
            "Add to ~/.cursor/mcp.json (or project .cursor/mcp.json) and refresh MCP tools in Cursor Settings.".to_string(),
        ),
        (
            "windsurf",
            "Windsurf",
            "stdio",
            true,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "synapse": build_standard_mcp_entry(&exe_path, vault_path)
                }
            }))
            .unwrap_or_default(),
            "Add to ~/.codeium/windsurf/mcp_config.json and reload Cascade MCP servers.".to_string(),
        ),
        (
            "claude_code",
            "Claude Code CLI",
            "stdio",
            true,
            format!(
                "claude mcp add synapse -- \"{exe_path}\" --vault \"{vault_path}\"\n\n# Or ~/.claude.json:\n{}",
                serde_json::to_string_pretty(&json!({
                    "mcpServers": {
                        "synapse": build_standard_mcp_entry(&exe_path, vault_path)
                    }
                }))
                .unwrap_or_default()
            ),
            "Run the CLI command or Auto-Connect to merge into ~/.claude.json.".to_string(),
        ),
        (
            "vscode",
            "VS Code (Copilot MCP)",
            "stdio",
            true,
            serde_json::to_string_pretty(&json!({
                "servers": {
                    "synapse": build_vscode_mcp_entry(&exe_path, vault_path)
                }
            }))
            .unwrap_or_default(),
            "Add under \"servers\" in VS Code User mcp.json or workspace .vscode/mcp.json.".to_string(),
        ),
        (
            "zed",
            "Zed Editor",
            "stdio",
            true,
            serde_json::to_string_pretty(&json!({
                "context_servers": {
                    "synapse": build_zed_mcp_entry(&exe_path, vault_path)
                }
            }))
            .unwrap_or_default(),
            "Merge under \"context_servers\" in Zed settings.json.".to_string(),
        ),
        (
            "antigravity",
            "Antigravity Plugin",
            "stdio",
            true,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "synapse": build_standard_mcp_entry(&exe_path, vault_path)
                }
            }))
            .unwrap_or_default(),
            "Auto-Connect scaffolds a standalone plugin folder in ~/.gemini/config/plugins/synapse/ with MCP config, rules, and vault skill.".to_string(),
        ),
        (
            "http_sse",
            "HTTP / SSE Server",
            "http_sse",
            false,
            format!(
                "# Start local HTTP/SSE MCP server:\n\"{exe_path}\" --vault \"{vault_path}\" --http 127.0.0.1:3845\n\n# Client SSE endpoint:\nhttp://127.0.0.1:3845/sse\n\n# JSON snippet:\n{}",
                serde_json::to_string_pretty(&json!({
                    "mcpServers": {
                        "synapse": {
                            "url": "http://127.0.0.1:3845/sse"
                        }
                    }
                }))
                .unwrap_or_default()
            ),
            "Launch synapse-mcp.exe with --http 127.0.0.1:3845 and connect HTTP/SSE-capable clients to /sse.".to_string(),
        ),
    ];

    specs
        .into_iter()
        .map(
            |(client_id, display_name, transport, auto_connect_supported, snippet, instructions)| {
                let path_opt = client_config_path(client_id);
                let detected = path_opt.as_ref().is_some_and(|p| {
                    if client_id == "antigravity" {
                        p.parent().is_some_and(|parent| parent.exists()) || p.exists()
                    } else {
                        p.exists() || p.parent().is_some_and(|parent| parent.exists())
                    }
                });
                let already_configured = path_opt
                    .as_ref()
                    .is_some_and(|p| check_already_configured(client_id, p));

                McpClientSnippet {
                    client_id: client_id.to_string(),
                    display_name: display_name.to_string(),
                    transport: transport.to_string(),
                    config_path: path_opt.map(|p| p.to_string_lossy().to_string()),
                    detected,
                    already_configured,
                    auto_connect_supported,
                    snippet,
                    instructions,
                }
            },
        )
        .collect()
}

pub fn auto_connect_client(client_id: &str, vault_path: &str) -> Result<AutoConnectResult> {
    if client_id == "http_sse" {
        return Err(SynapseError::Validation(
            "HTTP/SSE transport does not have a single client config file for Auto-Connect."
                .to_string(),
        ));
    }

    let path = client_config_path(client_id).ok_or_else(|| {
        SynapseError::Validation(format!("Unsupported MCP client '{client_id}'"))
    })?;
    let (exe_path, _) = resolve_mcp_executable_path();

    if client_id == "antigravity" {
        return scaffold_antigravity_plugin(&path, &exe_path, vault_path);
    }

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }

    let mut backup_path = None;
    let mut root_val = if path.exists() {
        let bak = PathBuf::from(format!("{}.bak", path.to_string_lossy()));
        fs::copy(&path, &bak)?;
        backup_path = Some(bak.to_string_lossy().to_string());
        let raw = fs::read_to_string(&path)?;
        if raw.trim().is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str::<Value>(&raw).map_err(|e| {
                SynapseError::Validation(format!(
                    "Existing config '{}' is not valid JSON (backup saved): {e}",
                    path.display()
                ))
            })?
        }
    } else {
        Value::Object(Map::new())
    };

    let root_obj = root_val.as_object_mut().ok_or_else(|| {
        SynapseError::Validation("Target MCP config root must be a JSON object".to_string())
    })?;

    let (section_key, entry_val) = match client_id {
        "vscode" => ("servers", build_vscode_mcp_entry(&exe_path, vault_path)),
        "zed" => ("context_servers", build_zed_mcp_entry(&exe_path, vault_path)),
        _ => ("mcpServers", build_standard_mcp_entry(&exe_path, vault_path)),
    };

    let section = root_obj
        .entry(section_key.to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let section_obj = section.as_object_mut().ok_or_else(|| {
        SynapseError::Validation(format!(
            "Existing '{section_key}' field in config is not a JSON object"
        ))
    })?;

    section_obj.insert("synapse".to_string(), entry_val);

    let formatted = serde_json::to_string_pretty(&root_val)?;
    fs::write(&path, format!("{formatted}\n"))?;

    Ok(AutoConnectResult {
        client_id: client_id.to_string(),
        success: true,
        config_path: path.to_string_lossy().to_string(),
        backup_path,
        message: format!("Connected Synapse MCP server in {}", path.display()),
    })
}

fn scaffold_antigravity_plugin(
    plugin_dir: &Path,
    exe_path: &str,
    vault_path: &str,
) -> Result<AutoConnectResult> {
    let rules_dir = plugin_dir.join("rules");
    let skill_dir = plugin_dir.join("skills").join("synapse-vault");
    fs::create_dir_all(&rules_dir)?;
    fs::create_dir_all(&skill_dir)?;

    let plugin_json = serde_json::to_string_pretty(&json!({
        "name": "synapse",
        "displayName": "Synapse Knowledge Base",
        "version": "0.1.0",
        "description": "Local-first AI agent knowledge base, long-term memory, and reusable skill registry.",
        "skills": "./skills/"
    }))?;
    fs::write(plugin_dir.join("plugin.json"), format!("{plugin_json}\n"))?;

    let mcp_config = serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "synapse": build_standard_mcp_entry(exe_path, vault_path)
        }
    }))?;
    fs::write(plugin_dir.join("mcp_config.json"), format!("{mcp_config}\n"))?;

    let agents_md = r#"# Synapse Knowledge Base Agent Rules

1. **Boot Context:** Call `get_boot_context` at the start of any knowledge-heavy session to load `brain.md`, `philosophy.md`, active projects, and the skills catalog.
2. **Skill Lookup:** Check `list_skills` before reinventing a recurring workflow, and use `get_skill` to read the full SOP.
3. **Proactive Auto-Save (No Manual Save Required):** Automatically persist meaningful knowledge during and at the end of work without asking the user to click Save (the Synapse desktop editor syncs MCP updates live):
   - Always attach project-relevant chats via `log_conversation(project_id: ..., project_path: ...)` so conversations nest under their parent project (when creating or auto-creating a new project under `projects/<slug>.md`, you MUST provide `project_path` with its absolute local workspace folder path on disk so agents in other sessions can locate it).
   - Proactively update affected project nodes via `upsert_node` when milestones, architecture, or status change (always include `project_path` when creating a new project).
   - Distill repeatable workflows or debugging playbooks via `save_new_skill` whenever they emerge.
4. **Respect Protected Nodes:** Never attempt to bypass `agent_writable: false` files such as `philosophy.md`; if `upsert_node` or `link_nodes` returns `pending_approval`, inform the user that the diff awaits review in Agent Inbox.
"#;
    fs::write(rules_dir.join("AGENTS.md"), agents_md)?;

    let skill_md = r#"---
name: synapse-vault
description: Read, search, update, and link long-term memory, operating instructions, and reusable skills in the local Synapse vault via MCP.
---

# Synapse Vault Skill

Use the `synapse` MCP tools to maintain structured, graph-connected knowledge proactively (changes sync live to open desktop editors without manual Save clicks):

- `get_boot_context`: Load core `brain.md`, `philosophy.md`, active projects, and skills index.
- `search_vault`: Hybrid FTS5 + graph search across `core`, `instruction`, `project`, `skill`, `conversation`, and `wiki` nodes.
- `read_node`: Inspect a note along with backlinks and graph neighborhood.
- `list_skills` / `get_skill`: Discover and read reusable SOPs before reinventing workflows.
- `upsert_node`: Proactively create or update a Markdown node (creating a new project requires `project_path` with its local disk folder path; protected `agent_writable: false` nodes such as `philosophy.md` route to Agent Inbox with `pending_approval`).
- `log_conversation`: Proactively record concise session summaries under `/conversations/`. Pass `project_id` to link the chat to a project (when auto-creating a new project under `projects/<slug>.md`, you MUST also pass `project_path` with the project's local disk path).
- `save_new_skill`: Proactively persist reusable procedures under `/skills/`.
- `link_nodes`: Add `[[wikilink]]` cross-references between nodes.
"#;
    fs::write(skill_dir.join("SKILL.md"), skill_md)?;

    Ok(AutoConnectResult {
        client_id: "antigravity".to_string(),
        success: true,
        config_path: plugin_dir.to_string_lossy().to_string(),
        backup_path: None,
        message: format!(
            "Scaffolded Antigravity Synapse plugin at {}",
            plugin_dir.display()
        ),
    })
}
