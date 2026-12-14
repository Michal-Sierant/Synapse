use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::mpsc;

use synapse_core::db::count_pending_inbox;
use synapse_core::mcp_export::{
    auto_connect_client, get_mcp_binary_status as core_get_mcp_binary_status,
    get_mcp_client_snippets,
};
use synapse_core::models::{
    AutoConnectResult, ChatInputMessage, Frontmatter, GraphData, InboxItem, InboxStatus,
    McpBinaryStatus, McpClientSnippet, McpPermissionMode, NodeStatus, NodeSummary, NodeType,
    OllamaStatus, ReadNodeResult, SearchResult, UiStateSettings, VaultInfo, VaultNode,
    VaultSettings,
};
use synapse_core::ollama::{
    check_ollama_status as core_check_ollama_status, embed_text, rebuild_vault_embeddings,
    run_chat_stream, AiStreamEvent,
};
use synapse_core::VaultService;

use crate::wallpaper_bridge::{notify_wallpaper, spawn_wallpaper_bridge};
use crate::{start_vault_watcher, AppState};

fn err_str(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn emit_vault_updated(app: &AppHandle, reason: &str) {
    let _ = app.emit("vault:updated", json!({ "reason": reason }));
}

fn emit_inbox_updated(app: &AppHandle, pending_count: usize) {
    let _ = app.emit("inbox:updated", json!({ "pending_count": pending_count }));
}

fn pending_count_for_service(service: &VaultService) -> usize {
    service
        .lock_conn()
        .ok()
        .and_then(|c| count_pending_inbox(&c).ok())
        .unwrap_or(0)
}

pub async fn sync_wallpaper_bridge_runtime(
    app: &AppHandle,
    state: &AppState,
    enabled: bool,
) -> Result<(), String> {
    state
        .wallpaper_bridge_enabled
        .store(enabled, Ordering::SeqCst);

    if let Some(tray) = app.tray_by_id("synapse-tray") {
        let _ = tray.set_visible(enabled);
    }

    if enabled {
        let mut guard = state
            .wallpaper_bridge_handle
            .lock()
            .map_err(|_| "Wallpaper bridge mutex poisoned".to_string())?;
        if guard.is_none() {
            let handle =
                spawn_wallpaper_bridge(state.vault.clone(), state.wallpaper_tx.clone());
            *guard = Some(handle);
        }
    } else {
        let handle_opt = {
            let mut guard = state
                .wallpaper_bridge_handle
                .lock()
                .map_err(|_| "Wallpaper bridge mutex poisoned".to_string())?;
            guard.take()
        };
        if let Some(handle) = handle_opt {
            handle.shutdown_and_wait().await;
        }
    }

    Ok(())
}

// ==================== VAULT & NODES ====================

#[tauri::command(rename_all = "snake_case")]
pub async fn get_vault_info(state: State<'_, AppState>) -> Result<VaultInfo, String> {
    let guard = state.vault.read().await;
    guard.get_vault_info().map_err(err_str)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn switch_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<VaultInfo, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Vault path cannot be empty".to_string());
    }
    let target_path = PathBuf::from(trimmed);

    // Collect previous vault path and recent list before switching
    let (prev_path_str, prev_recents) = {
        let guard = state.vault.read().await;
        (
            guard.vault_root().to_string_lossy().to_string(),
            guard.settings().recent_vaults.clone(),
        )
    };

    let mut new_service = VaultService::open(&target_path).map_err(err_str)?;
    let new_path_str = new_service.vault_root().to_string_lossy().to_string();

    // Update recent_vaults in the newly opened vault settings
    let mut updated_settings = new_service.settings().clone();
    let mut recents = Vec::new();
    recents.push(new_path_str.clone());
    if !prev_path_str.is_empty() && !prev_path_str.eq_ignore_ascii_case(&new_path_str) {
        recents.push(prev_path_str);
    }
    for existing in updated_settings
        .recent_vaults
        .iter()
        .chain(prev_recents.iter())
    {
        let clean = existing.trim();
        if !clean.is_empty()
            && !recents.iter().any(|r| r.eq_ignore_ascii_case(clean))
            && recents.len() < 10
        {
            recents.push(clean.to_string());
        }
    }
    updated_settings.recent_vaults = recents;
    let _ = new_service.update_settings(updated_settings);

    let info = new_service.get_vault_info().map_err(err_str)?;
    let watched_root = new_service.vault_root().to_path_buf();

    // Swap VaultService
    {
        let mut write_guard = state.vault.write().await;
        *write_guard = new_service;
    }

    // Replace active notify watcher so old vault is unwatched and new vault is watched
    let new_watcher = start_vault_watcher(
        watched_root,
        app.clone(),
        state.vault.clone(),
        state.wallpaper_tx.clone(),
    )
    .map_err(err_str)?;
    {
        let mut watcher_guard = state
            .watcher_handle
            .lock()
            .map_err(|_| "Watcher mutex poisoned".to_string())?;
        *watcher_guard = Some(new_watcher);
    }

    sync_wallpaper_bridge_runtime(&app, &state, info.settings.wallpaper_bridge_enabled).await?;

    emit_vault_updated(&app, "switch_vault");
    emit_inbox_updated(&app, info.pending_inbox_count);
    if info.settings.wallpaper_bridge_enabled {
        notify_wallpaper(&state.wallpaper_tx, "switch_vault", Vec::new());
    }
    Ok(info)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pick_vault_folder(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |folder_path| {
        let resolved = folder_path.and_then(|fp| fp.into_path().ok());
        let _ = tx.send(resolved.map(|p| p.to_string_lossy().to_string()));
    });
    rx.await.map_err(|_| "Folder picker cancelled".to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_nodes(state: State<'_, AppState>) -> Result<Vec<NodeSummary>, String> {
    let guard = state.vault.read().await;
    guard.list_nodes().map_err(err_str)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn read_node(
    state: State<'_, AppState>,
    id_or_path: String,
    include_backlinks: bool,
    depth: usize,
) -> Result<ReadNodeResult, String> {
    let guard = state.vault.read().await;
    guard
        .read_node(&id_or_path, include_backlinks, depth)
        .map_err(err_str)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_node_human(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
    frontmatter: Frontmatter,
    body: String,
) -> Result<VaultNode, String> {
    let node = {
        let guard = state.vault.read().await;
        guard
            .save_node_human(&relative_path, frontmatter, body)
            .map_err(err_str)?
    };
    emit_vault_updated(&app, "human_save");
    notify_wallpaper(&state.wallpaper_tx, "human_save", vec![node.frontmatter.id.clone()]);
    Ok(node)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_node_human(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
    title: String,
    node_type: NodeType,
) -> Result<VaultNode, String> {
    let node = {
        let guard = state.vault.read().await;
        guard
            .create_node_human(&relative_path, title, node_type)
            .map_err(err_str)?
    };
    emit_vault_updated(&app, "human_create");
    notify_wallpaper(&state.wallpaper_tx, "human_create", vec![node.frontmatter.id.clone()]);
    Ok(node)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn rename_node_human(
    app: AppHandle,
    state: State<'_, AppState>,
    old_path: String,
    new_path: String,
) -> Result<VaultNode, String> {
    let node = {
        let guard = state.vault.read().await;
        guard
            .rename_node_human(&old_path, &new_path)
            .map_err(err_str)?
    };
    emit_vault_updated(&app, "human_rename");
    notify_wallpaper(&state.wallpaper_tx, "human_rename", vec![node.frontmatter.id.clone()]);
    Ok(node)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_node_human(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<(), String> {
    {
        let guard = state.vault.read().await;
        guard.delete_node_human(&relative_path).map_err(err_str)?;
    }
    emit_vault_updated(&app, "human_delete");
    notify_wallpaper(&state.wallpaper_tx, "human_delete", Vec::new());
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn search_vault_cmd(
    state: State<'_, AppState>,
    query: String,
    node_type: Option<NodeType>,
    tags: Option<Vec<String>>,
    status: Option<NodeStatus>,
    limit: Option<usize>,
) -> Result<Vec<SearchResult>, String> {
    let ai_cfg = {
        let guard = state.vault.read().await;
        if guard.settings().ai.embeddings_enabled && !query.trim().is_empty() {
            Some(guard.settings().ai.clone())
        } else {
            None
        }
    };

    let query_embedding = match ai_cfg {
        Some(cfg) => embed_text(&cfg, query.trim()).await.ok(),
        None => None,
    };

    let guard = state.vault.read().await;
    guard
        .search_vault_with_embedding(
            &query,
            node_type,
            tags.as_deref(),
            status,
            limit.unwrap_or(20),
            query_embedding.as_deref(),
        )
        .map_err(err_str)
}

// ==================== GRAPH ====================

#[tauri::command(rename_all = "snake_case")]
pub async fn get_graph_data(
    state: State<'_, AppState>,
    center_id: Option<String>,
    depth: usize,
    include_tags: bool,
    include_unresolved: bool,
) -> Result<GraphData, String> {
    let guard = state.vault.read().await;
    guard
        .get_graph_data(center_id.as_deref(), depth, include_tags, include_unresolved)
        .map_err(err_str)
}

// ==================== SETTINGS ====================

#[tauri::command(rename_all = "snake_case")]
pub async fn get_settings(state: State<'_, AppState>) -> Result<VaultSettings, String> {
    let guard = state.vault.read().await;
    Ok(guard.settings().clone())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: VaultSettings,
) -> Result<VaultSettings, String> {
    let prev_bridge_enabled = state.wallpaper_bridge_enabled.load(Ordering::SeqCst);
    let updated = {
        let mut guard = state.vault.write().await;
        guard.update_settings(settings).map_err(err_str)?
    };
    if updated.wallpaper_bridge_enabled != prev_bridge_enabled {
        sync_wallpaper_bridge_runtime(&app, &state, updated.wallpaper_bridge_enabled).await?;
    }
    let status = core_check_ollama_status(&updated.ai).await;
    let _ = app.emit("ollama:status", &status);
    emit_vault_updated(&app, "settings");
    notify_wallpaper(&state.wallpaper_tx, "settings", Vec::new());
    Ok(updated)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_ollama_edit_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<VaultSettings, String> {
    let updated = {
        let mut guard = state.vault.write().await;
        guard.set_ollama_edit_enabled(enabled).map_err(err_str)?
    };
    emit_vault_updated(&app, "ollama_edit_toggled");
    notify_wallpaper(&state.wallpaper_tx, "ollama_edit_toggled", Vec::new());
    Ok(updated)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_mcp_permission_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: McpPermissionMode,
) -> Result<VaultSettings, String> {
    let updated = {
        let mut guard = state.vault.write().await;
        guard.set_mcp_permission_mode(mode).map_err(err_str)?
    };
    emit_vault_updated(&app, "mcp_permission_changed");
    notify_wallpaper(&state.wallpaper_tx, "mcp_permission_changed", Vec::new());
    Ok(updated)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_wallpaper_bridge_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<VaultSettings, String> {
    let updated = {
        let mut guard = state.vault.write().await;
        let mut next = guard.settings().clone();
        next.wallpaper_bridge_enabled = enabled;
        guard.update_settings(next).map_err(err_str)?
    };

    sync_wallpaper_bridge_runtime(&app, &state, enabled).await?;

    emit_vault_updated(&app, "wallpaper_bridge_toggled");
    if enabled {
        notify_wallpaper(&state.wallpaper_tx, "wallpaper_bridge_toggled", Vec::new());
    }
    Ok(updated)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn disable_wallpaper_bridge_and_quit(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    {
        let mut guard = state.vault.write().await;
        let mut next = guard.settings().clone();
        next.wallpaper_bridge_enabled = false;
        guard.update_settings(next).map_err(err_str)?;
    }

    sync_wallpaper_bridge_runtime(&app, &state, false).await?;

    state.is_quitting.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_ui_state(
    state: State<'_, AppState>,
    ui_state: UiStateSettings,
) -> Result<UiStateSettings, String> {
    let mut guard = state.vault.write().await;
    guard.update_ui_state(ui_state).map_err(err_str)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_path_exists(path: String) -> Result<bool, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    Ok(std::path::Path::new(trimmed).exists())
}

// ==================== INBOX ====================

#[tauri::command(rename_all = "snake_case")]
pub async fn list_inbox_items(
    state: State<'_, AppState>,
    status: Option<InboxStatus>,
) -> Result<Vec<InboxItem>, String> {
    let guard = state.vault.read().await;
    guard.list_inbox_items(status).map_err(err_str)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn approve_inbox_item(
    app: AppHandle,
    state: State<'_, AppState>,
    inbox_id: String,
    edited_markdown: Option<String>,
) -> Result<VaultNode, String> {
    let (node, pending_count) = {
        let guard = state.vault.read().await;
        let node = guard
            .approve_inbox_item(&inbox_id, edited_markdown.as_deref())
            .map_err(err_str)?;
        let pending = pending_count_for_service(&guard);
        (node, pending)
    };
    emit_inbox_updated(&app, pending_count);
    emit_vault_updated(&app, "inbox_approved");
    notify_wallpaper(&state.wallpaper_tx, "inbox_approved", vec![node.frontmatter.id.clone()]);
    Ok(node)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn reject_inbox_item(
    app: AppHandle,
    state: State<'_, AppState>,
    inbox_id: String,
) -> Result<(), String> {
    let pending_count = {
        let guard = state.vault.read().await;
        guard.reject_inbox_item(&inbox_id).map_err(err_str)?;
        pending_count_for_service(&guard)
    };
    emit_inbox_updated(&app, pending_count);
    emit_vault_updated(&app, "inbox_rejected");
    notify_wallpaper(&state.wallpaper_tx, "inbox_rejected", Vec::new());
    Ok(())
}

// ==================== LOCAL AI ====================

#[tauri::command(rename_all = "snake_case")]
pub async fn check_ollama_status(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<OllamaStatus, String> {
    let ai_cfg = {
        let guard = state.vault.read().await;
        guard.settings().ai.clone()
    };
    let status = core_check_ollama_status(&ai_cfg).await;
    let _ = app.emit("ollama:status", &status);
    Ok(status)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn send_ai_message(
    app: AppHandle,
    state: State<'_, AppState>,
    messages: Vec<ChatInputMessage>,
    active_node_path: Option<String>,
    mentioned_ids: Vec<String>,
) -> Result<String, String> {
    let stream_id = state.next_stream_id();
    let cancel_flag = Arc::new(AtomicBool::new(false));

    {
        let mut streams = state.active_streams.lock().await;
        streams.insert(stream_id.clone(), cancel_flag.clone());
    }

    let vault = state.vault.clone();
    let active_streams = state.active_streams.clone();
    let wallpaper_tx = state.wallpaper_tx.clone();
    let sid = stream_id.clone();

    tokio::spawn(async move {
        let (tx, mut rx) = mpsc::unbounded_channel::<AiStreamEvent>();

        let app_forward = app.clone();
        let vault_forward = vault.clone();
        let wallpaper_forward = wallpaper_tx.clone();
        let forward_task = tokio::spawn(async move {
            while let Some(ev) = rx.recv().await {
                match ev {
                    AiStreamEvent::Token { stream_id, delta } => {
                        let _ = app_forward.emit(
                            "ai:token",
                            json!({ "stream_id": stream_id, "delta": delta }),
                        );
                    }
                    AiStreamEvent::ToolStart {
                        stream_id,
                        call_id,
                        name,
                        arguments,
                    } => {
                        let _ = app_forward.emit(
                            "ai:tool_start",
                            json!({
                                "stream_id": stream_id,
                                "call_id": call_id,
                                "name": name,
                                "arguments": arguments
                            }),
                        );
                    }
                    AiStreamEvent::ToolResult {
                        stream_id,
                        call_id,
                        name,
                        summary,
                        result,
                        status,
                        permission_denied,
                    } => {
                        let is_write = matches!(
                            name.as_str(),
                            "upsert_node" | "log_conversation" | "save_new_skill" | "link_nodes"
                        );
                        let _ = app_forward.emit(
                            "ai:tool_result",
                            json!({
                                "stream_id": stream_id,
                                "call_id": call_id,
                                "name": name,
                                "summary": summary,
                                "result": result,
                                "status": status,
                                "permission_denied": permission_denied
                            }),
                        );

                        if is_write && status == "completed" {
                            let pending = {
                                let guard = vault_forward.read().await;
                                pending_count_for_service(&guard)
                            };
                            emit_inbox_updated(&app_forward, pending);
                            emit_vault_updated(&app_forward, "ai_tool_write");
                            let mut changed_ids = Vec::new();
                            for key in ["node_id", "id", "source_id", "target_id", "conversation_id", "skill_id"] {
                                if let Some(val) = result.get(key).and_then(|v| v.as_str()) {
                                    if !val.trim().is_empty() {
                                        changed_ids.push(val.to_string());
                                    }
                                }
                            }
                            notify_wallpaper(&wallpaper_forward, "ai_tool_write", changed_ids);
                        }
                    }
                    AiStreamEvent::Done {
                        stream_id,
                        final_text,
                    } => {
                        let _ = app_forward.emit(
                            "ai:done",
                            json!({ "stream_id": stream_id, "final_text": final_text }),
                        );
                    }
                    AiStreamEvent::Error { stream_id, error } => {
                        let _ = app_forward.emit(
                            "ai:error",
                            json!({ "stream_id": stream_id, "error": error }),
                        );
                    }
                }
            }
        });

        run_chat_stream(
            vault,
            sid.clone(),
            messages,
            active_node_path,
            mentioned_ids,
            cancel_flag,
            tx,
        )
        .await;

        let _ = forward_task.await;
        let mut streams = active_streams.lock().await;
        streams.remove(&sid);
    });

    Ok(stream_id)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn abort_ai_stream(
    state: State<'_, AppState>,
    stream_id: String,
) -> Result<(), String> {
    let streams = state.active_streams.lock().await;
    if let Some(flag) = streams.get(&stream_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn rebuild_embeddings(state: State<'_, AppState>) -> Result<usize, String> {
    rebuild_vault_embeddings(state.vault.clone())
        .await
        .map_err(err_str)
}

// ==================== MCP HUB ====================

#[tauri::command(rename_all = "snake_case")]
pub async fn get_mcp_hub_clients(
    state: State<'_, AppState>,
) -> Result<Vec<McpClientSnippet>, String> {
    let vault_path = {
        let guard = state.vault.read().await;
        guard.vault_root().to_string_lossy().to_string()
    };
    Ok(get_mcp_client_snippets(&vault_path))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn auto_connect_mcp_client(
    state: State<'_, AppState>,
    client_id: String,
) -> Result<AutoConnectResult, String> {
    let vault_path = {
        let guard = state.vault.read().await;
        guard.vault_root().to_string_lossy().to_string()
    };
    auto_connect_client(&client_id, &vault_path).map_err(err_str)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_mcp_binary_status() -> Result<McpBinaryStatus, String> {
    Ok(core_get_mcp_binary_status())
}
