use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};
use uuid::Uuid;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn copy_dir_excluding_synapse(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).expect("create dst dir");
    for entry in fs::read_dir(src).expect("read src dir") {
        let entry = entry.expect("dir entry");
        let name = entry.file_name();
        if name.to_string_lossy() == ".synapse" {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(&name);
        if src_path.is_dir() {
            copy_dir_excluding_synapse(&src_path, &dst_path);
        } else {
            fs::copy(&src_path, &dst_path).expect("copy file");
        }
    }
}

struct ChildGuard {
    child: Child,
}

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn send_frame(stdin: &mut ChildStdin, payload: &Value) {
    let line = serde_json::to_string(payload).expect("serialize JSON-RPC payload");
    writeln!(stdin, "{line}").expect("write line to stdin");
    stdin.flush().expect("flush stdin");
}

fn read_frame(reader: &mut BufReader<ChildStdout>) -> Value {
    let mut line = String::new();
    let n = reader.read_line(&mut line).expect("read line from stdout");
    assert!(n > 0, "unexpected EOF on synapse-mcp stdout");
    serde_json::from_str(line.trim()).unwrap_or_else(|e| {
        panic!("invalid JSON on stdout: {e}; raw line: {line:?}");
    })
}

#[test]
fn stdio_mcp_smoke_end_to_end() {
    let source_vault = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("vault");
    assert!(
        source_vault.exists(),
        "Expected starter vault at {}",
        source_vault.display()
    );

    let temp_dir = TempDirGuard::new("synapse-mcp-smoke");
    copy_dir_excluding_synapse(&source_vault, &temp_dir.path);

    let philosophy_before =
        fs::read_to_string(temp_dir.path.join("philosophy.md")).expect("read temp philosophy.md");

    let exe = env!("CARGO_BIN_EXE_synapse-mcp");
    let mut child = Command::new(exe)
        .arg("--vault")
        .arg(&temp_dir.path)
        .arg("--stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn synapse-mcp.exe");

    let mut stdin = child.stdin.take().expect("take stdin");
    let stdout = child.stdout.take().expect("take stdout");
    let mut reader = BufReader::new(stdout);
    let mut guard = ChildGuard { child };

    // 1. initialize
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "mcp-smoke-test", "version": "1.0.0" }
            }
        }),
    );
    let init_resp = read_frame(&mut reader);
    assert_eq!(init_resp["id"], 1);
    assert_eq!(init_resp["result"]["protocolVersion"], "2024-11-05");
    assert_eq!(init_resp["result"]["serverInfo"]["name"], "synapse-mcp");
    assert!(init_resp["result"]["capabilities"]["tools"].is_object());
    assert!(init_resp["result"]["capabilities"]["resources"].is_object());
    assert!(init_resp["result"]["capabilities"]["prompts"].is_object());

    // 2. notifications/initialized (MUST produce ZERO stdout), immediately followed by ping
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
            "params": {}
        }),
    );
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "ping",
            "params": {}
        }),
    );
    let ping_resp = read_frame(&mut reader);
    assert_eq!(
        ping_resp["id"], 2,
        "notifications/initialized must emit zero stdout before ping response"
    );
    assert!(ping_resp["result"].is_object());

    // 3. tools/list -> exact 9 tools
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/list",
            "params": {}
        }),
    );
    let tools_resp = read_frame(&mut reader);
    let tools = tools_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    assert_eq!(tools.len(), 9, "expected exactly 9 MCP tools");
    let tool_names: Vec<&str> = tools
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    for expected in [
        "get_boot_context",
        "search_vault",
        "read_node",
        "list_skills",
        "get_skill",
        "upsert_node",
        "log_conversation",
        "save_new_skill",
        "link_nodes",
    ] {
        assert!(
            tool_names.contains(&expected),
            "missing expected tool '{expected}' in {tool_names:?}"
        );
    }
    for tool in tools {
        assert!(tool["annotations"]["readOnlyHint"].is_boolean());
        assert_eq!(tool["annotations"]["destructiveHint"], false);
    }

    let log_conv_tool = tools
        .iter()
        .find(|t| t["name"] == "log_conversation")
        .expect("log_conversation tool");
    assert_eq!(
        log_conv_tool["inputSchema"]["properties"]["project_id"]["type"],
        "string"
    );
    let required = log_conv_tool["inputSchema"]["required"]
        .as_array()
        .expect("log_conversation required array");
    assert!(
        !required.iter().any(|v| v.as_str() == Some("project_id")),
        "project_id must remain optional on log_conversation"
    );

    // 4. resources/list -> exact 5 entries + resources/templates/list + resources/read
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "resources/list",
            "params": {}
        }),
    );
    let res_resp = read_frame(&mut reader);
    let resources = res_resp["result"]["resources"]
        .as_array()
        .expect("resources array");
    assert_eq!(resources.len(), 5, "expected exactly 5 MCP resources/templates");
    let uris: Vec<&str> = resources.iter().filter_map(|r| r["uri"].as_str()).collect();
    for expected_uri in [
        "vault://core/brain",
        "vault://core/philosophy",
        "vault://skills/index",
        "vault://projects/active",
        "vault://node/{id}",
    ] {
        assert!(uris.contains(&expected_uri), "missing resource '{expected_uri}'");
    }

    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 40,
            "method": "resources/templates/list",
            "params": {}
        }),
    );
    let tmpl_resp = read_frame(&mut reader);
    let templates = tmpl_resp["result"]["resourceTemplates"]
        .as_array()
        .expect("resourceTemplates array");
    assert_eq!(templates.len(), 1);
    assert_eq!(templates[0]["uriTemplate"], "vault://node/{id}");

    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 41,
            "method": "resources/read",
            "params": { "uri": "vault://core/brain" }
        }),
    );
    let brain_res = read_frame(&mut reader);
    let brain_text = brain_res["result"]["contents"][0]["text"]
        .as_str()
        .expect("brain markdown text");
    assert!(brain_text.contains("Brain"));

    // 5. prompts/list -> exact 4 prompts + prompts/get
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "prompts/list",
            "params": {}
        }),
    );
    let prompts_resp = read_frame(&mut reader);
    let prompts = prompts_resp["result"]["prompts"]
        .as_array()
        .expect("prompts array");
    assert_eq!(prompts.len(), 4, "expected exactly 4 MCP prompts");
    let prompt_names: Vec<&str> = prompts
        .iter()
        .filter_map(|p| p["name"].as_str())
        .collect();
    for expected in [
        "boot-agent",
        "end-session-sync",
        "load-project-context",
        "distill-skill",
    ] {
        assert!(
            prompt_names.contains(&expected),
            "missing prompt '{expected}'"
        );
    }

    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 51,
            "method": "prompts/get",
            "params": {
                "name": "load-project-context",
                "arguments": { "project_id": "synapse-knowledge-engine" }
            }
        }),
    );
    let prompt_get_resp = read_frame(&mut reader);
    let prompt_text = prompt_get_resp["result"]["messages"][0]["content"]["text"]
        .as_str()
        .expect("prompt text");
    assert!(prompt_text.contains("synapse-knowledge-engine"));

    // 6. tools/call -> get_boot_context
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "get_boot_context",
                "arguments": {}
            }
        }),
    );
    let boot_resp = read_frame(&mut reader);
    assert_eq!(boot_resp["result"]["isError"], false);
    let boot_payload: Value = serde_json::from_str(
        boot_resp["result"]["content"][0]["text"]
            .as_str()
            .expect("boot text"),
    )
    .expect("boot JSON");
    assert!(boot_payload["brain"].is_object());
    assert!(boot_payload["philosophy"].is_object());
    assert!(
        !boot_payload["active_projects"]
            .as_array()
            .expect("active_projects")
            .is_empty()
    );
    assert!(
        !boot_payload["skills_catalog"]
            .as_array()
            .expect("skills_catalog")
            .is_empty()
    );
    assert_eq!(boot_payload["compact_mode"], true);
    assert_eq!(boot_payload["brain_truncated"], false);

    // 6b. tools/call -> get_boot_context with full=true & include_backlinks=true
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 601,
            "method": "tools/call",
            "params": {
                "name": "get_boot_context",
                "arguments": {
                    "full": true,
                    "include_backlinks": true
                }
            }
        }),
    );
    let full_boot_resp = read_frame(&mut reader);
    assert_eq!(full_boot_resp["result"]["isError"], false);
    let full_boot_payload: Value = serde_json::from_str(
        full_boot_resp["result"]["content"][0]["text"]
            .as_str()
            .expect("full boot text"),
    )
    .expect("full boot JSON");
    assert_eq!(full_boot_payload["compact_mode"], false);

    // 7. tools/call -> search_vault
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "search_vault",
                "arguments": {
                    "query": "architecture",
                    "limit": 5
                }
            }
        }),
    );
    let search_resp = read_frame(&mut reader);
    assert_eq!(search_resp["result"]["isError"], false);
    let hits: Vec<Value> = serde_json::from_str(
        search_resp["result"]["content"][0]["text"]
            .as_str()
            .expect("search text"),
    )
    .expect("search hits JSON");
    assert!(!hits.is_empty(), "expected search_vault hits for 'architecture'");

    // 8. tools/call -> upsert_node on protected philosophy.md -> pending_approval
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "upsert_node",
                "arguments": {
                    "path": "philosophy.md",
                    "title": "Philosophy — Agent Constitution",
                    "content": "# Philosophy — Agent Constitution\n\nProposed amendment from MCP smoke test.\n",
                    "reason": "Smoke test verifying protected node routes to Agent Inbox"
                }
            }
        }),
    );
    let upsert_resp = read_frame(&mut reader);
    assert_eq!(upsert_resp["result"]["isError"], false);
    let upsert_payload: Value = serde_json::from_str(
        upsert_resp["result"]["content"][0]["text"]
            .as_str()
            .expect("upsert text"),
    )
    .expect("upsert JSON");
    assert_eq!(upsert_payload["status"], "pending_approval");
    assert_eq!(upsert_payload["target_path"], "philosophy.md");
    assert!(upsert_payload["inbox_id"].as_str().is_some_and(|s| !s.is_empty()));

    let philosophy_after =
        fs::read_to_string(temp_dir.path.join("philosophy.md")).expect("re-read temp philosophy.md");
    assert_eq!(
        philosophy_before, philosophy_after,
        "protected philosophy.md must NOT be overwritten directly on disk"
    );

    // 8b. tools/call -> log_conversation with project_id -> auto-creates project, links brain.md, links conversation
    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 81,
            "method": "tools/call",
            "params": {
                "name": "log_conversation",
                "arguments": {
                    "title": "MCP Project Auto Sync",
                    "summary": "Verified stdio project-linked conversation logging.",
                    "key_decisions": ["Auto-create project when absent"],
                    "action_items": ["Review linked nodes"],
                    "linked_nodes": ["coding-standards"],
                    "project_id": "stdio-auto-project",
                    "project_path": "D:\\workspaces\\stdio-auto-project"
                }
            }
        }),
    );
    let log_resp = read_frame(&mut reader);
    assert_eq!(log_resp["result"]["isError"], false);
    let log_payload: Value = serde_json::from_str(
        log_resp["result"]["content"][0]["text"]
            .as_str()
            .expect("log_conversation text"),
    )
    .expect("log_conversation JSON");
    assert_eq!(log_payload["status"], "saved");
    let conv_rel_path = log_payload["relative_path"]
        .as_str()
        .expect("conversation relative_path");
    assert!(conv_rel_path.starts_with("conversations/"));

    let auto_proj_path = temp_dir.path.join("projects").join("stdio-auto-project.md");
    assert!(
        auto_proj_path.exists(),
        "projects/stdio-auto-project.md should be auto-created"
    );
    let auto_proj_raw = fs::read_to_string(&auto_proj_path).expect("read auto-created project");
    assert!(auto_proj_raw.contains("type: project"));
    assert!(auto_proj_raw.contains("status: active"));
    assert!(auto_proj_raw.contains("agent_writable: true"));
    assert!(auto_proj_raw.contains("project_path:"));

    let brain_after_log =
        fs::read_to_string(temp_dir.path.join("brain.md")).expect("read brain.md after log");
    assert!(
        brain_after_log.contains("[[stdio-auto-project]]"),
        "brain.md should link to [[stdio-auto-project]]"
    );

    let conv_raw =
        fs::read_to_string(temp_dir.path.join(conv_rel_path)).expect("read logged conversation");
    assert!(conv_raw.contains("## Related Nodes\n\n- [[stdio-auto-project]]\n- [[coding-standards]]"));

    // 9. Dynamic settings reload: switch mcp_permission_mode to read_only without restarting server
    let settings_path = temp_dir.path.join(".synapse").join("settings.json");
    let raw_settings = fs::read_to_string(&settings_path).expect("read settings.json");
    let mut settings_val: Value = serde_json::from_str(&raw_settings).expect("parse settings.json");
    settings_val["mcp_permission_mode"] = json!("read_only");
    fs::write(
        &settings_path,
        serde_json::to_string_pretty(&settings_val).unwrap(),
    )
    .expect("write updated settings.json");

    send_frame(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "upsert_node",
                "arguments": {
                    "path": "projects/blocked-in-readonly.md",
                    "title": "Blocked In ReadOnly",
                    "content": "# Blocked\n",
                    "reason": "Verify dynamic reload of read_only mode"
                }
            }
        }),
    );
    let blocked_resp = read_frame(&mut reader);
    assert_eq!(blocked_resp["result"]["isError"], true);
    let blocked_payload: Value = serde_json::from_str(
        blocked_resp["result"]["content"][0]["text"]
            .as_str()
            .expect("blocked text"),
    )
    .expect("blocked JSON");
    assert_eq!(blocked_payload["permission_denied"], true);
    assert!(!temp_dir.path.join("projects/blocked-in-readonly.md").exists());

    // Close stdin and wait for clean exit
    drop(stdin);
    let status = guard.child.wait().expect("wait for synapse-mcp exit");
    assert!(
        status.success(),
        "synapse-mcp exited with non-zero status: {status}"
    );
}

fn send_http_request_with_body(
    addr: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> (String, String) {
    let sock_addr: std::net::SocketAddr = addr.parse().expect("valid socket addr");
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut stream = loop {
        match TcpStream::connect_timeout(&sock_addr, Duration::from_millis(300)) {
            Ok(s) => break s,
            Err(_) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => panic!("failed to connect to {addr}: {e}"),
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("set read timeout");

    let req = if let Some(payload) = body {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        )
    } else {
        format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n")
    };
    stream.write_all(req.as_bytes()).expect("write HTTP request");

    let mut raw = String::new();
    stream.read_to_string(&mut raw).expect("read HTTP response");
    let (head, resp_body) = raw
        .split_once("\r\n\r\n")
        .expect("valid HTTP response headers/body separator");
    (head.to_string(), resp_body.to_string())
}

fn send_http_request(addr: &str, method: &str, path: &str) -> (String, String) {
    send_http_request_with_body(addr, method, path, None)
}

#[test]
fn http_wallpaper_endpoints_expose_cors_and_snapshot() {
    let source_vault = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("vault");
    assert!(source_vault.exists());

    let temp_dir = TempDirGuard::new("synapse-mcp-wallpaper");
    copy_dir_excluding_synapse(&source_vault, &temp_dir.path);

    let free_port = {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        listener.local_addr().unwrap().port()
    };
    let addr = format!("127.0.0.1:{free_port}");

    let exe = env!("CARGO_BIN_EXE_synapse-mcp");
    let child = Command::new(exe)
        .arg("--vault")
        .arg(&temp_dir.path)
        .arg("--http")
        .arg(&addr)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn synapse-mcp --http");
    let _guard = ChildGuard { child };

    let (health_head, health_body) = send_http_request(&addr, "GET", "/api/wallpaper/health");
    assert!(health_head.starts_with("HTTP/1.1 200"));
    assert!(health_head
        .to_ascii_lowercase()
        .contains("access-control-allow-origin: *"));
    let health_json: Value = serde_json::from_str(&health_body).expect("parse health JSON");
    assert_eq!(health_json["status"], "ok");
    assert_eq!(health_json["source"], "synapse-mcp");
    assert!(health_json["node_count"].as_u64().unwrap_or(0) >= 12);

    let (graph_head, graph_body) = send_http_request(&addr, "GET", "/api/wallpaper/graph");
    assert!(graph_head.starts_with("HTTP/1.1 200"));
    assert!(graph_head
        .to_ascii_lowercase()
        .contains("access-control-allow-origin: *"));
    let graph_json: Value = serde_json::from_str(&graph_body).expect("parse graph JSON");
    assert_eq!(graph_json["source"], "synapse-mcp");
    assert!(graph_json["graph"]["nodes"].as_array().unwrap().len() >= 12);
    assert!(!graph_json["graph"]["edges"].as_array().unwrap().is_empty());

    let (opt_head, _) = send_http_request(&addr, "OPTIONS", "/api/wallpaper/graph");
    assert!(opt_head.starts_with("HTTP/1.1 204"));
    assert!(opt_head
        .to_ascii_lowercase()
        .contains("access-control-allow-origin: *"));
    assert!(opt_head
        .to_ascii_lowercase()
        .contains("access-control-allow-methods: get, post, options"));

    // Initial GET /api/wallpaper/config returns {}
    let (cfg_get_head, cfg_get_body) = send_http_request(&addr, "GET", "/api/wallpaper/config");
    assert!(cfg_get_head.starts_with("HTTP/1.1 200"));
    let cfg_get_json: Value = serde_json::from_str(&cfg_get_body).expect("parse initial config JSON");
    assert_eq!(cfg_get_json, json!({}));

    // POST /api/wallpaper/config saves to disk
    let post_payload = r#"{"preset":"cyber_neon","glow_intensity":1.8}"#;
    let (cfg_post_head, cfg_post_body) =
        send_http_request_with_body(&addr, "POST", "/api/wallpaper/config", Some(post_payload));
    assert!(cfg_post_head.starts_with("HTTP/1.1 200"));
    let cfg_post_json: Value = serde_json::from_str(&cfg_post_body).expect("parse POST config JSON");
    assert_eq!(cfg_post_json["status"], "ok");

    let disk_cfg_path = temp_dir.path.join(".synapse").join("wallpaper-config.json");
    assert!(
        disk_cfg_path.exists(),
        "expected persisted config at {}",
        disk_cfg_path.display()
    );
    let disk_cfg_json: Value = serde_json::from_str(
        &fs::read_to_string(&disk_cfg_path).expect("read wallpaper-config.json"),
    )
    .expect("parse disk wallpaper-config.json");
    assert_eq!(disk_cfg_json["preset"], "cyber_neon");
    assert_eq!(disk_cfg_json["glow_intensity"], 1.8);

    // Subsequent GET /api/wallpaper/config and GET /api/wallpaper/graph include saved config
    let (cfg_get2_head, cfg_get2_body) = send_http_request(&addr, "GET", "/api/wallpaper/config");
    assert!(cfg_get2_head.starts_with("HTTP/1.1 200"));
    let cfg_get2_json: Value =
        serde_json::from_str(&cfg_get2_body).expect("parse persisted config JSON");
    assert_eq!(cfg_get2_json["preset"], "cyber_neon");
    assert_eq!(cfg_get2_json["glow_intensity"], 1.8);

    let (graph2_head, graph2_body) = send_http_request(&addr, "GET", "/api/wallpaper/graph");
    assert!(graph2_head.starts_with("HTTP/1.1 200"));
    let graph2_json: Value =
        serde_json::from_str(&graph2_body).expect("parse graph JSON after config save");
    assert_eq!(graph2_json["wallpaper_config"]["preset"], "cyber_neon");
    assert_eq!(graph2_json["wallpaper_config"]["glow_intensity"], 1.8);

    // Non-object JSON returns 400 and preserves existing disk config
    let (bad_post_head, bad_post_body) =
        send_http_request_with_body(&addr, "POST", "/api/wallpaper/config", Some("[]"));
    assert!(bad_post_head.starts_with("HTTP/1.1 400"));
    let bad_post_json: Value = serde_json::from_str(&bad_post_body).expect("parse 400 JSON");
    assert_eq!(bad_post_json["status"], "error");
}
