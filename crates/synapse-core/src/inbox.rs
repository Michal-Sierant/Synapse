use chrono::Utc;
use rusqlite::Connection;
use similar::TextDiff;
use uuid::Uuid;

use crate::db::{get_inbox_item, insert_inbox_item, update_inbox_status};
use crate::models::{Actor, Frontmatter, InboxItem, InboxStatus, Result, SynapseError};
use crate::parser::{normalize_rel_path, parse_markdown, serialize_markdown};

pub fn compute_unified_diff(target_path: &str, base_content: &str, proposed_content: &str) -> String {
    let norm = normalize_rel_path(target_path);
    let diff = TextDiff::from_lines(base_content, proposed_content);
    diff.unified_diff()
        .context_radius(3)
        .header(&format!("a/{norm}"), &format!("b/{norm}"))
        .to_string()
}

pub fn create_proposal(
    conn: &Connection,
    target_path: &str,
    target_node_id: &str,
    proposed_frontmatter: Frontmatter,
    proposed_content: String,
    base_content: String,
    reason: String,
    source_agent: Actor,
) -> Result<InboxItem> {
    let norm_path = normalize_rel_path(target_path);
    let unified_diff = compute_unified_diff(&norm_path, &base_content, &proposed_content);
    let item = InboxItem {
        id: Uuid::new_v4().to_string(),
        target_path: norm_path,
        target_node_id: target_node_id.to_string(),
        proposed_frontmatter,
        proposed_content,
        base_content,
        unified_diff,
        reason,
        source_agent,
        status: InboxStatus::Pending,
        created_at: Utc::now().to_rfc3339(),
        resolved_at: None,
    };
    insert_inbox_item(conn, &item)?;
    Ok(item)
}

pub fn prepare_approved_markdown(
    item: &InboxItem,
    edited_markdown: Option<&str>,
) -> (Frontmatter, String, String) {
    let raw_input = edited_markdown.unwrap_or(&item.proposed_content);
    let mut parsed = parse_markdown(&item.target_path, raw_input);

    // Preserve target node id if edited_markdown omitted it, and stamp agent attribution
    if parsed.frontmatter.id.trim().is_empty() && !item.target_node_id.trim().is_empty() {
        parsed.frontmatter.id = item.target_node_id.clone();
    }
    parsed.frontmatter.updated_at = Utc::now().format("%Y-%m-%d").to_string();
    parsed.frontmatter.last_modified_by = Some(item.source_agent);
    parsed.frontmatter.last_agent_modified_at = Some(Utc::now().to_rfc3339());

    let canonical = serialize_markdown(&parsed.frontmatter, &parsed.body);
    (parsed.frontmatter, parsed.body, canonical)
}

pub fn mark_approved(conn: &Connection, inbox_id: &str) -> Result<InboxItem> {
    let item = get_inbox_item(conn, inbox_id)?
        .ok_or_else(|| SynapseError::NotFound(format!("Inbox item '{inbox_id}' not found")))?;
    if item.status != InboxStatus::Pending {
        return Err(SynapseError::Validation(format!(
            "Inbox item '{inbox_id}' is already {:?}",
            item.status
        )));
    }
    let resolved_at = Utc::now().to_rfc3339();
    update_inbox_status(conn, inbox_id, InboxStatus::Approved, &resolved_at)?;
    Ok(InboxItem {
        status: InboxStatus::Approved,
        resolved_at: Some(resolved_at),
        ..item
    })
}

pub fn mark_rejected(conn: &Connection, inbox_id: &str) -> Result<()> {
    let item = get_inbox_item(conn, inbox_id)?
        .ok_or_else(|| SynapseError::NotFound(format!("Inbox item '{inbox_id}' not found")))?;
    if item.status != InboxStatus::Pending {
        return Err(SynapseError::Validation(format!(
            "Inbox item '{inbox_id}' is already {:?}",
            item.status
        )));
    }
    let resolved_at = Utc::now().to_rfc3339();
    update_inbox_status(conn, inbox_id, InboxStatus::Rejected, &resolved_at)?;
    Ok(())
}
