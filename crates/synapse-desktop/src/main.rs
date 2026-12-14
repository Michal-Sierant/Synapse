#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod wallpaper_bridge;

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{broadcast, mpsc, oneshot, RwLock};

use synapse_core::db::count_pending_inbox;
use synapse_core::parser::{normalize_rel_path, parse_markdown};
use synapse_core::VaultService;

use crate::wallpaper_bridge::{
    notify_wallpaper, resolve_wallpaper_port, spawn_wallpaper_bridge, WallpaperBridgeHandle,
    WallpaperBridgeSignal,
};

pub struct WatcherHandle {
    _watcher: RecommendedWatcher,
    stop_tx: Option<oneshot::Sender<()>>,
}

impl Drop for WatcherHandle {
    fn drop(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
    }
}

pub struct AppState {
    pub vault: Arc<RwLock<VaultService>>,
    pub active_streams: Arc<tokio::sync::Mutex<HashMap<String, Arc<AtomicBool>>>>,
    pub watcher_handle: Mutex<Option<WatcherHandle>>,
    pub stream_seq: AtomicU64,
    pub wallpaper_tx: broadcast::Sender<WallpaperBridgeSignal>,
    pub wallpaper_bridge_handle: Mutex<Option<WallpaperBridgeHandle>>,
    pub wallpaper_bridge_enabled: Arc<AtomicBool>,
    pub is_quitting: Arc<AtomicBool>,
}

impl AppState {
    pub fn next_stream_id(&self) -> String {
        let seq = self.stream_seq.fetch_add(1, Ordering::Relaxed);
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        format!("stream-{ms}-{seq}")
    }
}

fn resolve_initial_vault_path() -> PathBuf {
    if let Ok(env_path) = std::env::var("SYNAPSE_VAULT") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    PathBuf::from(r"d:\synapse\vault")
}

fn is_ignored_path(path: &Path) -> bool {
    for comp in path.components() {
        if let Component::Normal(seg) = comp {
            let s = seg.to_string_lossy();
            if s.eq_ignore_ascii_case(".synapse") || s.starts_with('.') {
                return true;
            }
        }
    }
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        if name.contains(".tmp.") || name.starts_with('.') {
            return true;
        }
    }
    false
}

fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

enum WatchMsg {
    Paths(Vec<PathBuf>),
    FullRescan,
}

pub fn start_vault_watcher(
    vault_root: PathBuf,
    app_handle: AppHandle,
    vault: Arc<RwLock<VaultService>>,
    wallpaper_tx: broadcast::Sender<WallpaperBridgeSignal>,
) -> anyhow::Result<WatcherHandle> {
    let (tx, mut rx) = mpsc::unbounded_channel::<WatchMsg>();
    let (stop_tx, mut stop_rx) = oneshot::channel::<()>();

    let watch_root_cb = vault_root.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        let Ok(event) = res else {
            return;
        };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }

        let mut md_paths = Vec::new();
        let mut needs_full = false;

        for p in event.paths {
            if is_ignored_path(&p) {
                continue;
            }
            if is_markdown_path(&p) {
                md_paths.push(p);
            } else if matches!(event.kind, EventKind::Remove(_) | EventKind::Modify(_))
                && p != watch_root_cb
                && p.extension().is_none()
            {
                // A directory may have been renamed or deleted containing .md files
                needs_full = true;
            }
        }

        if needs_full {
            let _ = tx.send(WatchMsg::FullRescan);
        } else if !md_paths.is_empty() {
            let _ = tx.send(WatchMsg::Paths(md_paths));
        }
    })?;

    watcher.watch(&vault_root, RecursiveMode::Recursive)?;

    let root_for_task = vault_root.clone();
    tauri::async_runtime::spawn(async move {
        let mut pending_paths: HashSet<PathBuf> = HashSet::new();
        let mut full_rescan = false;
        let debounce = Duration::from_millis(120);

        loop {
            tokio::select! {
                _ = &mut stop_rx => {
                    break;
                }
                msg_opt = rx.recv() => {
                    let Some(msg) = msg_opt else {
                        break;
                    };
                    match msg {
                        WatchMsg::Paths(paths) => {
                            for p in paths {
                                pending_paths.insert(p);
                            }
                        }
                        WatchMsg::FullRescan => {
                            full_rescan = true;
                        }
                    }

                    // Coalesce burst filesystem events over ~120ms debounce window
                    loop {
                        tokio::select! {
                            _ = &mut stop_rx => {
                                return;
                            }
                            _ = tokio::time::sleep(debounce) => {
                                break;
                            }
                            next_opt = rx.recv() => {
                                match next_opt {
                                    Some(WatchMsg::Paths(paths)) => {
                                        for p in paths {
                                            pending_paths.insert(p);
                                        }
                                    }
                                    Some(WatchMsg::FullRescan) => {
                                        full_rescan = true;
                                    }
                                    None => return,
                                }
                            }
                        }
                    }

                    let batch_paths: Vec<PathBuf> = pending_paths.drain().collect();
                    let do_full = full_rescan || batch_paths.len() > 8;
                    full_rescan = false;

                    let (changed, pending_count, changed_ids) = {
                        let guard = vault.read().await;
                        if guard.vault_root() != root_for_task.as_path() {
                            (false, 0, Vec::new())
                        } else if do_full {
                            let res = guard.reindex_vault();
                            let pending = guard
                                .lock_conn()
                                .ok()
                                .and_then(|c| count_pending_inbox(&c).ok())
                                .unwrap_or(0);
                            (res.is_ok(), pending, Vec::new())
                        } else {
                            let mut any_changed = false;
                            let mut ids = Vec::new();
                            for full_path in batch_paths {
                                let Ok(rel) = full_path.strip_prefix(&root_for_task) else {
                                    continue;
                                };
                                let rel_str = normalize_rel_path(&rel.to_string_lossy());
                                if rel_str.is_empty() || rel_str.starts_with('.') {
                                    continue;
                                }

                                if !full_path.exists() {
                                    let existing_id = guard
                                        .read_node(&rel_str, false, 0)
                                        .ok()
                                        .filter(|res| res.node.relative_path == rel_str)
                                        .map(|res| res.node.frontmatter.id);
                                    if let Some(node_id) = existing_id {
                                        if guard.remove_file_from_index(&rel_str).is_ok() {
                                            any_changed = true;
                                            ids.push(node_id);
                                        }
                                    }
                                } else if let Ok(raw) = std::fs::read_to_string(&full_path) {
                                    let parsed = parse_markdown(&rel_str, &raw);
                                    let same_hash = guard
                                        .read_node(&rel_str, false, 0)
                                        .is_ok_and(|res| {
                                            res.node.relative_path == rel_str
                                                && res.node.content_hash == parsed.content_hash
                                        });

                                    if !same_hash && guard.reindex_file_from_disk(&rel_str).is_ok() {
                                        any_changed = true;
                                        ids.push(parsed.frontmatter.id);
                                    }
                                }
                            }
                            let pending = guard
                                .lock_conn()
                                .ok()
                                .and_then(|c| count_pending_inbox(&c).ok())
                                .unwrap_or(0);
                            (any_changed, pending, ids)
                        }
                    };

                    if changed {
                        let _ = app_handle.emit("vault:updated", json!({ "reason": "filesystem" }));
                        let _ = app_handle.emit("inbox:updated", json!({ "pending_count": pending_count }));
                        notify_wallpaper(
                            &wallpaper_tx,
                            if do_full { "filesystem_rescan" } else { "filesystem" },
                            changed_ids,
                        );
                    }
                }
            }
        }
    });

    Ok(WatcherHandle {
        _watcher: watcher,
        stop_tx: Some(stop_tx),
    })
}

fn main() {
    let initial_vault_path = resolve_initial_vault_path();
    let vault_service = VaultService::open(&initial_vault_path)
        .expect("Failed to open initial Synapse vault");
    let watched_root = vault_service.vault_root().to_path_buf();
    let initial_bridge_enabled = vault_service.settings().wallpaper_bridge_enabled;

    let (wallpaper_tx, _) = broadcast::channel::<WallpaperBridgeSignal>(64);

    let state = AppState {
        vault: Arc::new(RwLock::new(vault_service)),
        active_streams: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        watcher_handle: Mutex::new(None),
        stream_seq: AtomicU64::new(1),
        wallpaper_tx,
        wallpaper_bridge_handle: Mutex::new(None),
        wallpaper_bridge_enabled: Arc::new(AtomicBool::new(initial_bridge_enabled)),
        is_quitting: Arc::new(AtomicBool::new(false)),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .setup(move |app| {
            let app_state = app.state::<AppState>();
            if initial_bridge_enabled {
                let handle =
                    spawn_wallpaper_bridge(app_state.vault.clone(), app_state.wallpaper_tx.clone());
                let mut bridge_guard = app_state
                    .wallpaper_bridge_handle
                    .lock()
                    .map_err(|_| anyhow::anyhow!("Wallpaper bridge mutex poisoned"))?;
                *bridge_guard = Some(handle);
            }

            let watcher = start_vault_watcher(
                watched_root.clone(),
                app.handle().clone(),
                app_state.vault.clone(),
                app_state.wallpaper_tx.clone(),
            )?;
            let mut guard = app_state
                .watcher_handle
                .lock()
                .map_err(|_| anyhow::anyhow!("Watcher mutex poisoned"))?;
            *guard = Some(watcher);

            let port = resolve_wallpaper_port();
            let show_item = MenuItem::with_id(app, "show", "Open Synapse", true, None::<&str>)?;
            let bridge_item = MenuItem::with_id(
                app,
                "bridge_status",
                format!("Wallpaper Bridge: 127.0.0.1:{port}"),
                false,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Synapse", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &bridge_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("synapse-tray")
                .menu(&tray_menu)
                .tooltip("Synapse — Live Knowledge Base")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => {
                        let app_state = app.state::<AppState>();
                        app_state.is_quitting.store(true, Ordering::SeqCst);
                        if let Ok(mut guard) = app_state.wallpaper_bridge_handle.lock() {
                            if let Some(mut handle) = guard.take() {
                                handle.shutdown();
                            }
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let tray = tray_builder.build(app)?;
            let _ = tray.set_visible(initial_bridge_enabled);

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if !state.is_quitting.load(Ordering::SeqCst)
                    && state.wallpaper_bridge_enabled.load(Ordering::SeqCst)
                {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    state.is_quitting.store(true, Ordering::SeqCst);
                    if let Ok(mut guard) = state.wallpaper_bridge_handle.lock() {
                        if let Some(mut handle) = guard.take() {
                            handle.shutdown();
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_vault_info,
            commands::switch_vault,
            commands::pick_vault_folder,
            commands::list_nodes,
            commands::read_node,
            commands::save_node_human,
            commands::create_node_human,
            commands::rename_node_human,
            commands::delete_node_human,
            commands::search_vault_cmd,
            commands::get_graph_data,
            commands::get_settings,
            commands::update_settings,
            commands::set_ollama_edit_enabled,
            commands::set_mcp_permission_mode,
            commands::set_wallpaper_bridge_enabled,
            commands::disable_wallpaper_bridge_and_quit,
            commands::update_ui_state,
            commands::check_path_exists,
            commands::list_inbox_items,
            commands::approve_inbox_item,
            commands::reject_inbox_item,
            commands::check_ollama_status,
            commands::send_ai_message,
            commands::abort_ai_stream,
            commands::rebuild_embeddings,
            commands::get_mcp_hub_clients,
            commands::auto_connect_mcp_client,
            commands::get_mcp_binary_status,
        ])
        .run(tauri::generate_context!())
        .expect("Error while running Synapse desktop application");
}
