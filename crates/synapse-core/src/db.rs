use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;

use crate::models::{
    Actor, BacklinkInfo, Frontmatter, GraphData, GraphEdge, GraphNode, InboxItem, InboxStatus,
    NodeStatus, NodeSummary, NodeType, Priority, Result, VaultNode, WikilinkRef,
};
use crate::parser::{
    file_stem_from_rel, is_modified_recently_by_agent, normalize_rel_path, parse_markdown,
    ExtractedWikilink, ParsedMarkdown,
};

pub fn open_db(db_path: &Path) -> Result<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(std::time::Duration::from_millis(5000))?;
    conn.execute_batch(
        "
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;
        ",
    )?;
    let mode: String = conn
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .unwrap_or_default();
    if !mode.eq_ignore_ascii_case("wal") {
        let _ = conn.execute_batch("PRAGMA journal_mode = WAL;");
    }
    let has_schema: bool = conn
        .query_row(
            "SELECT COUNT(*) = 5 FROM sqlite_master WHERE name IN ('nodes', 'nodes_fts', 'graph_edges', 'node_embeddings', 'inbox_items')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if !has_schema {
        init_schema(&conn)?;
    }
    Ok(conn)
}

pub fn init_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS nodes (
            id TEXT PRIMARY KEY,
            relative_path TEXT UNIQUE NOT NULL,
            node_type TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            tags_json TEXT NOT NULL,
            status TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            agent_writable INTEGER NOT NULL,
            priority TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            frontmatter_json TEXT NOT NULL,
            body TEXT NOT NULL,
            last_modified_by TEXT,
            last_agent_modified_at TEXT,
            indexed_at TEXT NOT NULL
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
            id UNINDEXED,
            title,
            description,
            tags,
            body,
            tokenize='porter unicode61'
        );

        CREATE TABLE IF NOT EXISTS graph_edges (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id TEXT NOT NULL,
            target_id TEXT,
            raw_target TEXT NOT NULL,
            alias TEXT,
            is_resolved INTEGER NOT NULL,
            context_snippet TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_graph_edges_source ON graph_edges(source_id);
        CREATE INDEX IF NOT EXISTS idx_graph_edges_target ON graph_edges(target_id);

        CREATE TABLE IF NOT EXISTS node_embeddings (
            node_id TEXT PRIMARY KEY,
            model TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            dimensions INTEGER NOT NULL,
            vector_blob BLOB NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS inbox_items (
            id TEXT PRIMARY KEY,
            target_path TEXT NOT NULL,
            target_node_id TEXT NOT NULL,
            proposed_frontmatter TEXT NOT NULL,
            proposed_content TEXT NOT NULL,
            base_content TEXT NOT NULL,
            unified_diff TEXT NOT NULL,
            reason TEXT NOT NULL,
            source_agent TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            resolved_at TEXT
        );
        ",
    )?;
    Ok(())
}

#[derive(Debug, Clone)]
struct NodeLookupEntry {
    id: String,
    relative_path: String,
    title: String,
}

struct ResolutionTables {
    by_id: HashMap<String, String>,
    by_rel_no_ext: HashMap<String, String>,
    by_stem: HashMap<String, String>,
    by_title: HashMap<String, String>,
}

impl ResolutionTables {
    fn build(entries: &[NodeLookupEntry]) -> Self {
        let mut by_id = HashMap::new();
        let mut by_rel_no_ext = HashMap::new();
        let mut by_stem = HashMap::new();
        let mut by_title = HashMap::new();

        for e in entries {
            by_id
                .entry(e.id.to_lowercase())
                .or_insert_with(|| e.id.clone());

            let rel_no_ext = e
                .relative_path
                .strip_suffix(".md")
                .or_else(|| e.relative_path.strip_suffix(".MD"))
                .unwrap_or(&e.relative_path)
                .to_lowercase();
            by_rel_no_ext
                .entry(rel_no_ext)
                .or_insert_with(|| e.id.clone());

            let stem = file_stem_from_rel(&e.relative_path).to_lowercase();
            by_stem.entry(stem).or_insert_with(|| e.id.clone());

            if !e.title.trim().is_empty() {
                by_title
                    .entry(e.title.trim().to_lowercase())
                    .or_insert_with(|| e.id.clone());
            }
        }

        Self {
            by_id,
            by_rel_no_ext,
            by_stem,
            by_title,
        }
    }

    fn resolve(&self, lookup_key: &str) -> Option<String> {
        let norm = normalize_rel_path(lookup_key).to_lowercase();
        let norm_no_ext = norm
            .strip_suffix(".md")
            .or_else(|| norm.strip_suffix(".MD"))
            .unwrap_or(&norm);

        self.by_id
            .get(norm_no_ext)
            .or_else(|| self.by_rel_no_ext.get(norm_no_ext))
            .or_else(|| self.by_stem.get(norm_no_ext))
            .or_else(|| self.by_title.get(&lookup_key.trim().to_lowercase()))
            .cloned()
    }
}

fn upsert_node_row_and_fts(
    tx: &Transaction<'_>,
    rel_path: &str,
    parsed: &ParsedMarkdown,
    indexed_at: &str,
) -> Result<()> {
    let fm = &parsed.frontmatter;
    let tags_json = serde_json::to_string(&fm.tags)?;
    let fm_json = serde_json::to_string(fm)?;
    let tags_fts = fm.tags.join(" ");
    let last_mod_by = fm.last_modified_by.map(|a| a.as_str().to_string());

    // Ensure no stale row with same relative_path or id remains in nodes/nodes_fts
    let existing_ids: Vec<String> = {
        let mut stmt = tx.prepare("SELECT id FROM nodes WHERE relative_path = ?1 OR id = ?2")?;
        let rows = stmt.query_map(params![rel_path, fm.id], |row| row.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };
    for old_id in &existing_ids {
        tx.execute("DELETE FROM nodes_fts WHERE id = ?1", params![old_id])?;
    }
    tx.execute(
        "DELETE FROM nodes WHERE relative_path = ?1 OR id = ?2",
        params![rel_path, fm.id],
    )?;

    tx.execute(
        "
        INSERT INTO nodes (
            id, relative_path, node_type, title, description, tags_json, status,
            updated_at, agent_writable, priority, content_hash, frontmatter_json,
            body, last_modified_by, last_agent_modified_at, indexed_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
        ",
        params![
            fm.id,
            rel_path,
            fm.node_type.as_str(),
            fm.title,
            fm.description,
            tags_json,
            fm.status.as_str(),
            fm.updated_at,
            if fm.agent_writable { 1 } else { 0 },
            fm.priority.as_str(),
            parsed.content_hash,
            fm_json,
            parsed.body,
            last_mod_by,
            fm.last_agent_modified_at,
            indexed_at,
        ],
    )?;

    tx.execute(
        "INSERT INTO nodes_fts (id, title, description, tags, body) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![fm.id, fm.title, fm.description, tags_fts, parsed.body],
    )?;

    Ok(())
}

fn load_lookup_entries(tx: &Transaction<'_>) -> Result<Vec<NodeLookupEntry>> {
    let mut stmt = tx.prepare("SELECT id, relative_path, title FROM nodes")?;
    let rows = stmt.query_map([], |row| {
        Ok(NodeLookupEntry {
            id: row.get(0)?,
            relative_path: row.get(1)?,
            title: row.get(2)?,
        })
    })?;
    let mut entries = Vec::new();
    for r in rows {
        entries.push(r?);
    }
    Ok(entries)
}

fn rebuild_all_edges_tx(
    tx: &Transaction<'_>,
    links_by_id: &HashMap<String, Vec<ExtractedWikilink>>,
) -> Result<()> {
    let entries = load_lookup_entries(tx)?;
    let tables = ResolutionTables::build(&entries);

    tx.execute("DELETE FROM graph_edges", [])?;
    let mut ins = tx.prepare(
        "
        INSERT INTO graph_edges (source_id, target_id, raw_target, alias, is_resolved, context_snippet)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ",
    )?;

    for (source_id, links) in links_by_id {
        for link in links {
            let resolved_id = tables.resolve(&link.lookup_key);
            let is_resolved = if resolved_id.is_some() { 1 } else { 0 };
            ins.execute(params![
                source_id,
                resolved_id,
                link.raw_target,
                link.alias,
                is_resolved,
                link.context_snippet,
            ])?;
        }
    }
    Ok(())
}

pub fn reindex_all_files(conn: &mut Connection, files: Vec<(String, ParsedMarkdown)>) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let now = Utc::now().to_rfc3339();

    tx.execute("DELETE FROM nodes_fts", [])?;
    tx.execute("DELETE FROM nodes", [])?;

    let mut used_ids: HashSet<String> = HashSet::new();
    let mut links_by_id: HashMap<String, Vec<ExtractedWikilink>> = HashMap::new();

    for (rel_path, mut parsed) in files {
        let norm_rel = normalize_rel_path(&rel_path);
        // Ensure unique ID in DB even if two hand-edited files happen to declare the same ID
        if !used_ids.insert(parsed.frontmatter.id.clone()) {
            let fallback_id = norm_rel
                .strip_suffix(".md")
                .unwrap_or(&norm_rel)
                .replace('/', "-");
            parsed.frontmatter.id = fallback_id.clone();
            used_ids.insert(fallback_id);
        }

        upsert_node_row_and_fts(&tx, &norm_rel, &parsed, &now)?;
        links_by_id.insert(parsed.frontmatter.id.clone(), parsed.links);
    }

    rebuild_all_edges_tx(&tx, &links_by_id)?;
    tx.commit()?;
    Ok(())
}

pub fn reindex_single_file(
    conn: &mut Connection,
    rel_path: &str,
    parsed: &ParsedMarkdown,
) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let now = Utc::now().to_rfc3339();
    let norm_rel = normalize_rel_path(rel_path);

    upsert_node_row_and_fts(&tx, &norm_rel, parsed, &now)?;

    // Re-extract or re-resolve all edges so newly added/renamed targets resolve incoming links
    let all_bodies: Vec<(String, String)> = {
        let mut stmt = tx.prepare("SELECT id, body FROM nodes")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let mut links_by_id = HashMap::new();
    for (id, body) in all_bodies {
        let links = crate::parser::extract_wikilinks(&body);
        links_by_id.insert(id, links);
    }
    rebuild_all_edges_tx(&tx, &links_by_id)?;

    tx.commit()?;
    Ok(())
}

pub fn remove_node_by_path(conn: &mut Connection, rel_path: &str) -> Result<()> {
    let norm_rel = normalize_rel_path(rel_path);
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

    let existing_id: Option<String> = tx
        .query_row(
            "SELECT id FROM nodes WHERE relative_path = ?1",
            params![norm_rel],
            |row| row.get(0),
        )
        .optional()?;

    if let Some(id) = existing_id {
        tx.execute("DELETE FROM nodes_fts WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM nodes WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM node_embeddings WHERE node_id = ?1", params![id])?;
    }

    let all_bodies: Vec<(String, String)> = {
        let mut stmt = tx.prepare("SELECT id, body FROM nodes")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.filter_map(|r| r.ok()).collect()
    };
    let mut links_by_id = HashMap::new();
    for (id, body) in all_bodies {
        links_by_id.insert(id, crate::parser::extract_wikilinks(&body));
    }
    rebuild_all_edges_tx(&tx, &links_by_id)?;

    tx.commit()?;
    Ok(())
}

pub fn get_pending_inbox_keys(conn: &Connection) -> Result<(HashSet<String>, HashSet<String>)> {
    let mut stmt = conn
        .prepare("SELECT target_node_id, target_path FROM inbox_items WHERE status = 'pending'")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    for r in rows {
        let (id, path) = r?;
        if !id.is_empty() {
            ids.insert(id);
        }
        if !path.is_empty() {
            paths.insert(normalize_rel_path(&path));
        }
    }
    Ok((ids, paths))
}

pub fn count_pending_inbox(conn: &Connection) -> Result<usize> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM inbox_items WHERE status = 'pending'",
        [],
        |row| row.get(0),
    )?;
    Ok(count.max(0) as usize)
}

pub fn count_nodes(conn: &Connection) -> Result<usize> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM nodes", [], |row| row.get(0))?;
    Ok(count.max(0) as usize)
}

pub fn list_node_summaries(conn: &Connection) -> Result<Vec<NodeSummary>> {
    let (pending_ids, pending_paths) = get_pending_inbox_keys(conn)?;

    let mut in_deg: HashMap<String, usize> = HashMap::new();
    let mut out_deg: HashMap<String, usize> = HashMap::new();
    let mut unresolved_cnt: HashMap<String, usize> = HashMap::new();
    let mut linked_map: HashMap<String, Vec<String>> = HashMap::new();

    {
        let mut stmt = conn
            .prepare("SELECT source_id, target_id, is_resolved FROM graph_edges ORDER BY id ASC")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?;
        for r in rows {
            let (src, tgt, is_res) = r?;
            if is_res == 1 {
                *out_deg.entry(src.clone()).or_insert(0) += 1;
                if let Some(t) = tgt {
                    *in_deg.entry(t.clone()).or_insert(0) += 1;
                    let links = linked_map.entry(src).or_default();
                    if !links.iter().any(|existing| existing == &t) {
                        links.push(t);
                    }
                }
            } else {
                *unresolved_cnt.entry(src).or_insert(0) += 1;
            }
        }
    }

    let mut stmt = conn.prepare(
        "
        SELECT id, relative_path, node_type, title, description, tags_json, status,
               updated_at, agent_writable, priority, last_modified_by, last_agent_modified_at,
               frontmatter_json
        FROM nodes
        ORDER BY
            CASE node_type WHEN 'core' THEN 0 ELSE 1 END,
            CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
            title COLLATE NOCASE ASC
        ",
    )?;

    let rows = stmt.query_map([], |row| {
        let id: String = row.get(0)?;
        let relative_path: String = row.get(1)?;
        let node_type_str: String = row.get(2)?;
        let title: String = row.get(3)?;
        let description: String = row.get(4)?;
        let tags_json: String = row.get(5)?;
        let status_str: String = row.get(6)?;
        let updated_at: String = row.get(7)?;
        let agent_writable: i64 = row.get(8)?;
        let priority_str: String = row.get(9)?;
        let last_mod_str: Option<String> = row.get(10)?;
        let last_agent_modified_at: Option<String> = row.get(11)?;
        let fm_json: String = row.get(12)?;
        let project_path = serde_json::from_str::<Frontmatter>(&fm_json)
            .ok()
            .and_then(|fm| fm.project_path)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let project_path_exists = project_path
            .as_deref()
            .map(|p| Path::new(p).exists());

        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        let node_type = NodeType::from_str_lossy(&node_type_str);
        let status = NodeStatus::from_str_lossy(&status_str);
        let priority = Priority::from_str_lossy(&priority_str);
        let last_modified_by = last_mod_str.as_deref().map(Actor::from_str_lossy);

        let ind = *in_deg.get(&id).unwrap_or(&0);
        let outd = *out_deg.get(&id).unwrap_or(&0);
        let is_orphan = (ind + outd == 0) && node_type != NodeType::Core;
        let unresolved_links_count = *unresolved_cnt.get(&id).unwrap_or(&0);
        let has_pending_inbox =
            pending_ids.contains(&id) || pending_paths.contains(&normalize_rel_path(&relative_path));
        let modified_recently_by_agent =
            is_modified_recently_by_agent(last_agent_modified_at.as_deref());
        let linked_node_ids = linked_map.remove(&id).unwrap_or_default();

        Ok(NodeSummary {
            id,
            relative_path,
            node_type,
            title,
            description,
            tags,
            status,
            priority,
            updated_at,
            agent_writable: agent_writable != 0,
            in_degree: ind,
            out_degree: outd,
            is_orphan,
            unresolved_links_count,
            has_pending_inbox,
            last_modified_by,
            last_agent_modified_at,
            modified_recently_by_agent,
            linked_node_ids,
            project_path,
            project_path_exists,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn resolve_id_or_path(conn: &Connection, id_or_path: &str) -> Result<Option<(String, String)>> {
    let trimmed = id_or_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let norm = normalize_rel_path(trimmed);
    let norm_no_ext = norm
        .strip_suffix(".md")
        .or_else(|| norm.strip_suffix(".MD"))
        .unwrap_or(&norm)
        .to_string();

    let mut stmt = conn.prepare("SELECT id, relative_path, title FROM nodes")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;

    let entries: Vec<(String, String, String)> = rows.filter_map(|r| r.ok()).collect();
    let lower_raw = trimmed.to_lowercase();
    let lower_norm = norm.to_lowercase();
    let lower_no_ext = norm_no_ext.to_lowercase();

    // 1. Exact id
    for (id, rel, _) in &entries {
        if id.to_lowercase() == lower_no_ext || id.to_lowercase() == lower_raw {
            return Ok(Some((id.clone(), rel.clone())));
        }
    }
    // 2. Relative path (with or without .md)
    for (id, rel, _) in &entries {
        let rel_l = rel.to_lowercase();
        let rel_no_ext = rel_l.strip_suffix(".md").unwrap_or(&rel_l);
        if rel_l == lower_norm || rel_no_ext == lower_no_ext {
            return Ok(Some((id.clone(), rel.clone())));
        }
    }
    // 3. Stem
    for (id, rel, _) in &entries {
        let stem = file_stem_from_rel(rel).to_lowercase();
        if stem == lower_no_ext {
            return Ok(Some((id.clone(), rel.clone())));
        }
    }
    // 4. Title
    for (id, rel, title) in &entries {
        if title.trim().to_lowercase() == lower_raw {
            return Ok(Some((id.clone(), rel.clone())));
        }
    }

    Ok(None)
}

pub fn load_vault_node(
    conn: &Connection,
    vault_root: &Path,
    id_or_path: &str,
    include_backlinks: bool,
) -> Result<Option<VaultNode>> {
    let Some((node_id, rel_path)) = resolve_id_or_path(conn, id_or_path)? else {
        return Ok(None);
    };

    let row = conn
        .query_row(
            "
            SELECT frontmatter_json, body, content_hash, last_agent_modified_at
            FROM nodes WHERE id = ?1
            ",
            params![node_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()?;

    let Some((fm_json, body, content_hash, last_agent_modified_at)) = row else {
        return Ok(None);
    };

    let frontmatter: Frontmatter = serde_json::from_str(&fm_json)?;
    let full_path = vault_root.join(&rel_path);
    let raw_markdown = std::fs::read_to_string(&full_path)
        .unwrap_or_else(|_| crate::parser::serialize_markdown(&frontmatter, &body));

    // Outgoing links
    let outgoing_links: Vec<WikilinkRef> = {
        let mut stmt = conn.prepare(
            "SELECT raw_target, target_id, alias, is_resolved FROM graph_edges WHERE source_id = ?1",
        )?;
        let rows = stmt.query_map(params![node_id], |r| {
            Ok(WikilinkRef {
                raw_target: r.get(0)?,
                resolved_id: r.get(1)?,
                alias: r.get(2)?,
                is_resolved: r.get::<_, i64>(3)? != 0,
            })
        })?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let out_degree = outgoing_links.iter().filter(|l| l.is_resolved).count();

    let in_degree: usize = conn
        .query_row(
            "SELECT COUNT(*) FROM graph_edges WHERE target_id = ?1 AND is_resolved = 1",
            params![node_id],
            |r| r.get::<_, i64>(0),
        )?
        .max(0) as usize;

    let backlinks = if include_backlinks {
        let mut stmt = conn.prepare(
            "
            SELECT ge.source_id, n.title, n.relative_path, n.node_type, ge.alias, ge.context_snippet
            FROM graph_edges ge
            JOIN nodes n ON n.id = ge.source_id
            WHERE ge.target_id = ?1 AND ge.is_resolved = 1
            ORDER BY n.updated_at DESC, n.title COLLATE NOCASE ASC
            ",
        )?;
        let rows = stmt.query_map(params![node_id], |r| {
            Ok(BacklinkInfo {
                source_id: r.get(0)?,
                source_title: r.get(1)?,
                source_path: r.get(2)?,
                source_type: NodeType::from_str_lossy(&r.get::<_, String>(3)?),
                alias: r.get(4)?,
                snippet: r.get(5)?,
            })
        })?;
        rows.filter_map(|r| r.ok()).collect()
    } else {
        Vec::new()
    };

    let (pending_ids, pending_paths) = get_pending_inbox_keys(conn)?;
    let has_pending_inbox =
        pending_ids.contains(&node_id) || pending_paths.contains(&normalize_rel_path(&rel_path));
    let is_orphan = (in_degree + out_degree == 0) && frontmatter.node_type != NodeType::Core;
    let modified_recently_by_agent =
        is_modified_recently_by_agent(last_agent_modified_at.as_deref());

    Ok(Some(VaultNode {
        frontmatter,
        relative_path: rel_path,
        content: body,
        raw_markdown,
        content_hash,
        outgoing_links,
        backlinks,
        in_degree,
        out_degree,
        is_orphan,
        has_pending_inbox,
        modified_recently_by_agent,
    }))
}

pub fn get_neighborhood_summaries(
    conn: &Connection,
    center_id: &str,
    depth: usize,
) -> Result<Vec<NodeSummary>> {
    if depth == 0 {
        return Ok(Vec::new());
    }
    let clamped_depth = depth.min(4);
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT source_id, target_id FROM graph_edges WHERE is_resolved = 1 AND target_id IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for r in rows {
            let (s, t) = r?;
            adj.entry(s.clone()).or_default().push(t.clone());
            adj.entry(t).or_default().push(s);
        }
    }

    let mut visited: HashSet<String> = HashSet::new();
    let mut queue: VecDeque<(String, usize)> = VecDeque::new();
    visited.insert(center_id.to_string());
    queue.push_back((center_id.to_string(), 0));

    while let Some((curr, d)) = queue.pop_front() {
        if d >= clamped_depth {
            continue;
        }
        if let Some(neighbors) = adj.get(&curr) {
            for next in neighbors {
                if visited.insert(next.clone()) {
                    queue.push_back((next.clone(), d + 1));
                }
            }
        }
    }

    visited.remove(center_id);
    if visited.is_empty() {
        return Ok(Vec::new());
    }

    let all = list_node_summaries(conn)?;
    Ok(all
        .into_iter()
        .filter(|n| visited.contains(&n.id))
        .collect())
}

pub fn get_graph_data(
    conn: &Connection,
    center_id: Option<&str>,
    depth: usize,
    include_tags: bool,
    include_unresolved: bool,
) -> Result<GraphData> {
    let summaries = list_node_summaries(conn)?;
    let summary_map: HashMap<String, NodeSummary> =
        summaries.iter().map(|s| (s.id.clone(), s.clone())).collect();

    struct RawEdge {
        source_id: String,
        target_id: Option<String>,
        raw_target: String,
        alias: Option<String>,
        is_resolved: bool,
    }

    let raw_edges: Vec<RawEdge> = {
        let mut stmt = conn.prepare(
            "SELECT source_id, target_id, raw_target, alias, is_resolved FROM graph_edges",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(RawEdge {
                source_id: r.get(0)?,
                target_id: r.get(1)?,
                raw_target: r.get(2)?,
                alias: r.get(3)?,
                is_resolved: r.get::<_, i64>(4)? != 0,
            })
        })?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let included_real_ids: HashSet<String> = if let Some(cid) = center_id {
        let mut adj: HashMap<String, Vec<String>> = HashMap::new();
        for e in &raw_edges {
            if e.is_resolved {
                if let Some(ref tid) = e.target_id {
                    adj.entry(e.source_id.clone())
                        .or_default()
                        .push(tid.clone());
                    adj.entry(tid.clone())
                        .or_default()
                        .push(e.source_id.clone());
                }
            }
        }
        let mut visited = HashSet::new();
        let max_d = depth.clamp(1, 5);
        if summary_map.contains_key(cid) {
            let mut queue = VecDeque::new();
            visited.insert(cid.to_string());
            queue.push_back((cid.to_string(), 0));
            while let Some((curr, d)) = queue.pop_front() {
                if d >= max_d {
                    continue;
                }
                if let Some(nbrs) = adj.get(&curr) {
                    for next in nbrs {
                        if visited.insert(next.clone()) {
                            queue.push_back((next.clone(), d + 1));
                        }
                    }
                }
            }
        }
        visited
    } else {
        summary_map.keys().cloned().collect()
    };

    let mut nodes: Vec<GraphNode> = Vec::new();
    for s in &summaries {
        if !included_real_ids.contains(&s.id) {
            continue;
        }
        nodes.push(GraphNode {
            id: s.id.clone(),
            label: s.title.clone(),
            node_type: s.node_type,
            relative_path: Some(s.relative_path.clone()),
            tags: s.tags.clone(),
            status: Some(s.status),
            priority: Some(s.priority),
            agent_writable: s.agent_writable,
            in_degree: s.in_degree,
            out_degree: s.out_degree,
            is_orphan: s.is_orphan,
            is_unresolved: false,
            is_tag_node: false,
            has_pending_inbox: s.has_pending_inbox,
            modified_recently_by_agent: s.modified_recently_by_agent,
        });
    }

    let mut edges: Vec<GraphEdge> = Vec::new();
    let mut unresolved_nodes_added: HashMap<String, GraphNode> = HashMap::new();

    for e in &raw_edges {
        if !included_real_ids.contains(&e.source_id) {
            continue;
        }
        if e.is_resolved {
            if let Some(ref tid) = e.target_id {
                if included_real_ids.contains(tid) {
                    edges.push(GraphEdge {
                        source: e.source_id.clone(),
                        target: tid.clone(),
                        alias: e.alias.clone(),
                        is_resolved: true,
                        is_tag_edge: false,
                    });
                }
            }
        } else if include_unresolved {
            let clean_key = e
                .raw_target
                .split('#')
                .next()
                .unwrap_or(&e.raw_target)
                .trim();
            let virtual_id = format!("unresolved:{}", clean_key.to_lowercase());
            let entry = unresolved_nodes_added
                .entry(virtual_id.clone())
                .or_insert_with(|| GraphNode {
                    id: virtual_id.clone(),
                    label: clean_key.to_string(),
                    node_type: NodeType::Wiki,
                    relative_path: None,
                    tags: Vec::new(),
                    status: None,
                    priority: None,
                    agent_writable: true,
                    in_degree: 0,
                    out_degree: 0,
                    is_orphan: false,
                    is_unresolved: true,
                    is_tag_node: false,
                    has_pending_inbox: false,
                    modified_recently_by_agent: false,
                });
            entry.in_degree += 1;

            edges.push(GraphEdge {
                source: e.source_id.clone(),
                target: virtual_id,
                alias: e.alias.clone(),
                is_resolved: false,
                is_tag_edge: false,
            });
        }
    }

    for (_, unode) in unresolved_nodes_added {
        nodes.push(unode);
    }

    if include_tags {
        let mut tag_nodes: HashMap<String, GraphNode> = HashMap::new();
        for s in &summaries {
            if !included_real_ids.contains(&s.id) {
                continue;
            }
            for tag in &s.tags {
                let norm_tag = tag.trim().to_lowercase();
                if norm_tag.is_empty() {
                    continue;
                }
                let tag_id = format!("tag:{norm_tag}");
                let entry = tag_nodes.entry(tag_id.clone()).or_insert_with(|| GraphNode {
                    id: tag_id.clone(),
                    label: format!("#{norm_tag}"),
                    node_type: NodeType::Wiki,
                    relative_path: None,
                    tags: vec![norm_tag.clone()],
                    status: None,
                    priority: None,
                    agent_writable: false,
                    in_degree: 0,
                    out_degree: 0,
                    is_orphan: false,
                    is_unresolved: false,
                    is_tag_node: true,
                    has_pending_inbox: false,
                    modified_recently_by_agent: false,
                });
                entry.in_degree += 1;

                edges.push(GraphEdge {
                    source: s.id.clone(),
                    target: tag_id,
                    alias: None,
                    is_resolved: true,
                    is_tag_edge: true,
                });
            }
        }
        for (_, tnode) in tag_nodes {
            nodes.push(tnode);
        }
    }

    Ok(GraphData { nodes, edges })
}

pub fn insert_inbox_item(conn: &Connection, item: &InboxItem) -> Result<()> {
    let fm_json = serde_json::to_string(&item.proposed_frontmatter)?;
    conn.execute(
        "
        INSERT INTO inbox_items (
            id, target_path, target_node_id, proposed_frontmatter, proposed_content,
            base_content, unified_diff, reason, source_agent, status, created_at, resolved_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
        ",
        params![
            item.id,
            normalize_rel_path(&item.target_path),
            item.target_node_id,
            fm_json,
            item.proposed_content,
            item.base_content,
            item.unified_diff,
            item.reason,
            item.source_agent.as_str(),
            item.status.as_str(),
            item.created_at,
            item.resolved_at,
        ],
    )?;
    Ok(())
}

pub fn list_inbox_items(conn: &Connection, status: Option<InboxStatus>) -> Result<Vec<InboxItem>> {
    let sql = if status.is_some() {
        "
        SELECT id, target_path, target_node_id, proposed_frontmatter, proposed_content,
               base_content, unified_diff, reason, source_agent, status, created_at, resolved_at
        FROM inbox_items
        WHERE status = ?1
        ORDER BY created_at DESC
        "
    } else {
        "
        SELECT id, target_path, target_node_id, proposed_frontmatter, proposed_content,
               base_content, unified_diff, reason, source_agent, status, created_at, resolved_at
        FROM inbox_items
        ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
        "
    };

    let mut stmt = conn.prepare(sql)?;
    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<InboxItem> {
        let fm_json: String = row.get(3)?;
        let proposed_frontmatter: Frontmatter =
            serde_json::from_str(&fm_json).unwrap_or_default();
        Ok(InboxItem {
            id: row.get(0)?,
            target_path: row.get(1)?,
            target_node_id: row.get(2)?,
            proposed_frontmatter,
            proposed_content: row.get(4)?,
            base_content: row.get(5)?,
            unified_diff: row.get(6)?,
            reason: row.get(7)?,
            source_agent: Actor::from_str_lossy(&row.get::<_, String>(8)?),
            status: InboxStatus::from_str_lossy(&row.get::<_, String>(9)?),
            created_at: row.get(10)?,
            resolved_at: row.get(11)?,
        })
    };

    let mut out = Vec::new();
    if let Some(st) = status {
        let rows = stmt.query_map(params![st.as_str()], map_row)?;
        for r in rows {
            out.push(r?);
        }
    } else {
        let rows = stmt.query_map([], map_row)?;
        for r in rows {
            out.push(r?);
        }
    }
    Ok(out)
}

pub fn get_inbox_item(conn: &Connection, inbox_id: &str) -> Result<Option<InboxItem>> {
    conn.query_row(
        "
        SELECT id, target_path, target_node_id, proposed_frontmatter, proposed_content,
               base_content, unified_diff, reason, source_agent, status, created_at, resolved_at
        FROM inbox_items WHERE id = ?1
        ",
        params![inbox_id],
        |row| {
            let fm_json: String = row.get(3)?;
            let proposed_frontmatter: Frontmatter =
                serde_json::from_str(&fm_json).unwrap_or_default();
            Ok(InboxItem {
                id: row.get(0)?,
                target_path: row.get(1)?,
                target_node_id: row.get(2)?,
                proposed_frontmatter,
                proposed_content: row.get(4)?,
                base_content: row.get(5)?,
                unified_diff: row.get(6)?,
                reason: row.get(7)?,
                source_agent: Actor::from_str_lossy(&row.get::<_, String>(8)?),
                status: InboxStatus::from_str_lossy(&row.get::<_, String>(9)?),
                created_at: row.get(10)?,
                resolved_at: row.get(11)?,
            })
        },
    )
    .optional()
    .map_err(Into::into)
}

pub fn update_inbox_status(
    conn: &Connection,
    inbox_id: &str,
    status: InboxStatus,
    resolved_at: &str,
) -> Result<()> {
    conn.execute(
        "UPDATE inbox_items SET status = ?1, resolved_at = ?2 WHERE id = ?3",
        params![status.as_str(), resolved_at, inbox_id],
    )?;
    Ok(())
}

pub fn save_embedding(
    conn: &Connection,
    node_id: &str,
    model: &str,
    content_hash: &str,
    vector: &[f32],
) -> Result<()> {
    let mut blob = Vec::with_capacity(vector.len() * 4);
    for &v in vector {
        blob.extend_from_slice(&v.to_le_bytes());
    }
    conn.execute(
        "
        INSERT INTO node_embeddings (node_id, model, content_hash, dimensions, vector_blob, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT(node_id) DO UPDATE SET
            model = excluded.model,
            content_hash = excluded.content_hash,
            dimensions = excluded.dimensions,
            vector_blob = excluded.vector_blob,
            updated_at = excluded.updated_at
        ",
        params![
            node_id,
            model,
            content_hash,
            vector.len() as i64,
            blob,
            Utc::now().to_rfc3339(),
        ],
    )?;
    Ok(())
}

pub fn load_embeddings(conn: &Connection, model: &str) -> Result<HashMap<String, Vec<f32>>> {
    let mut stmt =
        conn.prepare("SELECT node_id, vector_blob FROM node_embeddings WHERE model = ?1")?;
    let rows = stmt.query_map(params![model], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
    })?;
    let mut map = HashMap::new();
    for r in rows {
        let (id, blob) = r?;
        if blob.len() % 4 == 0 {
            let mut vec = Vec::with_capacity(blob.len() / 4);
            for chunk in blob.chunks_exact(4) {
                vec.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            }
            map.insert(id, vec);
        }
    }
    Ok(map)
}

pub fn load_all_nodes_for_embedding(conn: &Connection) -> Result<Vec<(String, String, String)>> {
    let mut stmt =
        conn.prepare("SELECT id, content_hash, title || '\n' || description || '\n' || body FROM nodes")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn has_fresh_embedding(
    conn: &Connection,
    node_id: &str,
    model: &str,
    content_hash: &str,
) -> Result<bool> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT content_hash FROM node_embeddings WHERE node_id = ?1 AND model = ?2",
            params![node_id, model],
            |row| row.get(0),
        )
        .optional()?;
    Ok(existing.as_deref() == Some(content_hash))
}

pub fn check_fts_and_parse_helper(rel_path: &str, raw: &str) -> ParsedMarkdown {
    parse_markdown(rel_path, raw)
}
