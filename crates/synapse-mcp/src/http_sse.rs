use anyhow::Context;
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::stream::{self, Stream};
use notify::{Event as NotifyEvent, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use synapse_core::parser::{normalize_rel_path, parse_markdown};
use synapse_core::VaultService;
use tokio::sync::{broadcast, mpsc, RwLock};
use uuid::Uuid;

use crate::protocol::{handle_json_rpc_raw, McpState, SERVER_NAME, SERVER_VERSION};

type SessionMap = Arc<RwLock<HashMap<String, mpsc::UnboundedSender<String>>>>;

#[derive(Clone, Debug)]
struct WallpaperSignal {
    reason: String,
    changed_node_ids: Vec<String>,
}

#[derive(Clone)]
struct HttpState {
    mcp: McpState,
    sessions: SessionMap,
    wallpaper_tx: broadcast::Sender<WallpaperSignal>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionQuery {
    session_id: String,
}

struct SessionGuard {
    session_id: String,
    sessions: SessionMap,
}

impl Drop for SessionGuard {
    fn drop(&mut self) {
        let session_id = self.session_id.clone();
        let sessions = self.sessions.clone();
        tokio::spawn(async move {
            sessions.write().await.remove(&session_id);
        });
    }
}

fn apply_cors_headers(headers: &mut axum::http::HeaderMap) {
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type, Cache-Control, Last-Event-ID"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
}

async fn cors_middleware(req: Request, next: Next) -> Response {
    if req.method() == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(resp.headers_mut());
        return resp;
    }

    let mut resp = next.run(req).await;
    apply_cors_headers(resp.headers_mut());
    resp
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

fn spawn_mcp_vault_watcher(
    vault: Arc<RwLock<VaultService>>,
    wallpaper_tx: broadcast::Sender<WallpaperSignal>,
    vault_root: PathBuf,
) -> Option<RecommendedWatcher> {
    let (tx, mut rx) = mpsc::unbounded_channel::<WatchMsg>();
    let watch_root_cb = vault_root.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<NotifyEvent>| {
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
                needs_full = true;
            }
        }
        if needs_full {
            let _ = tx.send(WatchMsg::FullRescan);
        } else if !md_paths.is_empty() {
            let _ = tx.send(WatchMsg::Paths(md_paths));
        }
    })
    .ok()?;

    if watcher.watch(&vault_root, RecursiveMode::Recursive).is_err() {
        return None;
    }

    let root_for_task = vault_root;
    tokio::spawn(async move {
        let mut pending_paths: HashSet<PathBuf> = HashSet::new();
        let mut full_rescan = false;
        let debounce = Duration::from_millis(140);

        while let Some(msg) = rx.recv().await {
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

            loop {
                tokio::select! {
                    _ = tokio::time::sleep(debounce) => break,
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

            let (changed, changed_ids) = {
                let guard = vault.read().await;
                if do_full {
                    (guard.reindex_vault().is_ok(), Vec::new())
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
                    (any_changed, ids)
                }
            };

            if changed {
                let _ = wallpaper_tx.send(WallpaperSignal {
                    reason: if do_full {
                        "filesystem_rescan".to_string()
                    } else {
                        "filesystem".to_string()
                    },
                    changed_node_ids: changed_ids,
                });
            }
        }
    });

    Some(watcher)
}

fn extract_write_tool_signal(raw_req: &str, resp: Option<&Value>) -> Option<WallpaperSignal> {
    let req_val: Value = serde_json::from_str(raw_req).ok()?;
    let method = req_val.get("method").and_then(|v| v.as_str())?;
    if method != "tools/call" {
        return None;
    }
    let tool_name = req_val
        .pointer("/params/name")
        .and_then(|v| v.as_str())?;
    if !matches!(
        tool_name,
        "upsert_node" | "log_conversation" | "save_new_skill" | "link_nodes"
    ) {
        return None;
    }

    let resp_val = resp?;
    if resp_val.get("error").is_some()
        || resp_val.pointer("/result/isError").and_then(|v| v.as_bool()) == Some(true)
    {
        return None;
    }

    let mut changed_ids = Vec::new();
    if let Some(text) = resp_val
        .pointer("/result/content/0/text")
        .and_then(|v| v.as_str())
    {
        if let Ok(parsed_payload) = serde_json::from_str::<Value>(text) {
            for key in [
                "node_id",
                "id",
                "conversation_id",
                "skill_id",
                "source_id",
                "target_id",
            ] {
                if let Some(id_str) = parsed_payload.get(key).and_then(|v| v.as_str()) {
                    if !id_str.trim().is_empty() {
                        changed_ids.push(id_str.to_string());
                    }
                }
            }
        }
    }

    Some(WallpaperSignal {
        reason: format!("mcp_{tool_name}"),
        changed_node_ids: changed_ids,
    })
}

pub async fn run_http_server(mcp: McpState, addr: &str) -> anyhow::Result<()> {
    let (wallpaper_tx, _) = broadcast::channel::<WallpaperSignal>(64);
    let vault_root = {
        let guard = mcp.vault.read().await;
        guard.vault_root().to_path_buf()
    };
    let _watcher = spawn_mcp_vault_watcher(mcp.vault.clone(), wallpaper_tx.clone(), vault_root);

    let state = HttpState {
        mcp,
        sessions: Arc::new(RwLock::new(HashMap::new())),
        wallpaper_tx,
    };

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/sse", get(sse_handler))
        .route("/messages", post(messages_handler))
        .route("/mcp", post(mcp_post_handler))
        .route("/api/wallpaper/health", get(wallpaper_health_handler))
        .route("/api/wallpaper/graph", get(wallpaper_graph_handler))
        .route("/api/wallpaper/events", get(wallpaper_events_handler))
        .route(
            "/api/wallpaper/config",
            get(wallpaper_config_get_handler).post(wallpaper_config_post_handler),
        )
        .layer(middleware::from_fn(cors_middleware))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("Failed to bind HTTP/SSE server to {addr}"))?;

    eprintln!("[synapse-mcp] HTTP/SSE server listening on http://{addr}");
    axum::serve(listener, app)
        .await
        .context("HTTP/SSE server exited with error")?;

    Ok(())
}

async fn health_handler(State(state): State<HttpState>) -> impl IntoResponse {
    let vault_path = {
        let vault = state.mcp.vault.read().await;
        vault.vault_root().to_string_lossy().to_string()
    };
    Json(json!({
        "status": "ok",
        "server": SERVER_NAME,
        "version": SERVER_VERSION,
        "vault": vault_path
    }))
}

async fn wallpaper_health_handler(State(state): State<HttpState>) -> impl IntoResponse {
    let vault = state.mcp.vault.read().await;
    match vault.get_wallpaper_snapshot("synapse-mcp", "health", Vec::new()) {
        Ok(snapshot) => Json(json!({
            "status": "ok",
            "source": "synapse-mcp",
            "vault_name": snapshot.vault_name,
            "vault_path": snapshot.vault_path,
            "node_count": snapshot.graph.nodes.len(),
            "edge_count": snapshot.graph.edges.len(),
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "status": "error", "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn wallpaper_graph_handler(State(state): State<HttpState>) -> impl IntoResponse {
    let vault = state.mcp.vault.read().await;
    match vault.get_wallpaper_snapshot("synapse-mcp", "poll", Vec::new()) {
        Ok(snapshot) => Json(snapshot).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn wallpaper_config_get_handler(State(state): State<HttpState>) -> impl IntoResponse {
    let vault = state.mcp.vault.read().await;
    let cfg = vault
        .read_wallpaper_config()
        .unwrap_or_else(|| json!({}));
    Json(cfg).into_response()
}

async fn wallpaper_config_post_handler(
    State(state): State<HttpState>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    if !payload.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "status": "error",
                "error": "Wallpaper config must be a JSON object"
            })),
        )
            .into_response();
    }

    let vault = state.mcp.vault.read().await;
    match vault.save_wallpaper_config(&payload) {
        Ok(()) => (StatusCode::OK, Json(json!({ "status": "ok" }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "status": "error",
                "error": err.to_string()
            })),
        )
            .into_response(),
    }
}

async fn build_wallpaper_payload(
    vault: &Arc<RwLock<VaultService>>,
    reason: &str,
    changed_node_ids: Vec<String>,
) -> Option<String> {
    let guard = vault.read().await;
    let snapshot = guard
        .get_wallpaper_snapshot("synapse-mcp", reason, changed_node_ids)
        .ok()?;
    serde_json::to_string(&snapshot).ok()
}

async fn wallpaper_events_handler(
    State(state): State<HttpState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.wallpaper_tx.subscribe();
    let initial_vault = state.mcp.vault.clone();
    let stream_vault = state.mcp.vault.clone();

    let initial = stream::once(async move {
        let payload = build_wallpaper_payload(&initial_vault, "init", Vec::new())
            .await
            .unwrap_or_else(|| "{}".to_string());
        Ok::<Event, Infallible>(Event::default().event("snapshot").data(payload))
    });

    let updates = stream::unfold((rx, stream_vault), |(mut rx, vault)| async move {
        loop {
            match rx.recv().await {
                Ok(sig) => {
                    if let Some(payload) =
                        build_wallpaper_payload(&vault, &sig.reason, sig.changed_node_ids).await
                    {
                        let ev = Ok::<Event, Infallible>(
                            Event::default().event("snapshot").data(payload),
                        );
                        return Some((ev, (rx, vault)));
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if let Some(payload) =
                        build_wallpaper_payload(&vault, "resync", Vec::new()).await
                    {
                        let ev = Ok::<Event, Infallible>(
                            Event::default().event("snapshot").data(payload),
                        );
                        return Some((ev, (rx, vault)));
                    }
                }
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });

    let stream = futures_util::StreamExt::chain(initial, updates);

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

async fn sse_handler(
    State(state): State<HttpState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let session_id = Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::unbounded_channel::<String>();

    state
        .sessions
        .write()
        .await
        .insert(session_id.clone(), tx);

    let endpoint_uri = format!("/messages?sessionId={session_id}");
    let guard = SessionGuard {
        session_id,
        sessions: state.sessions.clone(),
    };

    let initial = stream::once(async move {
        Ok::<Event, Infallible>(Event::default().event("endpoint").data(endpoint_uri))
    });

    let messages = stream::unfold((rx, guard), |(mut rx, guard)| async move {
        rx.recv().await.map(|payload| {
            let ev = Ok::<Event, Infallible>(Event::default().event("message").data(payload));
            (ev, (rx, guard))
        })
    });

    let stream = futures_util::StreamExt::chain(initial, messages);

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

async fn messages_handler(
    State(state): State<HttpState>,
    Query(query): Query<SessionQuery>,
    body: String,
) -> Response {
    let sender = {
        let sessions = state.sessions.read().await;
        sessions.get(&query.session_id).cloned()
    };

    let Some(tx) = sender else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Unknown SSE session '{}'", query.session_id) })),
        )
            .into_response();
    };

    let resp_opt = handle_json_rpc_raw(&state.mcp, &body).await;
    if let Some(sig) = extract_write_tool_signal(&body, resp_opt.as_ref()) {
        let _ = state.wallpaper_tx.send(sig);
    }

    if let Some(resp_val) = resp_opt {
        if let Ok(serialized) = serde_json::to_string(&resp_val) {
            if tx.send(serialized).is_err() {
                return (
                    StatusCode::GONE,
                    Json(json!({ "error": "SSE session closed" })),
                )
                    .into_response();
            }
        }
    }

    StatusCode::ACCEPTED.into_response()
}

async fn mcp_post_handler(State(state): State<HttpState>, body: String) -> Response {
    let resp_opt = handle_json_rpc_raw(&state.mcp, &body).await;
    if let Some(sig) = extract_write_tool_signal(&body, resp_opt.as_ref()) {
        let _ = state.wallpaper_tx.send(sig);
    }

    match resp_opt {
        Some(resp_val) => (StatusCode::OK, Json::<Value>(resp_val)).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}
