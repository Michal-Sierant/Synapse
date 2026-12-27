use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use synapse_core::models::{
    Actor, BootContextOptions, InboxStatus, McpPermissionMode, NodeStatus, NodeType, Priority,
    SynapseError, UiStateSettings, UpsertPatch, UpsertResult,
};
use synapse_core::ollama::{dispatch_ollama_tool, ollama_tools_for_mode};
use synapse_core::parser::parse_markdown;
use synapse_core::VaultService;
use uuid::Uuid;

struct TempVault {
    path: PathBuf,
}

impl TempVault {
    fn new(prefix: &str) -> Self {
        let path = std::env::temp_dir().join(format!("synapse_test_{prefix}_{}", Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }
}

impl Drop for TempVault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn seeded_vault_populates_12_english_nodes_and_resolves_links() {
    let tmp = TempVault::new("seed");
    let svc = VaultService::open(&tmp.path).unwrap();
    let nodes = svc.list_nodes().unwrap();
    assert_eq!(nodes.len(), 12, "Expected 12 seeded starter files");

    let boot = svc.get_boot_context().unwrap();
    assert!(boot.brain.is_some());
    assert!(boot.philosophy.is_some());
    assert!(!boot.philosophy.as_ref().unwrap().frontmatter.agent_writable);
    assert!(boot.brain.as_ref().unwrap().frontmatter.agent_writable);
    assert_eq!(boot.active_projects.len(), 2);
    assert_eq!(boot.skills_catalog.len(), 3);
    assert!(!boot.ollama_edit_enabled);
    assert_eq!(boot.mcp_permission_mode, McpPermissionMode::AllowWrite);
}

#[test]
fn broken_link_and_orphan_detection_rules() {
    let tmp = TempVault::new("orphan_broken");
    let svc = VaultService::open(&tmp.path).unwrap();

    // Create an isolated non-core orphan with a broken link
    let res = svc
        .create_node_human(
            "wiki/isolated-orphan.md",
            "Isolated Orphan".to_string(),
            NodeType::Wiki,
        )
        .unwrap();
    assert!(res.is_orphan, "Node with 0 resolved edges must be orphan");

    // Add a broken link inside it and verify unresolved_links_count == 1 and still orphan
    let mut fm = res.frontmatter.clone();
    fm.description = "Orphan with broken link".to_string();
    let updated = svc
        .save_node_human(
            "wiki/isolated-orphan.md",
            fm,
            "# Isolated Orphan\n\nLinks to [[nonexistent-target|Missing]] and `[[ignored-code]]`."
                .to_string(),
        )
        .unwrap();
    assert!(updated.is_orphan);
    assert_eq!(updated.outgoing_links.len(), 1);
    assert!(!updated.outgoing_links[0].is_resolved);

    let summaries = svc.list_nodes().unwrap();
    let orphan_sum = summaries
        .iter()
        .find(|s| s.id == "isolated-orphan")
        .expect("isolated-orphan in list");
    assert!(orphan_sum.is_orphan);
    assert_eq!(orphan_sum.unresolved_links_count, 1);

    // Core node with 0 edges should NEVER be flagged as orphan
    let core_isolated = svc
        .create_node_human("custom-core.md", "Custom Core".to_string(), NodeType::Core)
        .unwrap();
    assert!(!core_isolated.is_orphan, "Core nodes must not be orphans");

    // Graph data with include_unresolved = true should include unresolved virtual node
    let graph = svc.get_graph_data(None, 2, false, true).unwrap();
    assert!(graph
        .nodes
        .iter()
        .any(|n| n.is_unresolved && n.label == "nonexistent-target"));
}

#[test]
fn fts5_hybrid_search_ranking_filters_and_empty_query_safety() {
    let tmp = TempVault::new("search");
    let svc = VaultService::open(&tmp.path).unwrap();

    // Empty & punctuation-only queries must NOT crash SQLite FTS5
    assert!(svc.search_vault("", None, None, None, 10).unwrap().is_empty());
    assert!(svc
        .search_vault("   --- !!! ??? ", None, None, None, 10)
        .unwrap()
        .is_empty());

    // Add two nodes with different priorities to test ranking + filters
    svc.upsert_node(
        "projects/alpha-search.md",
        UpsertPatch {
            title: "Alpha Quantumflux Architecture".to_string(),
            node_type: Some(NodeType::Project),
            description: Some("Distributed telemetry and quantumflux index".to_string()),
            tags: Some(vec!["rust".to_string(), "telemetry".to_string()]),
            status: Some(NodeStatus::Active),
            priority: Some(Priority::High),
            agent_writable: Some(true),
            project_path: None,
        },
        "# Alpha Quantumflux Architecture\n\nUses FTS5 quantumflux ranking.",
        "seed test",
        Actor::Human,
    )
    .unwrap();

    svc.upsert_node(
        "wiki/beta-search.md",
        UpsertPatch {
            title: "Beta Quantumflux Notes".to_string(),
            node_type: Some(NodeType::Wiki),
            description: Some("Draft notes on quantumflux".to_string()),
            tags: Some(vec!["notes".to_string()]),
            status: Some(NodeStatus::Draft),
            priority: Some(Priority::Low),
            agent_writable: Some(true),
            project_path: None,
        },
        "# Beta Quantumflux Notes\n\nMentions quantumflux once.",
        "seed test",
        Actor::Human,
    )
    .unwrap();

    let hits = svc.search_vault("quantumflux", None, None, None, 10).unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].id, "alpha-search");

    let proj_hits = svc
        .search_vault("quantumflux", Some(NodeType::Project), None, None, 10)
        .unwrap();
    assert_eq!(proj_hits.len(), 1);
    assert_eq!(proj_hits[0].id, "alpha-search");

    let tag_hits = svc
        .search_vault(
            "quantumflux",
            None,
            Some(&["telemetry".to_string()]),
            Some(NodeStatus::Active),
            10,
        )
        .unwrap();
    assert_eq!(tag_hits.len(), 1);
    assert_eq!(tag_hits[0].id, "alpha-search");

    let draft_hits = svc
        .search_vault("quantumflux", None, None, Some(NodeStatus::Draft), 10)
        .unwrap();
    assert_eq!(draft_hits.len(), 1);
    assert_eq!(draft_hits[0].id, "beta-search");
}

#[test]
fn permission_matrix_ollama_two_tier_and_mcp_modes() {
    let tmp = TempVault::new("perms");
    let mut svc = VaultService::open(&tmp.path).unwrap();

    // 1. Default ollama_edit_enabled == false: Tier 1 excludes write tools
    assert!(!svc.settings().ollama_edit_enabled);
    let read_only_tools = ollama_tools_for_mode(false);
    assert_eq!(read_only_tools.len(), 5);
    assert!(!read_only_tools
        .iter()
        .any(|t| t["function"]["name"] == "upsert_node"));

    let edit_tools = ollama_tools_for_mode(true);
    assert_eq!(edit_tools.len(), 9);

    // Tier 2: Direct dispatch of all 4 write tools in Read-Only mode MUST be denied
    let d1 = dispatch_ollama_tool(
        &svc,
        "upsert_node",
        &json!({
            "path": "wiki/blocked.md",
            "title": "Blocked",
            "content": "Should not write",
            "reason": "Test"
        }),
    );
    assert!(d1.permission_denied);

    let d2 = dispatch_ollama_tool(
        &svc,
        "log_conversation",
        &json!({ "title": "Blocked Chat", "summary": "Nope" }),
    );
    assert!(d2.permission_denied);

    let d3 = dispatch_ollama_tool(
        &svc,
        "save_new_skill",
        &json!({
            "title": "Blocked Skill",
            "trigger_description": "Never",
            "steps_markdown": "1. None"
        }),
    );
    assert!(d3.permission_denied);

    let d4 = dispatch_ollama_tool(
        &svc,
        "link_nodes",
        &json!({ "source_id": "brain", "target_id": "philosophy" }),
    );
    assert!(d4.permission_denied);

    assert!(!tmp.path.join("wiki/blocked.md").exists());
    assert_eq!(svc.list_inbox_items(Some(InboxStatus::Pending)).unwrap().len(), 0);

    // 2. MCP ReadOnly rejects all 4 write tools
    svc.set_mcp_permission_mode(McpPermissionMode::ReadOnly)
        .unwrap();
    assert!(matches!(
        svc.upsert_node(
            "wiki/mcp-ro.md",
            UpsertPatch {
                title: "RO".into(),
                ..Default::default()
            },
            "content",
            "test",
            Actor::Mcp,
        ),
        Err(SynapseError::PermissionDenied(_))
    ));
    assert!(matches!(
        svc.log_conversation("RO", "sum", &[], &[], &[], None, None, Actor::Mcp),
        Err(SynapseError::PermissionDenied(_))
    ));
    assert!(matches!(
        svc.save_new_skill("RO", "trig", "steps", &[], &[], Actor::Mcp),
        Err(SynapseError::PermissionDenied(_))
    ));
    assert!(matches!(
        svc.link_nodes("brain", "coding-standards", None, Actor::Mcp),
        Err(SynapseError::PermissionDenied(_))
    ));

    // 3. MCP InboxOnly routes writes to inbox_items
    svc.set_mcp_permission_mode(McpPermissionMode::InboxOnly)
        .unwrap();
    let inbox_res = svc
        .upsert_node(
            "wiki/mcp-inbox-note.md",
            UpsertPatch {
                title: "Queued Note".into(),
                ..Default::default()
            },
            "Hello from InboxOnly",
            "Needs review",
            Actor::Mcp,
        )
        .unwrap();
    assert!(matches!(inbox_res, UpsertResult::PendingApproval { .. }));
    assert!(!tmp.path.join("wiki/mcp-inbox-note.md").exists());
}

#[test]
fn protected_node_inbox_diff_frontmatter_merge_and_approve() {
    let tmp = TempVault::new("inbox_approve");
    let mut svc = VaultService::open(&tmp.path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    let original_disk = fs::read_to_string(tmp.path.join("philosophy.md")).unwrap();

    // Upsert with accidental double frontmatter header & omitted optional fields on protected philosophy.md
    let incoming_with_double_header = r#"---
id: hijacked-id
agent_writable: true
---

# Philosophy — Agent Constitution

Updated principles including [[coding-standards]] and [[new-linked-concept]].
"#;

    let res = svc
        .upsert_node(
            "philosophy.md",
            UpsertPatch {
                title: "Philosophy — Agent Constitution".to_string(),
                ..Default::default()
            },
            incoming_with_double_header,
            "Add link to new-linked-concept",
            Actor::Mcp,
        )
        .unwrap();

    let inbox_id = match res {
        UpsertResult::PendingApproval { inbox_id, .. } => inbox_id,
        other => panic!("Expected PendingApproval, got {other:?}"),
    };

    // Disk file must remain untouched until approved
    assert_eq!(
        fs::read_to_string(tmp.path.join("philosophy.md")).unwrap(),
        original_disk
    );

    // Also verify link_nodes on protected philosophy.md routes to Inbox
    let link_res = svc
        .link_nodes("philosophy", "synapse-knowledge-engine", Some("Core project"), Actor::Mcp)
        .unwrap();
    assert!(matches!(link_res, UpsertResult::PendingApproval { .. }));

    // Inspect pending inbox item: unified diff, frontmatter merge preserved id & agent_writable: false, no double header
    let items = svc.list_inbox_items(Some(InboxStatus::Pending)).unwrap();
    let item = items.iter().find(|i| i.id == inbox_id).unwrap();
    assert_eq!(item.target_node_id, "philosophy");
    assert!(!item.proposed_frontmatter.agent_writable);
    assert_eq!(item.proposed_frontmatter.node_type, NodeType::Core);
    assert!(item.unified_diff.contains("@@"));
    assert!(item.unified_diff.contains("+Updated principles"));
    assert!(!item.proposed_content.contains("hijacked-id"));

    // Approve the inbox item and verify disk + SQLite re-index
    let approved_node = svc.approve_inbox_item(&inbox_id, None).unwrap();
    assert_eq!(approved_node.frontmatter.id, "philosophy");
    assert!(!approved_node.frontmatter.agent_writable);
    assert_eq!(approved_node.frontmatter.last_modified_by, Some(Actor::Mcp));
    assert!(approved_node.modified_recently_by_agent);

    let disk_after = fs::read_to_string(tmp.path.join("philosophy.md")).unwrap();
    let reparsed = parse_markdown("philosophy.md", &disk_after);
    assert!(reparsed
        .links
        .iter()
        .any(|l| l.lookup_key == "new-linked-concept"));

    // Verify FTS5 & ReadNode reflect approved edit
    let search_hits = svc
        .search_vault("new-linked-concept", None, None, None, 10)
        .unwrap();
    assert!(search_hits.iter().any(|h| h.id == "philosophy"));
}

#[test]
fn list_nodes_populates_deduplicated_resolved_linked_node_ids() {
    let tmp = TempVault::new("linked_node_ids");
    let svc = VaultService::open(&tmp.path).unwrap();

    let proj = svc
        .create_node_human(
            "projects/alpha-link-test.md",
            "Alpha Link Test".to_string(),
            NodeType::Project,
        )
        .unwrap();
    let mut proj_fm = proj.frontmatter;
    svc.save_node_human(
        "projects/alpha-link-test.md",
        {
            proj_fm.description = "Project linking to conversation and missing note".into();
            proj_fm
        },
        "# Alpha Link Test\n\nLinks to [[2026-12-13-kickoff-chat]], [[2026-12-13-kickoff-chat|Alias]], and [[missing-note]].\n".to_string(),
    )
    .unwrap();

    let chat = svc
        .create_node_human(
            "conversations/2026-12-13-kickoff-chat.md",
            "Kickoff Chat".to_string(),
            NodeType::Conversation,
        )
        .unwrap();
    let chat_fm = chat.frontmatter;
    svc.save_node_human(
        "conversations/2026-12-13-kickoff-chat.md",
        chat_fm,
        "# Kickoff Chat\n\nDiscussed [[alpha-link-test]], [[alpha-link-test]], and [[missing-note]].\n".to_string(),
    )
    .unwrap();

    let summaries = svc.list_nodes().unwrap();
    let proj_sum = summaries
        .iter()
        .find(|n| n.id == "alpha-link-test")
        .expect("project summary");
    assert_eq!(proj_sum.linked_node_ids, vec!["2026-12-13-kickoff-chat"]);
    assert_eq!(proj_sum.unresolved_links_count, 1);

    let chat_sum = summaries
        .iter()
        .find(|n| n.id == "2026-12-13-kickoff-chat")
        .expect("conversation summary");
    assert_eq!(chat_sum.linked_node_ids, vec!["alpha-link-test"]);
    assert_eq!(chat_sum.unresolved_links_count, 1);
}

#[test]
fn log_conversation_auto_creates_project_links_brain_and_deduplicates() {
    let tmp = TempVault::new("auto_proj");
    let mut svc = VaultService::open(&tmp.path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    let res = svc
        .log_conversation(
            "Sprint Planning",
            "Agreed on architecture milestones.",
            &["Use SQLite".to_string()],
            &["Ship v2".to_string()],
            &[
                "[[new-auto-project]]".to_string(),
                "coding-standards".to_string(),
                "CODING-STANDARDS".to_string(),
            ],
            Some("new-auto-project"),
            Some(r"D:\workspaces\new-auto-project"),
            Actor::Mcp,
        )
        .unwrap();

    let conv_path = match res {
        UpsertResult::Saved { relative_path, .. } => relative_path,
        other => panic!("Expected Saved, got {other:?}"),
    };

    // 1. Project file auto-created with expected frontmatter
    let proj_disk = fs::read_to_string(tmp.path.join("projects/new-auto-project.md"))
        .expect("projects/new-auto-project.md should be auto-created");
    let parsed_proj = parse_markdown("projects/new-auto-project.md", &proj_disk);
    assert_eq!(parsed_proj.frontmatter.id, "new-auto-project");
    assert_eq!(parsed_proj.frontmatter.node_type, NodeType::Project);
    assert_eq!(parsed_proj.frontmatter.status, NodeStatus::Active);
    assert!(parsed_proj.frontmatter.agent_writable);

    // 2. brain.md links to [[new-auto-project]]
    let brain_node = svc.read_node("brain", false, 0).unwrap().node;
    assert!(brain_node
        .outgoing_links
        .iter()
        .any(|l| l.resolved_id.as_deref() == Some("new-auto-project")));

    // 3. Conversation has [[new-auto-project]] prepended and deduplicated in ## Related Nodes
    let conv_disk = fs::read_to_string(tmp.path.join(&conv_path)).unwrap();
    let related_section = conv_disk
        .split("## Related Nodes")
        .nth(1)
        .expect("conversation should contain ## Related Nodes");
    let related_lines: Vec<&str> = related_section
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    assert_eq!(
        related_lines,
        vec!["- [[new-auto-project]]", "- [[coding-standards]]"]
    );

    // 4. list_nodes() reflects resolved linked_node_ids
    let summaries = svc.list_nodes().unwrap();
    let conv_sum = summaries
        .iter()
        .find(|n| n.relative_path == conv_path)
        .expect("conversation summary");
    assert_eq!(
        conv_sum.linked_node_ids,
        vec!["new-auto-project", "coding-standards"]
    );
}

#[test]
fn log_conversation_existing_project_title_or_id_resolves_without_duplicate() {
    let tmp = TempVault::new("existing_proj");
    let mut svc = VaultService::open(&tmp.path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    svc.create_node_human(
        "projects/alpha-platform.md",
        "Alpha Platform".to_string(),
        NodeType::Project,
    )
    .unwrap();
    let project_files_before: Vec<_> = fs::read_dir(tmp.path.join("projects"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();

    let proj_before = fs::read_to_string(tmp.path.join("projects/alpha-platform.md")).unwrap();

    // Pass by title (case-insensitive)
    let res = svc
        .log_conversation(
            "Alpha Sync",
            "Reviewed existing project.",
            &[],
            &[],
            &[],
            Some("alpha platform"),
            None,
            Actor::Mcp,
        )
        .unwrap();
    let conv_path = match res {
        UpsertResult::Saved { relative_path, .. } => relative_path,
        other => panic!("Expected Saved, got {other:?}"),
    };

    let project_files_after: Vec<_> = fs::read_dir(tmp.path.join("projects"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(project_files_before, project_files_after);
    assert_eq!(
        fs::read_to_string(tmp.path.join("projects/alpha-platform.md")).unwrap(),
        proj_before
    );

    let conv_disk = fs::read_to_string(tmp.path.join(&conv_path)).unwrap();
    assert!(conv_disk.contains("- [[alpha-platform]]"));
}

#[test]
fn log_conversation_project_slug_collision_with_non_project_uses_suffix() {
    let tmp = TempVault::new("collision_proj");
    let mut svc = VaultService::open(&tmp.path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    let brain_before = svc.read_node("brain", false, 0).unwrap().node;
    assert_eq!(brain_before.frontmatter.node_type, NodeType::Core);

    let res = svc
        .log_conversation(
            "Brain Refactor Chat",
            "Avoided overwriting core brain node.",
            &[],
            &[],
            &[],
            Some("brain"),
            Some(r"D:\workspaces\brain-project"),
            Actor::Mcp,
        )
        .unwrap();
    let conv_path = match res {
        UpsertResult::Saved { relative_path, .. } => relative_path,
        other => panic!("Expected Saved, got {other:?}"),
    };

    // Core brain.md must remain NodeType::Core and now link to [[brain-project]]
    let brain_after = svc.read_node("brain", false, 0).unwrap().node;
    assert_eq!(brain_after.frontmatter.node_type, NodeType::Core);
    assert!(brain_after
        .outgoing_links
        .iter()
        .any(|l| l.resolved_id.as_deref() == Some("brain-project")));

    // Suffixed project file created
    assert!(tmp.path.join("projects/brain-project.md").exists());
    let proj = svc.read_node("brain-project", false, 0).unwrap().node;
    assert_eq!(proj.frontmatter.node_type, NodeType::Project);

    // Conversation links to [[brain-project]]
    let conv_disk = fs::read_to_string(tmp.path.join(&conv_path)).unwrap();
    assert!(conv_disk.contains("- [[brain-project]]"));
}

#[test]
fn log_conversation_respects_readonly_and_inbox_only_permission_modes() {
    let tmp = TempVault::new("proj_perms");
    let mut svc = VaultService::open(&tmp.path).unwrap();

    let conv_files_before: Vec<_> = fs::read_dir(tmp.path.join("conversations"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();

    // 1. ReadOnly must deny before creating any project or conversation file
    svc.set_mcp_permission_mode(McpPermissionMode::ReadOnly)
        .unwrap();
    let err = svc
        .log_conversation(
            "Denied Chat",
            "Should fail before creating project",
            &[],
            &[],
            &[],
            Some("blocked-auto-project"),
            Some(r"D:\workspaces\blocked"),
            Actor::Mcp,
        )
        .unwrap_err();
    assert!(matches!(err, SynapseError::PermissionDenied(_)));
    assert!(!tmp.path.join("projects/blocked-auto-project.md").exists());
    let conv_files_after_ro: Vec<_> = fs::read_dir(tmp.path.join("conversations"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(conv_files_before, conv_files_after_ro);

    // 2. InboxOnly queues PendingApproval for project & conversation without queueing a second item on brain.md
    svc.set_mcp_permission_mode(McpPermissionMode::InboxOnly)
        .unwrap();
    let res = svc
        .log_conversation(
            "Inbox Queued Chat",
            "Queued project and chat",
            &[],
            &[],
            &[],
            Some("inbox-auto-project"),
            Some(r"D:\workspaces\inbox-auto"),
            Actor::Mcp,
        )
        .unwrap();
    assert!(matches!(res, UpsertResult::PendingApproval { .. }));
    assert!(!tmp.path.join("projects/inbox-auto-project.md").exists());
    let conv_files_after_inbox: Vec<_> = fs::read_dir(tmp.path.join("conversations"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(conv_files_before, conv_files_after_inbox);

    let pending = svc.list_inbox_items(Some(InboxStatus::Pending)).unwrap();
    assert!(pending
        .iter()
        .any(|i| i.target_path == "projects/inbox-auto-project.md"));
    assert!(pending
        .iter()
        .any(|i| i.target_path.starts_with("conversations/") && i.target_path.contains("inbox-queued-chat")));
    assert!(!pending.iter().any(|i| i.target_node_id == "brain"));
    assert_eq!(pending.len(), 2);
}

#[test]
fn log_conversation_multibyte_utf8_and_emoji_project_id_safety() {
    for (idx, (raw_proj, title, expected_slug)) in [
        ("αβγδε", "Greek Project Chat", "project"),
        ("Café!!", "Cafe Project Chat", "caf"),
        ("🚀", "Emoji Project Chat", "project"),
    ]
    .into_iter()
    .enumerate()
    {
        let tmp = TempVault::new(&format!("utf8_proj_{idx}"));
        let mut svc = VaultService::open(&tmp.path).unwrap();
        svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
            .unwrap();

        let res = svc
            .log_conversation(
                title,
                "Testing multi-byte UTF-8 project_id slicing.",
                &[],
                &[],
                &[],
                Some(raw_proj),
                Some(r"D:\workspaces\utf8-project"),
                Actor::Mcp,
            )
            .unwrap();

        let conv_path = match res {
            UpsertResult::Saved { relative_path, .. } => relative_path,
            other => panic!("Expected Saved for '{raw_proj}', got {other:?}"),
        };

        let expected_proj_rel = format!("projects/{expected_slug}.md");
        assert!(
            tmp.path.join(&expected_proj_rel).exists(),
            "Expected '{expected_proj_rel}' for project_id '{raw_proj}', projects dir: {:?}",
            fs::read_dir(tmp.path.join("projects"))
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
                .collect::<Vec<_>>()
        );
        assert!(!tmp.path.join("projects/.md").exists());

        let conv_disk = fs::read_to_string(tmp.path.join(&conv_path)).unwrap();
        assert!(
            conv_disk.contains(&format!("- [[{expected_slug}]]")),
            "Expected conversation to link [[{expected_slug}]], got:\n{conv_disk}"
        );
    }
}

#[test]
fn log_conversation_repeated_calls_after_non_project_collision_are_idempotent() {
    let tmp = TempVault::new("collision_idempotent");
    let mut svc = VaultService::open(&tmp.path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    svc.create_node_human("wiki/alpha.md", "Alpha".to_string(), NodeType::Wiki)
        .unwrap();
    let wiki_before = fs::read_to_string(tmp.path.join("wiki/alpha.md")).unwrap();

    let res1 = svc
        .log_conversation(
            "Alpha Collision One",
            "First session under alpha.",
            &[],
            &[],
            &[],
            Some("alpha"),
            Some(r"D:\workspaces\alpha-project"),
            Actor::Mcp,
        )
        .unwrap();
    let conv1_path = match res1 {
        UpsertResult::Saved { relative_path, .. } => relative_path,
        other => panic!("Expected Saved on first call, got {other:?}"),
    };

    assert!(tmp.path.join("projects/alpha-project.md").exists());
    assert_eq!(
        fs::read_to_string(tmp.path.join("wiki/alpha.md")).unwrap(),
        wiki_before
    );

    let res2 = svc
        .log_conversation(
            "Alpha Collision Two",
            "Second session under alpha.",
            &[],
            &[],
            &[],
            Some("alpha"),
            Some(r"D:\workspaces\alpha-project"),
            Actor::Mcp,
        )
        .unwrap();
    let conv2_path = match res2 {
        UpsertResult::Saved { relative_path, .. } => relative_path,
        other => panic!("Expected Saved on second call, got {other:?}"),
    };

    assert!(!tmp.path.join("projects/alpha-project-2.md").exists());
    assert_eq!(
        fs::read_to_string(tmp.path.join("wiki/alpha.md")).unwrap(),
        wiki_before
    );
    let wiki_node = svc.read_node("alpha", false, 0).unwrap().node;
    assert_eq!(wiki_node.frontmatter.node_type, NodeType::Wiki);

    let conv1_disk = fs::read_to_string(tmp.path.join(&conv1_path)).unwrap();
    let conv2_disk = fs::read_to_string(tmp.path.join(&conv2_path)).unwrap();
    assert!(conv1_disk.contains("- [[alpha-project]]"));
    assert!(conv2_disk.contains("- [[alpha-project]]"));
}

#[test]
fn legacy_settings_json_deserializes_appearance_notifications_and_graph_defaults() {
    let tmp = TempVault::new("legacy_settings");
    let synapse_dir = tmp.path.join(".synapse");
    fs::create_dir_all(&synapse_dir).unwrap();
    fs::write(
        synapse_dir.join("settings.json"),
        r#"{
  "vault_name": "Legacy Vault",
  "ollama_edit_enabled": true,
  "mcp_permission_mode": "inbox_only",
  "recent_vaults": []
}"#,
    )
    .unwrap();

    let svc = VaultService::open(&tmp.path).unwrap();
    let s = svc.settings();
    assert_eq!(s.vault_name, "Legacy Vault");
    assert!(s.ollama_edit_enabled);
    assert_eq!(s.mcp_permission_mode, McpPermissionMode::InboxOnly);
    assert_eq!(s.appearance.theme_preset, "obsidian-dark");
    assert_eq!(s.appearance.accent_color, "#f59e0b");
    assert_eq!(s.appearance.editor_font_size, 14);
    assert_eq!(s.appearance.ui_density, "comfortable");
    assert_eq!(
        s.appearance.graph_node_colors.get("project").map(String::as_str),
        Some("#3b82f6")
    );
    assert!(s.notifications.show_ai_modified_indicators);
    assert!(s.notifications.show_mcp_sync_badge);
    assert!(s.notifications.show_inbox_pulse_ring);
    assert!((s.graph.cluster_force - 0.38).abs() < 1e-6);
    assert!(s.graph.show_cluster_halos);
    assert_eq!(s.graph.local_depth, 2);
    assert!(!s.wallpaper_bridge_enabled);
    assert_eq!(s.ui_state, UiStateSettings::default());
}

#[test]
fn appearance_notifications_and_graph_settings_persist_across_reopen() {
    let tmp = TempVault::new("persist_settings");
    let mut svc = VaultService::open(&tmp.path).unwrap();

    let mut updated = svc.settings().clone();
    updated.appearance.theme_preset = "nord".to_string();
    updated.appearance.accent_color = "#3b82f6".to_string();
    updated.appearance.editor_font_size = 16;
    updated.appearance.ui_density = "compact".to_string();
    updated
        .appearance
        .graph_node_colors
        .insert("project".to_string(), "#ec4899".to_string());
    updated.notifications.show_ai_modified_indicators = false;
    updated.notifications.show_mcp_sync_badge = false;
    updated.notifications.show_inbox_pulse_ring = false;
    updated.graph.cluster_force = 0.72;
    updated.graph.show_cluster_halos = false;
    updated.graph.show_arrows = true;
    updated.graph.local_depth = 3;
    updated.graph.repel_force = 340.0;

    svc.update_settings(updated).unwrap();
    drop(svc);

    let reopened = VaultService::open(&tmp.path).unwrap();
    let s = reopened.settings();
    assert_eq!(s.appearance.theme_preset, "nord");
    assert_eq!(s.appearance.accent_color, "#3b82f6");
    assert_eq!(s.appearance.editor_font_size, 16);
    assert_eq!(s.appearance.ui_density, "compact");
    assert_eq!(
        s.appearance.graph_node_colors.get("project").map(String::as_str),
        Some("#ec4899")
    );
    assert!(!s.notifications.show_ai_modified_indicators);
    assert!(!s.notifications.show_mcp_sync_badge);
    assert!(!s.notifications.show_inbox_pulse_ring);
    assert!((s.graph.cluster_force - 0.72).abs() < 1e-6);
    assert!(!s.graph.show_cluster_halos);
    assert!(s.graph.show_arrows);
    assert_eq!(s.graph.local_depth, 3);
    assert!((s.graph.repel_force - 340.0).abs() < 1e-6);
}

#[test]
fn agent_creating_new_project_requires_project_path_and_exposes_it_in_boot_context() {
    let tmp = TempVault::new("req_project_path");
    let mut svc = VaultService::open(&tmp.path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    // 1. upsert_node for a brand-new project WITHOUT project_path must fail with Validation
    let missing_err = svc
        .upsert_node(
            "projects/missing-path-app.md",
            UpsertPatch {
                title: "Missing Path App".to_string(),
                node_type: Some(NodeType::Project),
                ..Default::default()
            },
            "# Missing Path App\n",
            "Create project without path",
            Actor::Mcp,
        )
        .unwrap_err();
    assert!(matches!(missing_err, SynapseError::Validation(_)));
    assert!(!tmp.path.join("projects/missing-path-app.md").exists());

    // 2. log_conversation auto-creating a new project WITHOUT project_path must fail with Validation
    let conv_err = svc
        .log_conversation(
            "New Project Kickoff",
            "Started a brand new project.",
            &[],
            &[],
            &[],
            Some("brand-new-app"),
            None,
            Actor::Mcp,
        )
        .unwrap_err();
    assert!(matches!(conv_err, SynapseError::Validation(_)));
    assert!(!tmp.path.join("projects/brand-new-app.md").exists());

    // 3. upsert_node WITH project_path succeeds and exposes project_path across read_node, list_nodes, and get_boot_context
    let saved = svc
        .upsert_node(
            "projects/real-disk-app.md",
            UpsertPatch {
                title: "Real Disk App".to_string(),
                node_type: Some(NodeType::Project),
                project_path: Some(r"D:\projects\real-disk-app".to_string()),
                ..Default::default()
            },
            "# Real Disk App\n",
            "Register project with local path",
            Actor::Mcp,
        )
        .unwrap();
    assert!(matches!(saved, UpsertResult::Saved { .. }));

    let node = svc.read_node("real-disk-app", false, 0).unwrap().node;
    assert_eq!(
        node.frontmatter.project_path.as_deref(),
        Some(r"D:\projects\real-disk-app")
    );

    let boot = svc.get_boot_context().unwrap();
    let active_proj = boot
        .active_projects
        .iter()
        .find(|p| p.id == "real-disk-app")
        .expect("real-disk-app in active_projects");
    assert_eq!(
        active_proj.project_path.as_deref(),
        Some(r"D:\projects\real-disk-app")
    );

    // 4. Updating an existing project without passing project_path preserves the existing path
    svc.upsert_node(
        "projects/real-disk-app.md",
        UpsertPatch {
            title: "Real Disk App".to_string(),
            ..Default::default()
        },
        "# Real Disk App\n\nUpdated milestone.\n",
        "Update existing project",
        Actor::Mcp,
    )
    .unwrap();
    let updated_node = svc.read_node("real-disk-app", false, 0).unwrap().node;
    assert_eq!(
        updated_node.frontmatter.project_path.as_deref(),
        Some(r"D:\projects\real-disk-app")
    );
}

#[test]
fn wallpaper_snapshot_includes_graph_settings_and_changed_ids() {
    let tmp = TempVault::new("wallpaper_snapshot");
    let svc = VaultService::open(&tmp.path).unwrap();

    let snapshot = svc
        .get_wallpaper_snapshot(
            "synapse-desktop",
            "human_save",
            vec!["brain".to_string()],
        )
        .unwrap();

    assert_eq!(snapshot.source, "synapse-desktop");
    assert_eq!(snapshot.reason, "human_save");
    assert_eq!(snapshot.changed_node_ids, vec!["brain".to_string()]);
    assert_eq!(snapshot.pending_inbox_count, 0);
    assert!(snapshot.graph.nodes.len() >= 12);
    assert!(!snapshot.graph.edges.is_empty());
    assert_eq!(snapshot.appearance.theme_preset, "obsidian-dark");
    assert!(snapshot.graph_settings.show_cluster_halos);
    assert!(snapshot.wallpaper_config.is_none());
}

#[test]
fn wallpaper_config_roundtrip_validation_and_snapshot() {
    let tmp = TempVault::new("wallpaper_config");
    let svc = VaultService::open(&tmp.path).unwrap();

    // Initially missing
    assert!(svc.read_wallpaper_config().is_none());

    // Non-object JSON values must be rejected
    let arr_err = svc.save_wallpaper_config(&json!([1, 2, 3])).unwrap_err();
    assert!(matches!(arr_err, SynapseError::Validation(_)));
    let str_err = svc.save_wallpaper_config(&json!("invalid")).unwrap_err();
    assert!(matches!(str_err, SynapseError::Validation(_)));
    assert!(!tmp.path.join(".synapse").join("wallpaper-config.json").exists());

    // Valid object persists atomically and appears in read_wallpaper_config + snapshot
    let cfg = json!({
        "preset": "cyber_neon",
        "glow_intensity": 1.8,
        "node_scale": 1.25
    });
    svc.save_wallpaper_config(&cfg).unwrap();
    assert!(tmp.path.join(".synapse").join("wallpaper-config.json").exists());
    assert_eq!(svc.read_wallpaper_config(), Some(cfg.clone()));

    let snapshot = svc
        .get_wallpaper_snapshot("synapse-desktop", "init", Vec::new())
        .unwrap();
    assert_eq!(snapshot.wallpaper_config, Some(cfg));

    // Corrupt or non-object disk file must safely yield None
    fs::write(
        tmp.path.join(".synapse").join("wallpaper-config.json"),
        "{not valid json",
    )
    .unwrap();
    assert!(svc.read_wallpaper_config().is_none());

    fs::write(
        tmp.path.join(".synapse").join("wallpaper-config.json"),
        "[1, 2, 3]",
    )
    .unwrap();
    assert!(svc.read_wallpaper_config().is_none());
}

#[test]
fn update_ui_state_persists_across_reopen_and_sanitizes_invalid_values() {
    let tmp = TempVault::new("ui_state");
    let mut svc = VaultService::open(&tmp.path).unwrap();

    let mut collapsed_sections = HashMap::new();
    collapsed_sections.insert("projects".to_string(), true);
    let mut collapsed_projects = HashMap::new();
    collapsed_projects.insert("synapse-knowledge-engine".to_string(), true);

    let persisted = svc
        .update_ui_state(UiStateSettings {
            editor_view_mode: "preview".to_string(),
            editor_props_expanded: false,
            right_tab: "graph".to_string(),
            collapsed_sections: collapsed_sections.clone(),
            collapsed_projects: collapsed_projects.clone(),
            last_active_node_path: Some("projects/synapse-knowledge-engine.md".to_string()),
        })
        .unwrap();

    assert_eq!(persisted.editor_view_mode, "preview");
    assert!(!persisted.editor_props_expanded);
    assert_eq!(persisted.right_tab, "graph");
    assert_eq!(
        persisted.last_active_node_path.as_deref(),
        Some("projects/synapse-knowledge-engine.md")
    );

    drop(svc);
    let mut reopened = VaultService::open(&tmp.path).unwrap();
    assert_eq!(reopened.settings().ui_state, persisted);

    // Invalid editor_view_mode and right_tab are sanitized to defaults
    let sanitized = reopened
        .update_ui_state(UiStateSettings {
            editor_view_mode: "bogus-mode".to_string(),
            editor_props_expanded: true,
            right_tab: "unknown-tab".to_string(),
            collapsed_sections: HashMap::new(),
            collapsed_projects: HashMap::new(),
            last_active_node_path: None,
        })
        .unwrap();
    assert_eq!(sanitized.editor_view_mode, "split");
    assert_eq!(sanitized.right_tab, "ai");
    assert_eq!(reopened.settings().ui_state, sanitized);
}

#[test]
fn list_nodes_populates_project_path_exists() {
    let tmp = TempVault::new("proj_path_exists");
    let existing_dir = TempVault::new("existing_project_dir");
    let nonexistent_dir = existing_dir.path.join("does_not_exist_12345");

    let mut svc = VaultService::open(&tmp.path).unwrap();
    svc.set_mcp_permission_mode(McpPermissionMode::AllowWrite)
        .unwrap();

    svc.upsert_node(
        "projects/existing-proj.md",
        UpsertPatch {
            title: "Existing Project".to_string(),
            node_type: Some(NodeType::Project),
            project_path: Some(existing_dir.path.to_string_lossy().to_string()),
            ..Default::default()
        },
        "# Existing Project\n",
        "Test existing project path",
        Actor::Mcp,
    )
    .unwrap();

    svc.upsert_node(
        "projects/missing-proj.md",
        UpsertPatch {
            title: "Missing Project".to_string(),
            node_type: Some(NodeType::Project),
            project_path: Some(nonexistent_dir.to_string_lossy().to_string()),
            ..Default::default()
        },
        "# Missing Project\n",
        "Test missing project path",
        Actor::Mcp,
    )
    .unwrap();

    let summaries = svc.list_nodes().unwrap();

    let existing_sum = summaries
        .iter()
        .find(|n| n.id == "existing-proj")
        .expect("existing-proj summary");
    assert_eq!(existing_sum.project_path_exists, Some(true));

    let missing_sum = summaries
        .iter()
        .find(|n| n.id == "missing-proj")
        .expect("missing-proj summary");
    assert_eq!(missing_sum.project_path_exists, Some(false));

    let brain_sum = summaries
        .iter()
        .find(|n| n.id == "brain")
        .expect("brain summary");
    assert_eq!(brain_sum.project_path, None);
    assert_eq!(brain_sum.project_path_exists, None);
}

#[test]
fn boot_context_compact_mode_truncates_large_brain_and_omits_backlinks() {
    let tmp = TempVault::new("boot_compact");
    let svc = VaultService::open(&tmp.path).unwrap();

    // Build a large brain.md (> 6000 chars) containing multi-byte UTF-8 Polish characters
    let mut big_brain = String::from("# Brain\n\n");
    for i in 0..120 {
        big_brain.push_str(&format!(
            "- Wpis {i}: ąęćłńóśźż — szczegółowa notatka kontekstowa o architekturze systemu.\n"
        ));
    }
    assert!(big_brain.chars().count() > 6000);

    svc.upsert_node(
        "brain.md",
        UpsertPatch {
            title: "Brain".to_string(),
            node_type: Some(NodeType::Core),
            ..Default::default()
        },
        &big_brain,
        "Grow brain.md for compact boot context test",
        Actor::Mcp,
    )
    .unwrap();

    // Add a node linking to [[brain]] so backlinks exist in the DB
    svc.upsert_node(
        "wiki/links-to-brain.md",
        UpsertPatch {
            title: "Links To Brain".to_string(),
            node_type: Some(NodeType::Wiki),
            ..Default::default()
        },
        "See [[brain]] for core context.\n",
        "Create backlink to brain",
        Actor::Mcp,
    )
    .unwrap();

    // Default compact boot context
    let boot = svc.get_boot_context().unwrap();
    assert!(boot.compact_mode);
    assert!(boot.brain_truncated);
    assert!(boot.brain_total_chars > 6000);

    let brain = boot.brain.as_ref().expect("brain node");
    assert!(brain.content.chars().count() < boot.brain_total_chars);
    assert!(brain.content.contains("truncated for compact boot context"));
    assert!(brain.raw_markdown.is_empty());
    assert!(brain.backlinks.is_empty());
    assert!(brain.outgoing_links.is_empty());
    assert!(brain.in_degree >= 1);

    for proj in &boot.active_projects {
        assert!(proj.linked_node_ids.is_empty());
    }

    // Opt-in full mode with backlinks
    let full_boot = svc
        .get_boot_context_with_options(BootContextOptions {
            full: true,
            include_backlinks: true,
            ..Default::default()
        })
        .unwrap();
    assert!(!full_boot.compact_mode);
    assert!(!full_boot.brain_truncated);
    let full_brain = full_boot.brain.as_ref().expect("full brain node");
    assert!(!full_brain.raw_markdown.is_empty());
    assert!(!full_brain.backlinks.is_empty());

    // Capped project & skill counts preserve totals
    let capped_boot = svc
        .get_boot_context_with_options(BootContextOptions {
            max_projects: 1,
            max_skills: 1,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(capped_boot.active_projects.len(), 1);
    assert!(capped_boot.total_active_projects >= 2);
    assert_eq!(capped_boot.skills_catalog.len(), 1);
    assert!(capped_boot.total_skills >= 3);
}
