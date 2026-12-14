use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Barrier};
use std::thread;
use synapse_core::db::open_db;
use synapse_core::mcp_export::get_mcp_client_snippets;
use synapse_core::models::{
    Actor, Frontmatter, InboxStatus, McpPermissionMode, NodeStatus, NodeType, Priority,
    SynapseError, UpsertPatch, UpsertResult,
};
use synapse_core::parser::parse_markdown;
use synapse_core::VaultService;
use uuid::Uuid;

struct TempSandbox {
    root: PathBuf,
    vault_path: PathBuf,
}

impl TempSandbox {
    fn new(prefix: &str) -> Self {
        let root = std::env::temp_dir().join(format!("synapse_chal_{prefix}_{}", Uuid::new_v4()));
        let vault_path = root.join("vault");
        fs::create_dir_all(&vault_path).unwrap();
        Self { root, vault_path }
    }
}

impl Drop for TempSandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn path_traversal_and_hidden_synapse_protection() {
    let sb = TempSandbox::new("path_sec");
    let svc = VaultService::open(&sb.vault_path).unwrap();

    // Place a real file outside the vault to prove reads/writes/deletes cannot reach it
    let outside_escape = sb.root.join("escape.md");
    let outside_content = "---\nid: secret\n---\n\n# Outside Secret\nDO NOT TOUCH\n";
    fs::write(&outside_escape, outside_content).unwrap();

    let settings_path = sb.vault_path.join(".synapse").join("settings.json");
    let settings_before = fs::read_to_string(&settings_path).unwrap();

    let evil_paths = [
        "../escape.md",
        "..\\escape.md",
        "projects/../../escape.md",
        "projects\\..\\..\\escape.md",
        "./../escape.md",
        ".synapse/settings.json",
        ".synapse\\settings.json",
        "./.synapse/settings.json",
        "sub/.hidden/note.md",
        ".hidden.md",
        "C:\\Windows\\win.ini",
        "C:/Windows/win.ini",
        "D:relative-drive.md",
    ];

    for bad in evil_paths {
        // read_node must reject / not find outside or hidden files
        assert!(
            svc.read_node(bad, true, 1).is_err(),
            "read_node should fail for '{bad}'"
        );

        // upsert_node (Human and Mcp) must reject InvalidPath
        let res_mcp = svc.upsert_node(
            bad,
            UpsertPatch {
                title: "Evil".into(),
                ..Default::default()
            },
            "overwrite attempt",
            "evil test",
            Actor::Mcp,
        );
        assert!(
            matches!(res_mcp, Err(SynapseError::InvalidPath(_))),
            "upsert_node(Mcp) should reject '{bad}' with InvalidPath, got {res_mcp:?}"
        );

        let res_human = svc.upsert_node(
            bad,
            UpsertPatch {
                title: "Evil".into(),
                ..Default::default()
            },
            "overwrite attempt",
            "evil test",
            Actor::Human,
        );
        assert!(
            matches!(res_human, Err(SynapseError::InvalidPath(_))),
            "upsert_node(Human) should reject '{bad}' with InvalidPath, got {res_human:?}"
        );

        // save_node_human must reject InvalidPath
        let save_res = svc.save_node_human(bad, Frontmatter::default(), "evil".into());
        assert!(
            matches!(save_res, Err(SynapseError::InvalidPath(_))),
            "save_node_human should reject '{bad}' with InvalidPath, got {save_res:?}"
        );

        // create_node_human must reject InvalidPath
        let create_res = svc.create_node_human(bad, "Evil".into(), NodeType::Wiki);
        assert!(
            matches!(create_res, Err(SynapseError::InvalidPath(_))),
            "create_node_human should reject '{bad}' with InvalidPath, got {create_res:?}"
        );

        // rename_node_human must reject InvalidPath as source OR destination
        let ren_dst = svc.rename_node_human("brain.md", bad);
        assert!(
            matches!(ren_dst, Err(SynapseError::InvalidPath(_))),
            "rename_node_human(dst) should reject '{bad}' with InvalidPath, got {ren_dst:?}"
        );
        let ren_src = svc.rename_node_human(bad, "wiki/renamed.md");
        assert!(
            matches!(ren_src, Err(SynapseError::InvalidPath(_))),
            "rename_node_human(src) should reject '{bad}' with InvalidPath, got {ren_src:?}"
        );

        // delete_node_human must reject InvalidPath
        let del_res = svc.delete_node_human(bad);
        assert!(
            matches!(del_res, Err(SynapseError::InvalidPath(_))),
            "delete_node_human should reject '{bad}' with InvalidPath, got {del_res:?}"
        );
    }

    // Verify outside file, .synapse/settings.json, and brain.md are completely untouched
    assert_eq!(fs::read_to_string(&outside_escape).unwrap(), outside_content);
    assert_eq!(fs::read_to_string(&settings_path).unwrap(), settings_before);
    assert!(sb.vault_path.join("brain.md").exists());
    assert!(!sb.vault_path.join("wiki/renamed.md").exists());
}

#[test]
fn code_blocks_inline_code_headings_and_malformed_yaml_immunity() {
    let sb = TempSandbox::new("parser_edge");
    let svc = VaultService::open(&sb.vault_path).unwrap();

    // 1. Nested fences (```` enclosing ```, ~~~ enclosing ```, ````~~~````),
    //    multi-backtick inline spans, unmatched backticks, UTF-8 + wikilinks, #heading fragments
    let md_fences = r#"---
id: edge-parser
type: wiki
title: Edge Parser Test
tags:
  - parser
---

# Edge Parser Test

Real link with fragment and alias: [[philosophy#autonomy|Rules]] and [[brain]].
Same-file fragment should be ignored safely: [[#local-section]].

Inline single: `[[fake-inline-1]]` and double: ``[[fake-inline-2|Alias]]`` and triple: ```[[fake-inline-3]]```.
Nested inline backtick: `` `[[fake-inline-nested]]` `` and UTF-8 café before `[[fake-utf8]]` and real [[coding-standards]] after.
Unmatched lone backtick ` should not swallow real link [[local-first-architecture]].

````markdown
Outer 4-backtick fence: [[fake-in-4backtick]]
```rust
Nested 3-backtick fence: [[fake-in-nested-3backtick]]
```
Still inside 4-backtick fence: [[fake-still-in-4backtick]]
````

~~~~text
Outer 4-tilde fence: [[fake-in-4tilde]]
~~~markdown
Nested 3-tilde fence: [[fake-in-nested-3tilde]]
~~~
```js
Nested backtick inside tilde: [[fake-backtick-in-tilde]]
```
Still inside 4-tilde fence: [[fake-still-in-4tilde]]
~~~~

After fences: [[model-context-protocol#role-in-synapse|MCP Role]].
"#;

    let parsed = parse_markdown("wiki/edge-parser.md", md_fences);
    let keys: Vec<&str> = parsed.links.iter().map(|l| l.lookup_key.as_str()).collect();
    assert_eq!(
        keys,
        vec![
            "philosophy",
            "brain",
            "coding-standards",
            "local-first-architecture",
            "model-context-protocol",
        ],
        "Unexpected extracted wikilinks: {keys:?}"
    );
    assert_eq!(parsed.links[0].raw_target, "philosophy#autonomy");
    assert_eq!(parsed.links[0].alias.as_deref(), Some("Rules"));
    assert_eq!(
        parsed.links[4].raw_target,
        "model-context-protocol#role-in-synapse"
    );
    assert_eq!(parsed.links[4].alias.as_deref(), Some("MCP Role"));

    // Index into VaultService and verify graph edges resolve #heading targets properly
    svc.upsert_node(
        "wiki/edge-parser.md",
        UpsertPatch {
            title: "Edge Parser Test".into(),
            ..Default::default()
        },
        md_fences,
        "test parser edge cases",
        Actor::Human,
    )
    .unwrap();

    let node_res = svc.read_node("edge-parser", true, 1).unwrap();
    assert_eq!(node_res.node.outgoing_links.len(), 5);
    assert!(
        node_res.node.outgoing_links.iter().all(|l| l.is_resolved),
        "All 5 real links (including #heading links) must resolve: {:?}",
        node_res.node.outgoing_links
    );

    // 2. Completely broken YAML, unclosed YAML, missing YAML, and non-string YAML fields
    let broken_yaml = "---\n: : :\nid: [unclosed\ntitle: \"unterminated\n---\n\n# Recovered H1\n\nLinks [[brain]].\n";
    let p_broken = parse_markdown("projects/broken-yaml.md", broken_yaml);
    assert_eq!(p_broken.frontmatter.id, "broken-yaml");
    assert_eq!(p_broken.frontmatter.node_type, NodeType::Project);
    assert_eq!(p_broken.frontmatter.title, "Recovered H1");
    assert_eq!(p_broken.links.len(), 1);
    assert_eq!(p_broken.links[0].lookup_key, "brain");

    let unclosed_yaml = "---\nid: never-closed\ntitle: Something\n\n# Still Content\n[[philosophy]]\n";
    let p_unclosed = parse_markdown("instructions/unclosed.md", unclosed_yaml);
    assert_eq!(p_unclosed.frontmatter.id, "unclosed");
    assert_eq!(p_unclosed.frontmatter.node_type, NodeType::Instruction);
    assert_eq!(p_unclosed.frontmatter.title, "Still Content");
    assert_eq!(p_unclosed.links.len(), 1);

    let no_yaml = "Plain body without frontmatter or heading, linking [[brain]].";
    let p_plain = parse_markdown("wiki/my_plain_note.md", no_yaml);
    assert_eq!(p_plain.frontmatter.id, "my-plain-note");
    assert_eq!(p_plain.frontmatter.title, "My Plain Note");
    assert_eq!(p_plain.frontmatter.node_type, NodeType::Wiki);
    assert_eq!(p_plain.links.len(), 1);

    let wrong_types_yaml = "---\nid: 12345\ntags: \"alpha, beta\"\nagent_writable: false\n---\n\nBody text\n";
    let p_types = parse_markdown("skills/wrong-types.md", wrong_types_yaml);
    assert_eq!(p_types.frontmatter.id, "wrong-types");
    assert_eq!(p_types.frontmatter.tags, vec!["alpha", "beta"]);
    assert!(!p_types.frontmatter.agent_writable);
    assert_eq!(p_types.frontmatter.node_type, NodeType::Skill);

    // Description containing "type:" must not suppress folder-based type inference when `type` key is omitted
    let type_in_desc = "---\nid: type-in-desc\ntitle: Type In Desc\ndescription: \"Note type: architecture\"\n---\n\nBody\n";
    let p_desc = parse_markdown("projects/type-in-desc.md", type_in_desc);
    assert_eq!(p_desc.frontmatter.node_type, NodeType::Project);
}

#[test]
fn upsert_preservation_link_nodes_idempotency_and_protected_routing() {
    let sb = TempSandbox::new("upsert_link");
    let mut svc = VaultService::open(&sb.vault_path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    // Create a node with custom id, tags, priority, description, and agent_writable: true
    svc.save_node_human(
        "projects/custom-proj.md",
        Frontmatter {
            id: "custom-stable-id".into(),
            node_type: NodeType::Project,
            title: "Custom Project".into(),
            description: "Original description".into(),
            tags: vec!["rust".into(), "core".into()],
            status: NodeStatus::Active,
            updated_at: "2026-01-01".into(),
            agent_writable: true,
            priority: Priority::High,
            project_path: None,
            last_modified_by: Some(Actor::Human),
            last_agent_modified_at: None,
        },
        "# Custom Project\n\nInitial body with [[brain]].\n".into(),
    )
    .unwrap();

    // upsert_node with omitted optional fields and accidental leading frontmatter in content
    let content_with_accidental_fm = r#"---
id: hijacked-id
agent_writable: false
tags:
  - hijacked
priority: low
---

# Custom Project

Updated body referencing [[brain]] and [[coding-standards]].
"#;

    let res = svc
        .upsert_node(
            "projects/custom-proj.md",
            UpsertPatch {
                title: "Custom Project".into(),
                ..Default::default()
            },
            content_with_accidental_fm,
            "Update project body",
            Actor::Mcp,
        )
        .unwrap();
    assert!(matches!(res, UpsertResult::Saved { .. }));

    let loaded = svc.read_node("custom-stable-id", true, 0).unwrap().node;
    assert_eq!(loaded.frontmatter.id, "custom-stable-id");
    assert!(loaded.frontmatter.agent_writable);
    assert_eq!(loaded.frontmatter.tags, vec!["rust", "core"]);
    assert_eq!(loaded.frontmatter.priority, Priority::High);
    assert_eq!(loaded.frontmatter.description, "Original description");
    assert_eq!(loaded.frontmatter.node_type, NodeType::Project);
    assert!(!loaded.content.contains("hijacked-id"));
    assert!(!loaded.raw_markdown.contains("hijacked-id"));

    // link_nodes idempotency: linking already-linked "brain" or "brain.md" must NOT duplicate [[brain]]
    let l1 = svc
        .link_nodes("custom-stable-id", "brain.md", Some("Core map"), Actor::Mcp)
        .unwrap();
    assert!(matches!(l1, UpsertResult::Saved { .. }));
    let after_l1 = svc.read_node("custom-stable-id", false, 0).unwrap().node;
    assert_eq!(after_l1.content.matches("[[brain]]").count(), 1);

    // Linking a new target adds it once; calling link_nodes again does not duplicate
    svc.link_nodes("custom-stable-id", "local-first-architecture", Some("Design"), Actor::Mcp)
        .unwrap();
    svc.link_nodes("custom-stable-id", "local-first-architecture", Some("Duplicate attempt"), Actor::Mcp)
        .unwrap();
    let after_l2 = svc.read_node("custom-stable-id", false, 0).unwrap().node;
    assert_eq!(
        after_l2
            .content
            .matches("[[local-first-architecture]]")
            .count(),
        1
    );

    // link_nodes on protected philosophy.md (agent_writable: false) must route to Agent Inbox
    let phil_before = fs::read_to_string(sb.vault_path.join("philosophy.md")).unwrap();
    let phil_link = svc
        .link_nodes("philosophy", "synapse-knowledge-engine", Some("Active engine"), Actor::Mcp)
        .unwrap();
    assert!(
        matches!(phil_link, UpsertResult::PendingApproval { .. }),
        "Expected PendingApproval for agent_writable: false philosophy.md, got {phil_link:?}"
    );
    let phil_after = fs::read_to_string(sb.vault_path.join("philosophy.md")).unwrap();
    assert_eq!(phil_before, phil_after, "philosophy.md on disk must remain untouched");
    assert_eq!(
        svc.list_inbox_items(Some(InboxStatus::Pending))
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn fts5_special_character_and_empty_query_immunity() {
    let sb = TempSandbox::new("fts5_edge");
    let svc = VaultService::open(&sb.vault_path).unwrap();

    // Add a note mentioning C++ and Rust Vec<T>
    svc.upsert_node(
        "wiki/cpp-rust-interop.md",
        UpsertPatch {
            title: "C++ and Rust Vec<T> Interop".into(),
            ..Default::default()
        },
        "# C++ and Rust Vec<T> Interop\n\nNotes on rust::vec<T> and FFI.",
        "seed fts test",
        Actor::Human,
    )
    .unwrap();

    let tricky_queries = [
        "",
        "   ",
        "---",
        "AND OR NOT () \"*:",
        "c++ / rust::vec<T>",
        "NEAR(brain philosophy)",
        "title:brain OR body:*",
        "\"unclosed quote",
        "___",
        "🔥 🚀 --- !!!",
        "((()))",
    ];

    for q in tricky_queries {
        let res = svc.search_vault(q, None, None, None, 10);
        assert!(
            res.is_ok(),
            "search_vault failed on tricky query {q:?}: {res:?}"
        );
    }

    // "c++ / rust::vec<T>" should match the C++ / Rust note without FTS5 syntax error
    let cpp_hits = svc
        .search_vault("c++ / rust::vec<T>", None, None, None, 10)
        .unwrap();
    assert!(
        cpp_hits.iter().any(|h| h.id == "cpp-rust-interop"),
        "Expected cpp-rust-interop in search results, got {cpp_hits:?}"
    );

    // Empty query WITH filter should browse filtered nodes without error
    let filtered_empty = svc
        .search_vault("", Some(NodeType::Skill), None, None, 10)
        .unwrap();
    assert_eq!(filtered_empty.len(), 3);

    // Punctuation-only query with filter must not crash
    let filtered_punct = svc
        .search_vault("---", Some(NodeType::Skill), None, None, 10)
        .unwrap();
    assert!(filtered_punct.is_empty());
}

#[test]
fn concurrent_wal_readers_and_writers_single_service() {
    let sb = TempSandbox::new("wal_shared");
    let svc = Arc::new(VaultService::open(&sb.vault_path).unwrap());

    let workers = 6;
    let barrier = Arc::new(Barrier::new(workers));
    let mut handles = Vec::new();

    for tid in 0..workers {
        let svc_c = Arc::clone(&svc);
        let bar_c = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            bar_c.wait();
            for iter in 0..10 {
                if tid % 2 == 0 {
                    // Writer
                    let path = format!("wiki/conc-{tid}-{iter}.md");
                    svc_c
                        .upsert_node(
                            &path,
                            UpsertPatch {
                                title: format!("Concurrent Note {tid}-{iter}"),
                                ..Default::default()
                            },
                            &format!("# Note {tid}-{iter}\n\nLinks [[brain]]."),
                            "concurrency test",
                            Actor::Mcp,
                        )
                        .expect("shared VaultService write must succeed");
                } else {
                    // Reader
                    let _ = svc_c.list_nodes().expect("list_nodes must succeed");
                    let _ = svc_c
                        .search_vault("brain", None, None, None, 10)
                        .expect("search_vault must succeed");
                    let _ = svc_c
                        .get_graph_data(None, 2, true, true)
                        .expect("get_graph_data must succeed");
                }
            }
        }));
    }

    for h in handles {
        h.join().expect("worker thread panicked");
    }

    let nodes = svc.list_nodes().unwrap();
    assert_eq!(nodes.len(), 12 + 30);
}

#[test]
fn concurrent_wal_multi_connection_readers_and_writers_no_sqlite_busy() {
    let sb = TempSandbox::new("wal_multiconn");
    let _init = VaultService::open(&sb.vault_path).unwrap();
    let db_path = sb.vault_path.join(".synapse").join("index.db");

    // Verify WAL mode and busy_timeout on opened DB
    {
        let conn = open_db(&db_path).unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        let timeout: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode.to_lowercase(), "wal");
        assert_eq!(timeout, 5000);
    }

    // Open independent VaultService instances sequentially first (simulating desktop + MCP already open),
    // then race concurrent readers & writers against the same .synapse/index.db
    let workers = 4;
    let services: Vec<VaultService> = (0..workers)
        .map(|_| VaultService::open(&sb.vault_path).expect("sequential VaultService::open"))
        .collect();
    let barrier = Arc::new(Barrier::new(workers));
    let mut handles = Vec::new();

    for (tid, svc) in services.into_iter().enumerate() {
        let bar = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            bar.wait();
            for iter in 0..8 {
                if tid < 2 {
                    let path = format!("wiki/proc-{tid}-{iter}.md");
                    svc.upsert_node(
                        &path,
                        UpsertPatch {
                            title: format!("MultiProc {tid}-{iter}"),
                            ..Default::default()
                        },
                        &format!("# MultiProc {tid}-{iter}\n\n[[brain]]"),
                        "multi-connection WAL test",
                        Actor::Mcp,
                    )
                    .unwrap_or_else(|e| {
                        panic!("Multi-connection writer {tid} iter {iter} failed: {e}")
                    });
                } else {
                    let _ = svc
                        .search_vault("brain", None, None, None, 10)
                        .unwrap_or_else(|e| {
                            panic!("Multi-connection reader {tid} iter {iter} failed: {e}")
                        });
                    let _ = svc.get_boot_context().unwrap_or_else(|e| {
                        panic!("Multi-connection boot_context {tid} iter {iter} failed: {e}")
                    });
                }
            }
        }));
    }

    for h in handles {
        h.join().expect("multi-connection worker panicked");
    }
}

#[test]
fn concurrent_wal_vault_service_open_does_not_fail_sqlite_busy() {
    let sb = TempSandbox::new("wal_open_race");
    let _init = VaultService::open(&sb.vault_path).unwrap();

    let vault_dir = sb.vault_path.clone();
    let workers = 4;
    let barrier = Arc::new(Barrier::new(workers));
    let mut handles = Vec::new();

    for _ in 0..workers {
        let vdir = vault_dir.clone();
        let bar = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            bar.wait();
            let _svc = VaultService::open(&vdir).expect("concurrent VaultService::open");
        }));
    }

    for h in handles {
        h.join().expect("concurrent VaultService::open worker panicked");
    }
}

#[test]
fn mcp_export_snippets_generate_valid_configs_for_temp_vault() {
    let sb = TempSandbox::new("mcp_export");
    let vault_str = sb.vault_path.to_string_lossy().to_string();
    let snippets = get_mcp_client_snippets(&vault_str);

    assert_eq!(snippets.len(), 8);
    for s in &snippets {
        assert!(!s.snippet.trim().is_empty());
    }

    // Verify JSON snippets parse cleanly and carry the exact temp vault path in args
    for (json_client, root_key) in [
        ("claude_desktop", "mcpServers"),
        ("cursor", "mcpServers"),
        ("windsurf", "mcpServers"),
        ("vscode", "servers"),
        ("zed", "context_servers"),
        ("antigravity", "mcpServers"),
    ] {
        let entry = snippets
            .iter()
            .find(|s| s.client_id == json_client)
            .expect("client snippet present");
        let parsed: serde_json::Value = serde_json::from_str(&entry.snippet)
            .unwrap_or_else(|e| panic!("Invalid JSON snippet for {json_client}: {e}"));
        let args = parsed[root_key]["synapse"]["args"]
            .as_array()
            .expect("args array");
        assert_eq!(args, &vec![json!("--vault"), json!(vault_str)]);
    }

    // Verify HTTP/SSE snippet documents 127.0.0.1:3845/sse
    let http = snippets.iter().find(|s| s.client_id == "http_sse").unwrap();
    assert!(http.snippet.contains("127.0.0.1:3845/sse"));
    assert!(http.snippet.contains(&vault_str));
    assert!(!http.auto_connect_supported);
    assert_eq!(
        json!({"transport": http.transport})["transport"],
        "http_sse"
    );
}
