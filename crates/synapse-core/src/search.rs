use rusqlite::{params, Connection};
use std::collections::HashMap;

use crate::db::load_embeddings;
use crate::models::{NodeStatus, NodeType, Priority, Result, SearchResult};

pub fn sanitize_fts_tokens(query: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in query.chars() {
        if ch.is_alphanumeric() || ch == '_' {
            current.push(ch.to_ascii_lowercase());
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    // Deduplicate while preserving order
    let mut seen = std::collections::HashSet::new();
    tokens.retain(|t| seen.insert(t.clone()));
    tokens
}

pub fn build_fts_match_expr(tokens: &[String]) -> String {
    tokens
        .iter()
        .map(|t| format!("{t}*"))
        .collect::<Vec<_>>()
        .join(" OR ")
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = x as f64;
        let yf = y as f64;
        dot += xf * yf;
        na += xf * xf;
        nb += yf * yf;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom <= 1e-12 {
        0.0
    } else {
        dot / denom
    }
}

fn make_snippet(body: &str, tokens: &[String]) -> String {
    let lines: Vec<&str> = body
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    if !tokens.is_empty() {
        for line in &lines {
            let lower = line.to_lowercase();
            if tokens.iter().any(|t| lower.contains(t)) {
                return line.chars().take(200).collect();
            }
        }
    }
    lines[0].chars().take(200).collect()
}

fn passes_filters(
    node_type: NodeType,
    status: NodeStatus,
    tags: &[String],
    filter_type: Option<NodeType>,
    filter_tags: Option<&[String]>,
    filter_status: Option<NodeStatus>,
) -> bool {
    if let Some(ft) = filter_type {
        if node_type != ft {
            return false;
        }
    }
    if let Some(fs) = filter_status {
        if status != fs {
            return false;
        }
    }
    if let Some(req_tags) = filter_tags {
        let node_tags_lower: Vec<String> = tags.iter().map(|t| t.trim().to_lowercase()).collect();
        for req in req_tags {
            let req_l = req.trim().to_lowercase();
            if !req_l.is_empty() && !node_tags_lower.iter().any(|nt| nt == &req_l) {
                return false;
            }
        }
    }
    true
}

pub fn search_vault_db(
    conn: &Connection,
    query: &str,
    node_type: Option<NodeType>,
    tags: Option<&[String]>,
    status: Option<NodeStatus>,
    limit: usize,
    embedding_model: Option<&str>,
    query_embedding: Option<&[f32]>,
) -> Result<Vec<SearchResult>> {
    let limit = limit.clamp(1, 100);
    let tokens = sanitize_fts_tokens(query);

    // Empty query guard: never execute `nodes_fts MATCH ''`
    if tokens.is_empty() {
        let has_filters = node_type.is_some()
            || status.is_some()
            || tags.is_some_and(|t| t.iter().any(|s| !s.trim().is_empty()));
        if !query.trim().is_empty() || !has_filters {
            return Ok(Vec::new());
        }
        return browse_filtered_nodes(conn, node_type, tags, status, limit);
    }

    // Load degree map for centrality boost
    let mut degrees: HashMap<String, usize> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT source_id, target_id FROM graph_edges WHERE is_resolved = 1 AND target_id IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for r in rows {
            let (s, t) = r?;
            *degrees.entry(s).or_insert(0) += 1;
            *degrees.entry(t).or_insert(0) += 1;
        }
    }

    let match_expr = build_fts_match_expr(&tokens);
    let mut fts_candidates: Vec<(SearchResult, f64)> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "
            SELECT n.id, n.relative_path, n.node_type, n.title, n.description,
                   n.tags_json, n.status, n.priority, n.body,
                   -bm25(nodes_fts, 0.0, 5.0, 3.0, 3.0, 1.0) AS bm25_score
            FROM nodes_fts
            JOIN nodes n ON n.id = nodes_fts.id
            WHERE nodes_fts MATCH ?1
            ORDER BY bm25_score DESC
            LIMIT 200
            ",
        )?;

        let rows = stmt.query_map(params![match_expr], |row| {
            let id: String = row.get(0)?;
            let relative_path: String = row.get(1)?;
            let nt = NodeType::from_str_lossy(&row.get::<_, String>(2)?);
            let title: String = row.get(3)?;
            let description: String = row.get(4)?;
            let tags_vec: Vec<String> =
                serde_json::from_str(&row.get::<_, String>(5)?).unwrap_or_default();
            let st = NodeStatus::from_str_lossy(&row.get::<_, String>(6)?);
            let prio = Priority::from_str_lossy(&row.get::<_, String>(7)?);
            let body: String = row.get(8)?;
            let bm25_raw: f64 = row.get(9)?;
            Ok((id, relative_path, nt, title, description, tags_vec, st, prio, body, bm25_raw))
        })?;

        for r in rows {
            let (id, relative_path, nt, title, description, tags_vec, st, prio, body, bm25_raw) = r?;
            if !passes_filters(nt, st, &tags_vec, node_type, tags, status) {
                continue;
            }
            let deg = *degrees.get(&id).unwrap_or(&0);
            let deg_boost = (deg.min(10) as f64) * 0.03;
            // Exact title / ID match boost so exact queries win cleanly
            let q_lower = query.trim().to_lowercase();
            let exact_boost = if id.to_lowercase() == q_lower
                || title.to_lowercase() == q_lower
            {
                2.0
            } else if title.to_lowercase().contains(&q_lower) {
                0.5
            } else {
                0.0
            };

            let fts_score = bm25_raw.max(0.0) + prio.search_boost() + deg_boost + exact_boost;
            let snippet = make_snippet(&body, &tokens);
            let sr = SearchResult {
                id,
                relative_path,
                node_type: nt,
                title,
                description,
                tags: tags_vec,
                status: st,
                priority: prio,
                score: fts_score,
                snippet,
            };
            fts_candidates.push((sr, fts_score));
        }
    }

    // Sort FTS candidates descending
    fts_candidates.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    // Optional Vector RRF fusion
    if let (Some(model), Some(q_emb)) = (embedding_model, query_embedding) {
        let embeddings = load_embeddings(conn, model)?;
        if !embeddings.is_empty() {
            // Load metadata for all nodes to allow pure vector hits too
            let mut node_meta: HashMap<String, SearchResult> = HashMap::new();
            let mut stmt = conn.prepare(
                "SELECT id, relative_path, node_type, title, description, tags_json, status, priority, body FROM nodes",
            )?;
            let rows = stmt.query_map([], |row| {
                let id: String = row.get(0)?;
                let relative_path: String = row.get(1)?;
                let nt = NodeType::from_str_lossy(&row.get::<_, String>(2)?);
                let title: String = row.get(3)?;
                let description: String = row.get(4)?;
                let tags_vec: Vec<String> =
                    serde_json::from_str(&row.get::<_, String>(5)?).unwrap_or_default();
                let st = NodeStatus::from_str_lossy(&row.get::<_, String>(6)?);
                let prio = Priority::from_str_lossy(&row.get::<_, String>(7)?);
                let body: String = row.get(8)?;
                Ok((
                    id.clone(),
                    SearchResult {
                        id,
                        relative_path,
                        node_type: nt,
                        title,
                        description,
                        tags: tags_vec,
                        status: st,
                        priority: prio,
                        score: 0.0,
                        snippet: make_snippet(&body, &tokens),
                    },
                ))
            })?;
            for r in rows {
                let (id, sr) = r?;
                if passes_filters(sr.node_type, sr.status, &sr.tags, node_type, tags, status) {
                    node_meta.insert(id, sr);
                }
            }

            let mut vec_ranked: Vec<(String, f64)> = embeddings
                .iter()
                .filter(|(id, _)| node_meta.contains_key(*id))
                .map(|(id, vec)| (id.clone(), cosine_similarity(q_emb, vec)))
                .filter(|(_, sim)| *sim > 0.15)
                .collect();
            vec_ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

            let mut rrf_scores: HashMap<String, f64> = HashMap::new();
            let mut result_map: HashMap<String, SearchResult> = HashMap::new();

            for (idx, (sr, _)) in fts_candidates.into_iter().enumerate() {
                let rank = (idx + 1) as f64;
                *rrf_scores.entry(sr.id.clone()).or_insert(0.0) += 1.0 / (60.0 + rank);
                result_map.insert(sr.id.clone(), sr);
            }

            for (idx, (id, _sim)) in vec_ranked.into_iter().enumerate() {
                let rank = (idx + 1) as f64;
                *rrf_scores.entry(id.clone()).or_insert(0.0) += 1.0 / (60.0 + rank);
                if !result_map.contains_key(&id) {
                    if let Some(sr) = node_meta.remove(&id) {
                        result_map.insert(id, sr);
                    }
                }
            }

            let mut fused: Vec<SearchResult> = result_map
                .into_iter()
                .map(|(id, mut sr)| {
                    let deg = *degrees.get(&id).unwrap_or(&0);
                    let boost = sr.priority.search_boost() * 0.01 + (deg.min(10) as f64) * 0.001;
                    sr.score = rrf_scores.get(&id).copied().unwrap_or(0.0) + boost;
                    sr
                })
                .collect();

            fused.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
            fused.truncate(limit);
            return Ok(fused);
        }
    }

    let mut out: Vec<SearchResult> = fts_candidates.into_iter().map(|(sr, _)| sr).collect();
    out.truncate(limit);
    Ok(out)
}

fn browse_filtered_nodes(
    conn: &Connection,
    node_type: Option<NodeType>,
    tags: Option<&[String]>,
    status: Option<NodeStatus>,
    limit: usize,
) -> Result<Vec<SearchResult>> {
    let mut stmt = conn.prepare(
        "
        SELECT id, relative_path, node_type, title, description, tags_json, status, priority, body
        FROM nodes
        ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, updated_at DESC
        ",
    )?;
    let rows = stmt.query_map([], |row| {
        let id: String = row.get(0)?;
        let relative_path: String = row.get(1)?;
        let nt = NodeType::from_str_lossy(&row.get::<_, String>(2)?);
        let title: String = row.get(3)?;
        let description: String = row.get(4)?;
        let tags_vec: Vec<String> =
            serde_json::from_str(&row.get::<_, String>(5)?).unwrap_or_default();
        let st = NodeStatus::from_str_lossy(&row.get::<_, String>(6)?);
        let prio = Priority::from_str_lossy(&row.get::<_, String>(7)?);
        let body: String = row.get(8)?;
        Ok((id, relative_path, nt, title, description, tags_vec, st, prio, body))
    })?;

    let mut out = Vec::new();
    for r in rows {
        let (id, relative_path, nt, title, description, tags_vec, st, prio, body) = r?;
        if passes_filters(nt, st, &tags_vec, node_type, tags, status) {
            out.push(SearchResult {
                id,
                relative_path,
                node_type: nt,
                title,
                description,
                tags: tags_vec,
                status: st,
                priority: prio,
                score: prio.search_boost(),
                snippet: make_snippet(&body, &[]),
            });
            if out.len() >= limit {
                break;
            }
        }
    }
    Ok(out)
}
