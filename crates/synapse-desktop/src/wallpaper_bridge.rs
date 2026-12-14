use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::stream::{self, Stream};
use serde_json::json;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use synapse_core::VaultService;
use tokio::sync::{broadcast, oneshot, watch, RwLock};

pub const DEFAULT_WALLPAPER_PORT: u16 = 3846;

#[derive(Clone, Debug)]
pub struct WallpaperBridgeSignal {
    pub reason: String,
    pub changed_node_ids: Vec<String>,
}

#[derive(Clone)]
struct BridgeState {
    vault: Arc<RwLock<VaultService>>,
    tx: broadcast::Sender<WallpaperBridgeSignal>,
    sse_stop_tx: watch::Sender<bool>,
    port: u16,
}

pub struct WallpaperBridgeHandle {
    pub shutdown_tx: Option<oneshot::Sender<()>>,
    sse_stop_tx: Option<watch::Sender<bool>>,
    task_handle: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl WallpaperBridgeHandle {
    pub fn shutdown(&mut self) {
        if let Some(stop_tx) = self.sse_stop_tx.take() {
            let _ = stop_tx.send(true);
        }
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }

    pub async fn shutdown_and_wait(mut self) {
        self.shutdown();
        if let Some(handle) = self.task_handle.take() {
            let _ = tokio::time::timeout(Duration::from_millis(500), handle).await;
        }
    }
}

impl Drop for WallpaperBridgeHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn resolve_wallpaper_port() -> u16 {
    std::env::var("SYNAPSE_WALLPAPER_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|p| *p > 0)
        .unwrap_or(DEFAULT_WALLPAPER_PORT)
}

pub fn notify_wallpaper(
    tx: &broadcast::Sender<WallpaperBridgeSignal>,
    reason: impl Into<String>,
    changed_node_ids: Vec<String>,
) {
    let _ = tx.send(WallpaperBridgeSignal {
        reason: reason.into(),
        changed_node_ids,
    });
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

fn build_wallpaper_router_with_stop(
    vault: Arc<RwLock<VaultService>>,
    tx: broadcast::Sender<WallpaperBridgeSignal>,
    sse_stop_tx: watch::Sender<bool>,
    port: u16,
) -> Router {
    let state = BridgeState {
        vault,
        tx,
        sse_stop_tx,
        port,
    };

    Router::new()
        .route("/api/wallpaper/health", get(health_handler))
        .route("/api/wallpaper/graph", get(graph_handler))
        .route("/api/wallpaper/events", get(events_handler))
        .route(
            "/api/wallpaper/config",
            get(config_get_handler).post(config_post_handler),
        )
        .layer(middleware::from_fn(cors_middleware))
        .with_state(state)
}

#[allow(dead_code)]
pub fn build_wallpaper_router(
    vault: Arc<RwLock<VaultService>>,
    tx: broadcast::Sender<WallpaperBridgeSignal>,
    port: u16,
) -> Router {
    let (sse_stop_tx, _) = watch::channel(false);
    build_wallpaper_router_with_stop(vault, tx, sse_stop_tx, port)
}

pub fn spawn_wallpaper_bridge(
    vault: Arc<RwLock<VaultService>>,
    tx: broadcast::Sender<WallpaperBridgeSignal>,
) -> WallpaperBridgeHandle {
    let port = resolve_wallpaper_port();
    let addr = format!("127.0.0.1:{port}");
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    let (sse_stop_tx, _) = watch::channel(false);
    let router = build_wallpaper_router_with_stop(vault, tx, sse_stop_tx.clone(), port);

    let task_handle = tauri::async_runtime::spawn(async move {
        match tokio::net::TcpListener::bind(&addr).await {
            Ok(listener) => {
                eprintln!("[synapse-desktop] Wallpaper live-bridge listening on http://{addr}");
                if let Err(err) = axum::serve(listener, router)
                    .with_graceful_shutdown(async move {
                        let _ = shutdown_rx.await;
                    })
                    .await
                {
                    eprintln!("[synapse-desktop] Wallpaper live-bridge exited with error: {err}");
                }
            }
            Err(err) => {
                eprintln!(
                    "[synapse-desktop] Warning: failed to bind Wallpaper live-bridge on {addr}: {err}"
                );
            }
        }
    });

    WallpaperBridgeHandle {
        shutdown_tx: Some(shutdown_tx),
        sse_stop_tx: Some(sse_stop_tx),
        task_handle: Some(task_handle),
    }
}

async fn health_handler(State(state): State<BridgeState>) -> impl IntoResponse {
    let guard = state.vault.read().await;
    match guard.get_wallpaper_snapshot("synapse-desktop", "health", Vec::new()) {
        Ok(snapshot) => Json(json!({
            "status": "ok",
            "source": "synapse-desktop",
            "vault_name": snapshot.vault_name,
            "vault_path": snapshot.vault_path,
            "node_count": snapshot.graph.nodes.len(),
            "edge_count": snapshot.graph.edges.len(),
            "port": state.port
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "status": "error", "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn graph_handler(State(state): State<BridgeState>) -> impl IntoResponse {
    let guard = state.vault.read().await;
    match guard.get_wallpaper_snapshot("synapse-desktop", "poll", Vec::new()) {
        Ok(snapshot) => Json(snapshot).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn config_get_handler(State(state): State<BridgeState>) -> impl IntoResponse {
    let guard = state.vault.read().await;
    let cfg = guard
        .read_wallpaper_config()
        .unwrap_or_else(|| json!({}));
    Json(cfg).into_response()
}

async fn config_post_handler(
    State(state): State<BridgeState>,
    Json(payload): Json<serde_json::Value>,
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

    let guard = state.vault.read().await;
    match guard.save_wallpaper_config(&payload) {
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

async fn build_snapshot_payload(
    vault: &Arc<RwLock<VaultService>>,
    reason: &str,
    changed_node_ids: Vec<String>,
) -> Option<String> {
    let guard = vault.read().await;
    let snapshot = guard
        .get_wallpaper_snapshot("synapse-desktop", reason, changed_node_ids)
        .ok()?;
    serde_json::to_string(&snapshot).ok()
}

async fn events_handler(
    State(state): State<BridgeState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.tx.subscribe();
    let stop_rx = state.sse_stop_tx.subscribe();
    let initial_vault = state.vault.clone();
    let stream_vault = state.vault.clone();

    let initial = stream::once(async move {
        let payload = build_snapshot_payload(&initial_vault, "init", Vec::new())
            .await
            .unwrap_or_else(|| "{}".to_string());
        Ok::<Event, Infallible>(Event::default().event("snapshot").data(payload))
    });

    let updates = stream::unfold(
        (rx, stop_rx, stream_vault),
        |(mut rx, mut stop_rx, vault)| async move {
            loop {
                if *stop_rx.borrow() {
                    return None;
                }
                tokio::select! {
                    res = rx.recv() => {
                        match res {
                            Ok(sig) => {
                                if let Some(payload) =
                                    build_snapshot_payload(&vault, &sig.reason, sig.changed_node_ids).await
                                {
                                    let ev = Ok::<Event, Infallible>(
                                        Event::default().event("snapshot").data(payload),
                                    );
                                    return Some((ev, (rx, stop_rx, vault)));
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => {
                                if let Some(payload) =
                                    build_snapshot_payload(&vault, "resync", Vec::new()).await
                                {
                                    let ev = Ok::<Event, Infallible>(
                                        Event::default().event("snapshot").data(payload),
                                    );
                                    return Some((ev, (rx, stop_rx, vault)));
                                }
                            }
                            Err(broadcast::error::RecvError::Closed) => return None,
                        }
                    }
                    changed = stop_rx.changed() => {
                        if changed.is_err() || *stop_rx.borrow() {
                            return None;
                        }
                    }
                }
            }
        },
    );

    let stream = futures_util::StreamExt::chain(initial, updates);

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    struct TempVaultDir {
        path: PathBuf,
    }

    impl TempVaultDir {
        fn new(prefix: &str) -> Self {
            let unique = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let path = std::env::temp_dir().join(format!("{prefix}-{}-{unique}", std::process::id()));
            std::fs::create_dir_all(&path).expect("create temp vault dir");
            Self { path }
        }
    }

    impl Drop for TempVaultDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    async fn http_call(addr: std::net::SocketAddr, method: &str, path: &str, body: Option<&str>) -> (String, String) {
        let mut stream = tokio::net::TcpStream::connect(addr).await.expect("connect");
        let req = if let Some(payload) = body {
            format!(
                "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                payload.len()
            )
        } else {
            format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n")
        };
        stream.write_all(req.as_bytes()).await.expect("write req");
        let mut raw = String::new();
        stream.read_to_string(&mut raw).await.expect("read resp");
        let (head, resp_body) = raw.split_once("\r\n\r\n").expect("split head/body");
        (head.to_string(), resp_body.to_string())
    }

    #[tokio::test]
    async fn wallpaper_bridge_config_cors_and_no_sse_broadcast() {
        let temp = TempVaultDir::new("synapse-desktop-bridge-cfg");
        let service = VaultService::open(&temp.path).expect("open temp vault");
        let vault = Arc::new(RwLock::new(service));
        let (tx, mut rx) = broadcast::channel::<WallpaperBridgeSignal>(16);
        let (sse_stop_tx, _) = watch::channel(false);
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral port");
        let addr = listener.local_addr().unwrap();
        let router = build_wallpaper_router_with_stop(vault, tx, sse_stop_tx.clone(), addr.port());

        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let (opt_head, _) = http_call(addr, "OPTIONS", "/api/wallpaper/config", None).await;
        assert!(opt_head.starts_with("HTTP/1.1 204"));
        assert!(opt_head
            .to_ascii_lowercase()
            .contains("access-control-allow-methods: get, post, options"));

        let (get1_head, get1_body) = http_call(addr, "GET", "/api/wallpaper/config", None).await;
        assert!(get1_head.starts_with("HTTP/1.1 200"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&get1_body).unwrap(),
            json!({})
        );

        let (post_head, post_body) = http_call(
            addr,
            "POST",
            "/api/wallpaper/config",
            Some(r#"{"preset":"amber_neural","glow_intensity":1.45}"#),
        )
        .await;
        assert!(post_head.starts_with("HTTP/1.1 200"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&post_body).unwrap()["status"],
            "ok"
        );
        // POST /api/wallpaper/config must NOT emit SSE broadcasts
        assert!(rx.try_recv().is_err());

        let (get2_head, get2_body) = http_call(addr, "GET", "/api/wallpaper/config", None).await;
        assert!(get2_head.starts_with("HTTP/1.1 200"));
        let saved: serde_json::Value = serde_json::from_str(&get2_body).unwrap();
        assert_eq!(saved["preset"], "amber_neural");
        assert_eq!(saved["glow_intensity"], 1.45);

        let (graph_head, graph_body) = http_call(addr, "GET", "/api/wallpaper/graph", None).await;
        assert!(graph_head.starts_with("HTTP/1.1 200"));
        let graph_json: serde_json::Value = serde_json::from_str(&graph_body).unwrap();
        assert_eq!(graph_json["wallpaper_config"]["preset"], "amber_neural");

        let (bad_head, bad_body) = http_call(addr, "POST", "/api/wallpaper/config", Some("[]")).await;
        assert!(bad_head.starts_with("HTTP/1.1 400"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&bad_body).unwrap()["status"],
            "error"
        );

        let _ = sse_stop_tx.send(true);
        let _ = shutdown_tx.send(());
        tokio::time::timeout(Duration::from_millis(500), server_task)
            .await
            .expect("server should shut down promptly")
            .expect("server task join");
    }

    #[tokio::test]
    async fn wallpaper_bridge_sse_closes_immediately_on_stop_signal() {
        let temp = TempVaultDir::new("synapse-desktop-bridge-sse");
        let service = VaultService::open(&temp.path).expect("open temp vault");
        let vault = Arc::new(RwLock::new(service));
        let (tx, _) = broadcast::channel::<WallpaperBridgeSignal>(16);
        let (sse_stop_tx, _) = watch::channel(false);
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral port");
        let addr = listener.local_addr().unwrap();
        let router = build_wallpaper_router_with_stop(vault, tx, sse_stop_tx.clone(), addr.port());

        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let mut sse_stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("connect SSE");
        let req = format!("GET /api/wallpaper/events HTTP/1.1\r\nHost: {addr}\r\n\r\n");
        sse_stream
            .write_all(req.as_bytes())
            .await
            .expect("write SSE request");

        // Wait until initial snapshot event arrives
        let mut buf = vec![0u8; 8192];
        let mut collected = String::new();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let n = sse_stream.read(&mut buf).await.expect("read initial SSE chunk");
                assert!(n > 0, "unexpected EOF before initial snapshot");
                collected.push_str(&String::from_utf8_lossy(&buf[..n]));
                if collected.contains("event: snapshot") && collected.contains("\n\n") {
                    break;
                }
            }
        })
        .await
        .expect("receive initial SSE snapshot");

        // Trigger stop signal + graceful shutdown: open SSE stream and server must close promptly
        let _ = sse_stop_tx.send(true);
        let _ = shutdown_tx.send(());

        tokio::time::timeout(Duration::from_millis(500), async {
            loop {
                let n = sse_stream.read(&mut buf).await.expect("read until EOF");
                if n == 0 {
                    break;
                }
            }
        })
        .await
        .expect("SSE stream should close immediately on stop signal");

        tokio::time::timeout(Duration::from_millis(500), server_task)
            .await
            .expect("server should shut down cleanly without hanging on SSE")
            .expect("server task join");
    }
}
