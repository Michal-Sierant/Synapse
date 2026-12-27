use chrono::Utc;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

use crate::db::{
    self, count_nodes, count_pending_inbox, get_inbox_item, get_neighborhood_summaries,
    list_inbox_items, list_node_summaries, load_vault_node, reindex_all_files,
    reindex_single_file, remove_node_by_path, resolve_id_or_path,
};
use crate::inbox::{create_proposal, mark_approved, mark_rejected, prepare_approved_markdown};
use crate::models::{
    Actor, BootContext, BootContextOptions, Frontmatter, GraphData, InboxItem, InboxStatus,
    McpPermissionMode, NodeStatus, NodeSummary, NodeType, Priority, ReadNodeResult, Result,
    SearchResult, SynapseError, UiStateSettings, UpsertPatch, UpsertResult, VaultInfo, VaultNode,
    VaultSettings, WallpaperGraphSnapshot,
};
use crate::parser::{
    file_stem_from_rel, infer_node_type_from_path, normalize_rel_path, parse_markdown,
    serialize_markdown, slugify, strip_leading_frontmatter, ParsedMarkdown,
};
use crate::search::search_vault_db;
use crate::seed::seed_vault_if_empty;

pub struct VaultService {
    vault_root: PathBuf,
    conn: Mutex<rusqlite::Connection>,
    settings: VaultSettings,
}

impl VaultService {
    pub fn open(vault_root: impl AsRef<Path>) -> Result<Self> {
        let vault_root = vault_root.as_ref().to_path_buf();
        fs::create_dir_all(&vault_root)?;
        seed_vault_if_empty(&vault_root)?;

        let settings = load_or_init_settings(&vault_root)?;
        let db_path = vault_root.join(".synapse").join("index.db");
        let conn = db::open_db(&db_path)?;

        let service = Self {
            vault_root,
            conn: Mutex::new(conn),
            settings,
        };
        service.reindex_vault()?;
        Ok(service)
    }

    pub fn vault_root(&self) -> &Path {
        &self.vault_root
    }

    pub fn settings(&self) -> &VaultSettings {
        &self.settings
    }

    pub fn reload_settings(&mut self) -> Result<&VaultSettings> {
        self.settings = load_or_init_settings(&self.vault_root)?;
        Ok(&self.settings)
    }

    pub fn update_settings(&mut self, mut new_settings: VaultSettings) -> Result<VaultSettings> {
        if new_settings.vault_name.trim().is_empty() {
            new_settings.vault_name = default_vault_name(&self.vault_root);
        }
        save_settings_atomic(&self.vault_root, &new_settings)?;
        self.settings = new_settings.clone();
        Ok(new_settings)
    }

    pub fn set_ollama_edit_enabled(&mut self, enabled: bool) -> Result<VaultSettings> {
        let mut updated = self.settings.clone();
        updated.ollama_edit_enabled = enabled;
        self.update_settings(updated)
    }

    pub fn set_mcp_permission_mode(&mut self, mode: McpPermissionMode) -> Result<VaultSettings> {
        let mut updated = self.settings.clone();
        updated.mcp_permission_mode = mode;
        self.update_settings(updated)
    }

    pub fn update_ui_state(&mut self, mut ui_state: UiStateSettings) -> Result<UiStateSettings> {
        ui_state.editor_view_mode = match ui_state.editor_view_mode.trim().to_ascii_lowercase().as_str() {
            "edit" => "edit".to_string(),
            "split" => "split".to_string(),
            "preview" => "preview".to_string(),
            _ => "split".to_string(),
        };
        ui_state.right_tab = match ui_state.right_tab.trim().to_ascii_lowercase().as_str() {
            "ai" => "ai".to_string(),
            "graph" => "graph".to_string(),
            "backlinks" => "backlinks".to_string(),
            "inbox" => "inbox".to_string(),
            _ => "ai".to_string(),
        };

        let mut updated = self.settings.clone();
        updated.ui_state = ui_state.clone();
        save_settings_atomic(&self.vault_root, &updated)?;
        self.settings = updated;
        Ok(ui_state)
    }

    pub fn read_wallpaper_config(&self) -> Option<serde_json::Value> {
        let path = self.vault_root.join(".synapse").join("wallpaper-config.json");
        let raw = fs::read_to_string(path).ok()?;
        let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
        if val.is_object() {
            Some(val)
        } else {
            None
        }
    }

    pub fn save_wallpaper_config(&self, value: &serde_json::Value) -> Result<()> {
        if !value.is_object() {
            return Err(SynapseError::Validation(
                "Wallpaper config must be a JSON object".to_string(),
            ));
        }
        let path = self.vault_root.join(".synapse").join("wallpaper-config.json");
        let json = serde_json::to_string_pretty(value)?;
        write_file_atomic(&path, &json)
    }

    pub fn get_vault_info(&self) -> Result<VaultInfo> {
        let conn = self.lock_conn()?;
        let node_count = count_nodes(&conn)?;
        let pending_inbox_count = count_pending_inbox(&conn)?;
        Ok(VaultInfo {
            path: self.vault_root.to_string_lossy().to_string(),
            name: self.settings.vault_name.clone(),
            settings: self.settings.clone(),
            node_count,
            pending_inbox_count,
        })
    }

    pub fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, rusqlite::Connection>> {
        self.conn
            .lock()
            .map_err(|_| SynapseError::Other(anyhow::anyhow!("Vault database mutex poisoned")))
    }

    pub fn reindex_vault(&self) -> Result<()> {
        let parsed_files = scan_vault_markdown_files(&self.vault_root)?;
        let mut conn = self.lock_conn()?;
        reindex_all_files(&mut conn, parsed_files)?;
        Ok(())
    }

    pub fn reindex_file_from_disk(&self, rel_path: &str) -> Result<()> {
        let (norm_rel, full_path) = resolve_safe_vault_path(&self.vault_root, rel_path)?;
        if !full_path.exists() {
            return self.remove_file_from_index(&norm_rel);
        }
        let raw = fs::read_to_string(&full_path)?;
        let parsed = parse_markdown(&norm_rel, &raw);
        let mut conn = self.lock_conn()?;
        reindex_single_file(&mut conn, &norm_rel, &parsed)?;
        Ok(())
    }

    pub fn remove_file_from_index(&self, rel_path: &str) -> Result<()> {
        let norm_rel = normalize_rel_path(rel_path);
        let mut conn = self.lock_conn()?;
        remove_node_by_path(&mut conn, &norm_rel)?;
        Ok(())
    }

    pub fn list_nodes(&self) -> Result<Vec<NodeSummary>> {
        let conn = self.lock_conn()?;
        list_node_summaries(&conn)
    }

    pub fn get_graph_data(
        &self,
        center_id: Option<&str>,
        depth: usize,
        include_tags: bool,
        include_unresolved: bool,
    ) -> Result<GraphData> {
        let conn = self.lock_conn()?;
        let resolved_center = match center_id {
            Some(cid) if !cid.trim().is_empty() => {
                resolve_id_or_path(&conn, cid)?.map(|(id, _)| id)
            }
            _ => None,
        };
        db::get_graph_data(
            &conn,
            resolved_center.as_deref(),
            depth,
            include_tags,
            include_unresolved,
        )
    }

    pub fn get_wallpaper_snapshot(
        &self,
        source: &str,
        reason: &str,
        changed_node_ids: Vec<String>,
    ) -> Result<WallpaperGraphSnapshot> {
        let conn = self.lock_conn()?;
        let graph = db::get_graph_data(&conn, None, 2, true, true)?;
        let pending_inbox_count = count_pending_inbox(&conn)?;
        Ok(WallpaperGraphSnapshot {
            vault_name: self.settings.vault_name.clone(),
            vault_path: self.vault_root.to_string_lossy().to_string(),
            generated_at: Utc::now().to_rfc3339(),
            source: source.to_string(),
            reason: reason.to_string(),
            changed_node_ids,
            pending_inbox_count,
            graph,
            appearance: self.settings.appearance.clone(),
            graph_settings: self.settings.graph.clone(),
            wallpaper_config: self.read_wallpaper_config(),
        })
    }

    // ==================== 5 READ OPERATIONS ====================

    pub fn get_boot_context(&self) -> Result<BootContext> {
        self.get_boot_context_with_options(BootContextOptions::default())
    }

    pub fn get_boot_context_with_options(&self, opts: BootContextOptions) -> Result<BootContext> {
        let conn = self.lock_conn()?;
        let mut brain = load_vault_node(&conn, &self.vault_root, "brain", opts.include_backlinks)?;
        let mut philosophy =
            load_vault_node(&conn, &self.vault_root, "philosophy", opts.include_backlinks)?;

        let mut brain_truncated = false;
        let mut brain_total_chars = 0usize;
        if let Some(ref mut node) = brain {
            brain_total_chars = node.content.chars().count();
            if !opts.full {
                let (content, truncated, total) =
                    truncate_boot_markdown(&node.content, opts.max_brain_chars, "brain");
                node.content = content;
                brain_truncated = truncated;
                brain_total_chars = total;
                node.raw_markdown.clear();
                node.outgoing_links.clear();
            }
        }

        let mut philosophy_truncated = false;
        let mut philosophy_total_chars = 0usize;
        if let Some(ref mut node) = philosophy {
            philosophy_total_chars = node.content.chars().count();
            if !opts.full {
                let (content, truncated, total) = truncate_boot_markdown(
                    &node.content,
                    opts.max_philosophy_chars,
                    "philosophy",
                );
                node.content = content;
                philosophy_truncated = truncated;
                philosophy_total_chars = total;
                node.raw_markdown.clear();
                node.outgoing_links.clear();
            }
        }

        let all = list_node_summaries(&conn)?;
        let mut active_projects: Vec<NodeSummary> = all
            .iter()
            .filter(|n| n.node_type == NodeType::Project && n.status == NodeStatus::Active)
            .cloned()
            .collect();
        let mut skills_catalog: Vec<NodeSummary> = all
            .iter()
            .filter(|n| n.node_type == NodeType::Skill)
            .cloned()
            .collect();

        let total_active_projects = active_projects.len();
        let total_skills = skills_catalog.len();

        if !opts.full {
            active_projects.sort_by(|a, b| {
                b.updated_at
                    .cmp(&a.updated_at)
                    .then_with(|| b.in_degree.cmp(&a.in_degree))
                    .then_with(|| a.id.cmp(&b.id))
            });
            if opts.max_projects > 0 && active_projects.len() > opts.max_projects {
                active_projects.truncate(opts.max_projects);
            }
            if opts.max_skills > 0 && skills_catalog.len() > opts.max_skills {
                skills_catalog.truncate(opts.max_skills);
            }
            for item in &mut active_projects {
                item.linked_node_ids.clear();
            }
            for item in &mut skills_catalog {
                item.linked_node_ids.clear();
            }
        }

        let pending_inbox_count = count_pending_inbox(&conn)?;

        Ok(BootContext {
            vault_path: self.vault_root.to_string_lossy().to_string(),
            vault_name: self.settings.vault_name.clone(),
            brain,
            philosophy,
            active_projects,
            skills_catalog,
            pending_inbox_count,
            mcp_permission_mode: self.settings.mcp_permission_mode,
            ollama_edit_enabled: self.settings.ollama_edit_enabled,
            compact_mode: !opts.full,
            brain_truncated,
            brain_total_chars,
            philosophy_truncated,
            philosophy_total_chars,
            total_active_projects,
            total_skills,
        })
    }

    pub fn search_vault(
        &self,
        query: &str,
        node_type: Option<NodeType>,
        tags: Option<&[String]>,
        status: Option<NodeStatus>,
        limit: usize,
    ) -> Result<Vec<SearchResult>> {
        self.search_vault_with_embedding(query, node_type, tags, status, limit, None)
    }

    pub fn search_vault_with_embedding(
        &self,
        query: &str,
        node_type: Option<NodeType>,
        tags: Option<&[String]>,
        status: Option<NodeStatus>,
        limit: usize,
        query_embedding: Option<&[f32]>,
    ) -> Result<Vec<SearchResult>> {
        let conn = self.lock_conn()?;
        let emb_model = if self.settings.ai.embeddings_enabled {
            Some(self.settings.ai.embedding_model.as_str())
        } else {
            None
        };
        search_vault_db(
            &conn,
            query,
            node_type,
            tags,
            status,
            limit,
            emb_model,
            query_embedding,
        )
    }

    pub fn read_node(
        &self,
        id_or_path: &str,
        include_backlinks: bool,
        depth: usize,
    ) -> Result<ReadNodeResult> {
        let conn = self.lock_conn()?;
        let node = load_vault_node(&conn, &self.vault_root, id_or_path, include_backlinks)?
            .ok_or_else(|| SynapseError::NotFound(format!("Node '{id_or_path}' not found")))?;
        let neighborhood = if depth > 0 {
            get_neighborhood_summaries(&conn, &node.frontmatter.id, depth)?
        } else {
            Vec::new()
        };
        Ok(ReadNodeResult { node, neighborhood })
    }

    pub fn list_skills(&self, tag: Option<&str>) -> Result<Vec<NodeSummary>> {
        let conn = self.lock_conn()?;
        let all = list_node_summaries(&conn)?;
        let tag_filter = tag.map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty());
        Ok(all
            .into_iter()
            .filter(|n| n.node_type == NodeType::Skill)
            .filter(|n| match &tag_filter {
                Some(tf) => n.tags.iter().any(|t| t.trim().to_lowercase() == *tf),
                None => true,
            })
            .collect())
    }

    pub fn get_skill(&self, id: &str) -> Result<ReadNodeResult> {
        let res = self.read_node(id, true, 1)?;
        if res.node.frontmatter.node_type != NodeType::Skill {
            return Err(SynapseError::NotFound(format!(
                "Skill '{id}' not found (resolved node is type '{}')",
                res.node.frontmatter.node_type.as_str()
            )));
        }
        Ok(res)
    }

    // ==================== HUMAN EDITOR OPERATIONS ====================

    pub fn save_node_human(
        &self,
        relative_path: &str,
        mut frontmatter: Frontmatter,
        body: String,
    ) -> Result<VaultNode> {
        let (norm_rel, full_path) = resolve_safe_md_path(&self.vault_root, relative_path)?;
        let stem = file_stem_from_rel(&norm_rel);
        if frontmatter.id.trim().is_empty() {
            frontmatter.id = slugify(&stem);
        }
        if frontmatter.title.trim().is_empty() {
            frontmatter.title = crate::parser::humanize_stem(&stem);
        }
        frontmatter.updated_at = Utc::now().format("%Y-%m-%d").to_string();
        frontmatter.last_modified_by = Some(Actor::Human);
        frontmatter.last_agent_modified_at = None;

        let canonical = serialize_markdown(&frontmatter, &body);
        write_file_atomic(&full_path, &canonical)?;

        let parsed = parse_markdown(&norm_rel, &canonical);
        {
            let mut conn = self.lock_conn()?;
            reindex_single_file(&mut conn, &norm_rel, &parsed)?;
        }

        let conn = self.lock_conn()?;
        load_vault_node(&conn, &self.vault_root, &norm_rel, true)?
            .ok_or_else(|| SynapseError::NotFound(format!("Saved node '{norm_rel}' not indexed")))
    }

    pub fn create_node_human(
        &self,
        relative_path: &str,
        title: String,
        node_type: NodeType,
    ) -> Result<VaultNode> {
        let (norm_rel, full_path) = resolve_safe_md_path(&self.vault_root, relative_path)?;
        if full_path.exists() {
            return Err(SynapseError::Validation(format!(
                "File already exists at '{norm_rel}'"
            )));
        }
        let stem = file_stem_from_rel(&norm_rel);
        let clean_title = if title.trim().is_empty() {
            crate::parser::humanize_stem(&stem)
        } else {
            title.trim().to_string()
        };
        let fm = Frontmatter {
            id: slugify(&stem),
            node_type,
            title: clean_title.clone(),
            description: String::new(),
            tags: Vec::new(),
            status: NodeStatus::Active,
            updated_at: Utc::now().format("%Y-%m-%d").to_string(),
            agent_writable: true,
            priority: Priority::Medium,
            project_path: None,
            last_modified_by: Some(Actor::Human),
            last_agent_modified_at: None,
        };
        let body = format!("# {clean_title}\n\n");
        self.save_node_human(&norm_rel, fm, body)
    }

    pub fn rename_node_human(&self, old_path: &str, new_path: &str) -> Result<VaultNode> {
        let (old_rel, old_full) = resolve_safe_md_path(&self.vault_root, old_path)?;
        let (new_rel, new_full) = resolve_safe_md_path(&self.vault_root, new_path)?;
        if !old_full.exists() {
            return Err(SynapseError::NotFound(format!(
                "Source file '{old_rel}' does not exist"
            )));
        }
        if new_full.exists() && old_rel != new_rel {
            return Err(SynapseError::Validation(format!(
                "Destination file '{new_rel}' already exists"
            )));
        }
        if let Some(parent) = new_full.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::rename(&old_full, &new_full)?;

        let raw = fs::read_to_string(&new_full)?;
        let parsed = parse_markdown(&new_rel, &raw);
        {
            let mut conn = self.lock_conn()?;
            remove_node_by_path(&mut conn, &old_rel)?;
            reindex_single_file(&mut conn, &new_rel, &parsed)?;
        }

        let conn = self.lock_conn()?;
        load_vault_node(&conn, &self.vault_root, &new_rel, true)?
            .ok_or_else(|| SynapseError::NotFound(format!("Renamed node '{new_rel}' not indexed")))
    }

    pub fn delete_node_human(&self, relative_path: &str) -> Result<()> {
        let (norm_rel, full_path) = resolve_safe_md_path(&self.vault_root, relative_path)?;
        if !full_path.exists() {
            return Err(SynapseError::NotFound(format!(
                "File '{norm_rel}' does not exist"
            )));
        }
        fs::remove_file(&full_path)?;
        self.remove_file_from_index(&norm_rel)?;
        Ok(())
    }

    // ==================== 4 GUARDED WRITE OPERATIONS ====================

    fn check_actor_write_permission(&self, actor: Actor) -> Result<bool> {
        match actor {
            Actor::Human => Ok(false),
            Actor::Ollama => {
                if !self.settings.ollama_edit_enabled {
                    return Err(SynapseError::PermissionDenied(
                        "Local AI is in Read-Only mode. Enable Vault Editing to allow write operations."
                            .to_string(),
                    ));
                }
                Ok(false)
            }
            Actor::Mcp => match self.settings.mcp_permission_mode {
                McpPermissionMode::ReadOnly => Err(SynapseError::PermissionDenied(
                    "External MCP permission mode is set to Read-Only.".to_string(),
                )),
                McpPermissionMode::InboxOnly => Ok(true),
                McpPermissionMode::AllowWrite => Ok(false),
            },
        }
    }

    pub fn upsert_node(
        &self,
        path: &str,
        patch: UpsertPatch,
        content: &str,
        reason: &str,
        actor: Actor,
    ) -> Result<UpsertResult> {
        let force_inbox = self.check_actor_write_permission(actor)?;
        let (norm_rel, full_path) = resolve_safe_md_path(&self.vault_root, path)?;
        let clean_body = strip_leading_frontmatter(content);
        let today = Utc::now().format("%Y-%m-%d").to_string();
        let now_rfc3339 = Utc::now().to_rfc3339();

        let (base_content, merged_fm, existing_protected) = if full_path.exists() {
            let raw = fs::read_to_string(&full_path)?;
            let parsed = parse_markdown(&norm_rel, &raw);
            let mut fm = parsed.frontmatter;
            let is_protected = !fm.agent_writable;

            if !patch.title.trim().is_empty() {
                fm.title = patch.title.trim().to_string();
            }
            if let Some(nt) = patch.node_type {
                fm.node_type = nt;
            }
            if let Some(desc) = patch.description {
                fm.description = desc;
            }
            if let Some(tags) = patch.tags {
                fm.tags = tags;
            }
            if let Some(status) = patch.status {
                fm.status = status;
            }
            if let Some(prio) = patch.priority {
                fm.priority = prio;
            }
            if let Some(pp) = patch.project_path {
                let trimmed = pp.trim();
                if !trimmed.is_empty() {
                    fm.project_path = Some(trimmed.to_string());
                }
            }
            fm.updated_at = today.clone();
            if actor != Actor::Human {
                fm.last_modified_by = Some(actor);
                fm.last_agent_modified_at = Some(now_rfc3339.clone());
            } else {
                fm.last_modified_by = Some(Actor::Human);
                fm.last_agent_modified_at = None;
            }

            (raw.replace("\r\n", "\n"), fm, is_protected)
        } else {
            let stem = file_stem_from_rel(&norm_rel);
            let id = slugify(&stem);
            let title = if patch.title.trim().is_empty() {
                crate::parser::humanize_stem(&stem)
            } else {
                patch.title.trim().to_string()
            };
            let effective_type = patch
                .node_type
                .unwrap_or_else(|| infer_node_type_from_path(&norm_rel));
            let clean_project_path = patch
                .project_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            if actor != Actor::Human
                && effective_type == NodeType::Project
                && clean_project_path.is_none()
            {
                return Err(SynapseError::Validation(
                    "Creating a new project node requires 'project_path' (the project's local workspace path on disk, e.g. 'D:\\\\my-project') so agents in other sessions know where the project lives."
                        .to_string(),
                ));
            }

            let fm = Frontmatter {
                id,
                node_type: effective_type,
                title,
                description: patch.description.unwrap_or_default(),
                tags: patch.tags.unwrap_or_default(),
                status: patch.status.unwrap_or(NodeStatus::Active),
                updated_at: today.clone(),
                agent_writable: patch.agent_writable.unwrap_or(true),
                priority: patch.priority.unwrap_or(Priority::Medium),
                project_path: clean_project_path,
                last_modified_by: if actor != Actor::Human {
                    Some(actor)
                } else {
                    Some(Actor::Human)
                },
                last_agent_modified_at: if actor != Actor::Human {
                    Some(now_rfc3339.clone())
                } else {
                    None
                },
            };
            (String::new(), fm, false)
        };

        let proposed_content = serialize_markdown(&merged_fm, &clean_body);

        if actor != Actor::Human && (force_inbox || existing_protected) {
            let conn = self.lock_conn()?;
            let effective_reason = if reason.trim().is_empty() {
                if existing_protected {
                    format!("Protected node '{}' requires human approval", norm_rel)
                } else {
                    "MCP Inbox-Only policy requires human approval".to_string()
                }
            } else {
                reason.trim().to_string()
            };
            let item = create_proposal(
                &conn,
                &norm_rel,
                &merged_fm.id,
                merged_fm.clone(),
                proposed_content,
                base_content,
                effective_reason.clone(),
                actor,
            )?;
            return Ok(UpsertResult::PendingApproval {
                inbox_id: item.id,
                target_path: item.target_path,
                node_id: item.target_node_id,
                reason: effective_reason,
            });
        }

        write_file_atomic(&full_path, &proposed_content)?;
        let parsed = parse_markdown(&norm_rel, &proposed_content);
        {
            let mut conn = self.lock_conn()?;
            reindex_single_file(&mut conn, &norm_rel, &parsed)?;
        }

        Ok(UpsertResult::Saved {
            node_id: parsed.frontmatter.id,
            relative_path: norm_rel,
            updated_at: today,
        })
    }

    pub fn log_conversation(
        &self,
        title: &str,
        summary: &str,
        key_decisions: &[String],
        action_items: &[String],
        linked_nodes: &[String],
        project_id: Option<&str>,
        project_path: Option<&str>,
        actor: Actor,
    ) -> Result<UpsertResult> {
        let _ = self.check_actor_write_permission(actor)?;

        enum ProjectResolution {
            None,
            Existing(String),
            Create { unique_slug: String, title: String },
        }

        let project_resolution = if let Some(raw_clean) = project_id
            .map(|raw| {
                raw.trim()
                    .trim_start_matches("[[")
                    .trim_end_matches("]]")
                    .trim()
            })
            .filter(|s| !s.is_empty())
        {
            let mut slug_source = normalize_rel_path(raw_clean);
            if slug_source
                .get(..9)
                .is_some_and(|p| p.eq_ignore_ascii_case("projects/"))
            {
                slug_source = slug_source[9..].to_string();
            }
            if let Some(tail_idx) = slug_source.len().checked_sub(3) {
                if slug_source
                    .get(tail_idx..)
                    .is_some_and(|s| s.eq_ignore_ascii_case(".md"))
                {
                    slug_source.truncate(tail_idx);
                }
            }
            let candidate_slug = if !slug_source.chars().any(|c| c.is_ascii_alphanumeric()) {
                "project".to_string()
            } else {
                slugify(&slug_source)
            };

            let resolved_lookup = {
                use rusqlite::{params, OptionalExtension};
                let conn = self.lock_conn()?;

                let is_project_node = |id: &str, rel_path: &str| -> Result<bool> {
                    if normalize_rel_path(rel_path)
                        .to_lowercase()
                        .starts_with("projects/")
                    {
                        return Ok(true);
                    }
                    let node_type: Option<String> = conn
                        .query_row(
                            "SELECT node_type FROM nodes WHERE id = ?1",
                            params![id],
                            |r| r.get(0),
                        )
                        .optional()?;
                    Ok(node_type.is_some_and(|nt| nt.eq_ignore_ascii_case("project")))
                };

                let mut matched_project_id: Option<String> = None;
                let proj_rel_cand = format!("projects/{candidate_slug}.md");
                for key in [raw_clean, proj_rel_cand.as_str(), candidate_slug.as_str()] {
                    if let Some((id, rel)) = resolve_id_or_path(&conn, key)? {
                        if is_project_node(&id, &rel)? {
                            matched_project_id = Some(id);
                            break;
                        }
                    }
                }

                if matched_project_id.is_none() {
                    matched_project_id = conn
                        .query_row(
                            "SELECT id FROM nodes \
                             WHERE (lower(node_type) = 'project' OR lower(relative_path) LIKE 'projects/%') \
                             AND lower(trim(title)) = lower(?1) LIMIT 1",
                            params![raw_clean],
                            |r| r.get(0),
                        )
                        .optional()?;
                }

                if let Some(existing_id) = matched_project_id {
                    ProjectResolution::Existing(existing_id)
                } else {
                    let resolve_existing_project = |slug: &str| -> Result<Option<String>> {
                        let rel_cand = format!("projects/{slug}.md");
                        for key in [rel_cand.as_str(), slug] {
                            if let Some((id, rel)) = resolve_id_or_path(&conn, key)? {
                                if is_project_node(&id, &rel)? {
                                    return Ok(Some(id));
                                }
                            }
                        }
                        Ok(None)
                    };

                    let id_collides = |slug: &str| -> Result<bool> {
                        let exists: Option<i64> = conn
                            .query_row(
                                "SELECT 1 FROM nodes WHERE lower(id) = lower(?1) LIMIT 1",
                                params![slug],
                                |r| r.get(0),
                            )
                            .optional()?;
                        Ok(exists.is_some())
                    };

                    let mut existing_suffixed_project: Option<String> = None;
                    let mut unique_slug = candidate_slug.clone();
                    if id_collides(&unique_slug)? {
                        let suffixed = format!("{candidate_slug}-project");
                        if let Some(existing_id) = resolve_existing_project(&suffixed)? {
                            existing_suffixed_project = Some(existing_id);
                        } else if !id_collides(&suffixed)? {
                            unique_slug = suffixed;
                        } else {
                            let mut idx = 2usize;
                            loop {
                                let cand = format!("{candidate_slug}-project-{idx}");
                                if let Some(existing_id) = resolve_existing_project(&cand)? {
                                    existing_suffixed_project = Some(existing_id);
                                    break;
                                }
                                if !id_collides(&cand)? {
                                    unique_slug = cand;
                                    break;
                                }
                                idx += 1;
                            }
                        }
                    }

                    if let Some(existing_id) = existing_suffixed_project {
                        ProjectResolution::Existing(existing_id)
                    } else {
                        let has_slash_or_md = raw_clean.contains('/')
                            || raw_clean.contains('\\')
                            || raw_clean.to_lowercase().ends_with(".md");
                        let proj_title = if !has_slash_or_md
                            && (raw_clean.contains(' ')
                                || raw_clean.chars().any(|c| c.is_ascii_uppercase()))
                        {
                            raw_clean.to_string()
                        } else {
                            crate::parser::humanize_stem(&unique_slug)
                        };

                        ProjectResolution::Create {
                            unique_slug,
                            title: proj_title,
                        }
                    }
                }
            };
            resolved_lookup
        } else {
            ProjectResolution::None
        };

        let resolved_project_id: Option<String> = match project_resolution {
            ProjectResolution::None => None,
            ProjectResolution::Existing(existing_id) => Some(existing_id),
            ProjectResolution::Create {
                unique_slug,
                title: proj_title,
            } => {
                let proj_path = format!("projects/{unique_slug}.md");
                let clean_disk_path = project_path
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let proj_patch = UpsertPatch {
                    title: proj_title.clone(),
                    node_type: Some(NodeType::Project),
                    description: Some(format!("Project workspace for {proj_title}.")),
                    tags: Some(vec!["project".to_string()]),
                    status: Some(NodeStatus::Active),
                    priority: Some(Priority::Medium),
                    agent_writable: Some(true),
                    project_path: clean_disk_path.clone(),
                };
                let workspace_line = clean_disk_path
                    .as_deref()
                    .map(|p| format!("\n**Workspace Path:** `{p}`\n"))
                    .unwrap_or_default();
                let proj_content = format!(
                    "# {proj_title}\n\n## Overview\n\nAuto-created project workspace.{workspace_line}\n## Related Nodes\n\n- [[brain]]\n"
                );
                let proj_res = self.upsert_node(
                    &proj_path,
                    proj_patch,
                    &proj_content,
                    &format!("Auto-create project '{unique_slug}' for conversation '{title}'"),
                    actor,
                )?;
                let (proj_node_id, was_saved) = match proj_res {
                    UpsertResult::Saved { node_id, .. } => (node_id, true),
                    UpsertResult::PendingApproval { node_id, .. } => (node_id, false),
                };
                if was_saved {
                    match self.link_nodes("brain", &proj_node_id, Some("Active project"), actor) {
                        Ok(UpsertResult::Saved { .. })
                        | Ok(UpsertResult::PendingApproval { .. }) => {}
                        Err(SynapseError::NotFound(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
                Some(proj_node_id)
            }
        };

        let today = Utc::now().format("%Y-%m-%d").to_string();
        let slug = slugify(title);
        let rel_path = format!("conversations/{today}-{slug}.md");

        let mut body = format!("# {}\n\n## Summary\n\n{}\n", title.trim(), summary.trim());
        if !key_decisions.is_empty() {
            body.push_str("\n## Key Decisions\n\n");
            for d in key_decisions {
                if !d.trim().is_empty() {
                    body.push_str(&format!("- {}\n", d.trim()));
                }
            }
        }
        if !action_items.is_empty() {
            body.push_str("\n## Action Items\n\n");
            for a in action_items {
                if !a.trim().is_empty() {
                    body.push_str(&format!("- [ ] {}\n", a.trim()));
                }
            }
        }

        let mut merged_links: Vec<String> = Vec::new();
        let mut seen_links: HashSet<String> = HashSet::new();
        if let Some(ref pid) = resolved_project_id {
            let clean = pid
                .trim()
                .trim_start_matches("[[")
                .trim_end_matches("]]")
                .trim();
            if !clean.is_empty() && seen_links.insert(clean.to_lowercase()) {
                merged_links.push(clean.to_string());
            }
        }
        for n in linked_nodes {
            let clean = n
                .trim()
                .trim_start_matches("[[")
                .trim_end_matches("]]")
                .trim();
            if !clean.is_empty() && seen_links.insert(clean.to_lowercase()) {
                merged_links.push(clean.to_string());
            }
        }
        if !merged_links.is_empty() {
            body.push_str("\n## Related Nodes\n\n");
            for clean in &merged_links {
                body.push_str(&format!("- [[{clean}]]\n"));
            }
        }

        let patch = UpsertPatch {
            title: title.trim().to_string(),
            node_type: Some(NodeType::Conversation),
            description: Some(summary.lines().next().unwrap_or("").trim().chars().take(180).collect()),
            tags: Some(vec!["conversation".to_string()]),
            status: Some(NodeStatus::Active),
            priority: Some(Priority::Medium),
            agent_writable: Some(true),
            project_path: None,
        };

        self.upsert_node(
            &rel_path,
            patch,
            &body,
            &format!("Log conversation '{title}'"),
            actor,
        )
    }

    pub fn save_new_skill(
        &self,
        title: &str,
        trigger_description: &str,
        steps_markdown: &str,
        tags: &[String],
        related_nodes: &[String],
        actor: Actor,
    ) -> Result<UpsertResult> {
        let _ = self.check_actor_write_permission(actor)?;
        let slug = slugify(title);
        let rel_path = format!("skills/{slug}.md");

        let mut merged_tags = vec!["skill".to_string()];
        for t in tags {
            let clean = t.trim().to_lowercase();
            if !clean.is_empty() && !merged_tags.contains(&clean) {
                merged_tags.push(clean);
            }
        }

        let mut body = format!(
            "# {}\n\n## Trigger\n\n{}\n\n## Procedure\n\n{}\n",
            title.trim(),
            trigger_description.trim(),
            steps_markdown.trim()
        );

        if !related_nodes.is_empty() {
            body.push_str("\n## Related Nodes\n\n");
            for n in related_nodes {
                let clean = n.trim().trim_start_matches("[[").trim_end_matches("]]");
                if !clean.is_empty() {
                    body.push_str(&format!("- [[{clean}]]\n"));
                }
            }
        }

        let patch = UpsertPatch {
            title: title.trim().to_string(),
            node_type: Some(NodeType::Skill),
            description: Some(trigger_description.trim().to_string()),
            tags: Some(merged_tags),
            status: Some(NodeStatus::Active),
            priority: Some(Priority::Medium),
            agent_writable: Some(true),
            project_path: None,
        };

        self.upsert_node(
            &rel_path,
            patch,
            &body,
            &format!("Save reusable skill '{title}'"),
            actor,
        )
    }

    pub fn link_nodes(
        &self,
        source_id: &str,
        target_id: &str,
        context_note: Option<&str>,
        actor: Actor,
    ) -> Result<UpsertResult> {
        let _ = self.check_actor_write_permission(actor)?;
        let source_res = self.read_node(source_id, false, 0)?;
        let source_node = source_res.node;

        let clean_target = target_id
            .trim()
            .trim_start_matches("[[")
            .trim_end_matches("]]")
            .to_string();
        if clean_target.is_empty() {
            return Err(SynapseError::Validation(
                "target_id cannot be empty".to_string(),
            ));
        }

        // Resolve target_id if it already exists in the vault so canonical ID is linked
        let canonical_target = {
            let conn = self.lock_conn()?;
            resolve_id_or_path(&conn, &clean_target)?
                .map(|(id, _)| id)
                .unwrap_or_else(|| clean_target.clone())
        };

        // Check whether link already exists in outgoing_links
        let target_lower = canonical_target.to_lowercase();
        let already_linked = source_node.outgoing_links.iter().any(|l| {
            l.raw_target.to_lowercase() == target_lower
                || l.resolved_id
                    .as_ref()
                    .is_some_and(|r| r.to_lowercase() == target_lower)
        });

        let mut new_body = source_node.content.clone();
        if !already_linked {
            let link_line = match context_note {
                Some(note) if !note.trim().is_empty() => {
                    format!("- [[{canonical_target}]] — {}", note.trim())
                }
                _ => format!("- [[{canonical_target}]]"),
            };

            if new_body.contains("## Related Nodes") {
                if !new_body.ends_with('\n') {
                    new_body.push('\n');
                }
                new_body.push_str(&link_line);
                new_body.push('\n');
            } else {
                if !new_body.ends_with('\n') {
                    new_body.push('\n');
                }
                new_body.push_str("\n## Related Nodes\n\n");
                new_body.push_str(&link_line);
                new_body.push('\n');
            }
        }

        let patch = UpsertPatch {
            title: source_node.frontmatter.title.clone(),
            node_type: Some(source_node.frontmatter.node_type),
            description: Some(source_node.frontmatter.description.clone()),
            tags: Some(source_node.frontmatter.tags.clone()),
            status: Some(source_node.frontmatter.status),
            priority: Some(source_node.frontmatter.priority),
            agent_writable: Some(source_node.frontmatter.agent_writable),
            project_path: source_node.frontmatter.project_path.clone(),
        };

        self.upsert_node(
            &source_node.relative_path,
            patch,
            &new_body,
            &format!("Link '{}' -> '{}'", source_node.frontmatter.id, canonical_target),
            actor,
        )
    }

    // ==================== AGENT INBOX ====================

    pub fn list_inbox_items(&self, status: Option<InboxStatus>) -> Result<Vec<InboxItem>> {
        let conn = self.lock_conn()?;
        list_inbox_items(&conn, status)
    }

    pub fn approve_inbox_item(
        &self,
        inbox_id: &str,
        edited_markdown: Option<&str>,
    ) -> Result<VaultNode> {
        let item = {
            let conn = self.lock_conn()?;
            get_inbox_item(&conn, inbox_id)?
                .ok_or_else(|| SynapseError::NotFound(format!("Inbox item '{inbox_id}' not found")))?
        };
        if item.status != InboxStatus::Pending {
            return Err(SynapseError::Validation(format!(
                "Inbox item '{inbox_id}' is not pending"
            )));
        }

        let (norm_rel, full_path) = resolve_safe_md_path(&self.vault_root, &item.target_path)?;
        let (_fm, _body, canonical) = prepare_approved_markdown(&item, edited_markdown);

        write_file_atomic(&full_path, &canonical)?;
        let parsed = parse_markdown(&norm_rel, &canonical);

        {
            let mut conn = self.lock_conn()?;
            mark_approved(&conn, inbox_id)?;
            reindex_single_file(&mut conn, &norm_rel, &parsed)?;
        }

        let conn = self.lock_conn()?;
        load_vault_node(&conn, &self.vault_root, &norm_rel, true)?
            .ok_or_else(|| SynapseError::NotFound(format!("Approved node '{norm_rel}' not found")))
    }

    pub fn reject_inbox_item(&self, inbox_id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        mark_rejected(&conn, inbox_id)
    }
}

// ==================== HELPERS ====================

pub fn resolve_safe_vault_path(vault_root: &Path, rel_path: &str) -> Result<(String, PathBuf)> {
    let raw = rel_path.trim();
    if raw.is_empty() {
        return Err(SynapseError::InvalidPath("Path cannot be empty".to_string()));
    }
    let norm = normalize_rel_path(raw);
    if norm.is_empty() || norm.contains(':') {
        return Err(SynapseError::InvalidPath(format!(
            "Invalid relative path: '{rel_path}'"
        )));
    }

    let rel = Path::new(&norm);
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.starts_with('.') {
                    return Err(SynapseError::InvalidPath(format!(
                        "Access to hidden directory/file '{norm}' is forbidden"
                    )));
                }
            }
            _ => {
                return Err(SynapseError::InvalidPath(format!(
                    "Path traversal is forbidden: '{rel_path}'"
                )));
            }
        }
    }

    let full = vault_root.join(rel);
    Ok((norm, full))
}

pub fn resolve_safe_md_path(vault_root: &Path, rel_path: &str) -> Result<(String, PathBuf)> {
    let (mut norm, _) = resolve_safe_vault_path(vault_root, rel_path)?;
    if !norm.to_lowercase().ends_with(".md") {
        norm.push_str(".md");
    }
    Ok((norm.clone(), vault_root.join(&norm)))
}

pub fn write_file_atomic(target: &Path, contents: &str) -> Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("note.md");
    let tmp_name = format!("{file_name}.tmp.{}", Uuid::new_v4());
    let tmp_path = target.with_file_name(tmp_name);

    {
        let mut f = fs::File::create(&tmp_path)?;
        f.write_all(contents.as_bytes())?;
        f.sync_all()?;
    }

    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e.into());
    }
    Ok(())
}

fn default_vault_name(vault_root: &Path) -> String {
    vault_root
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.eq_ignore_ascii_case("vault") {
                "Synapse Vault".to_string()
            } else {
                s.to_string()
            }
        })
        .unwrap_or_else(|| "Synapse Vault".to_string())
}

fn load_or_init_settings(vault_root: &Path) -> Result<VaultSettings> {
    let settings_path = vault_root.join(".synapse").join("settings.json");
    if settings_path.exists() {
        let raw = fs::read_to_string(&settings_path)?;
        let mut parsed: VaultSettings = serde_json::from_str(&raw).unwrap_or_default();
        if parsed.vault_name.trim().is_empty() {
            parsed.vault_name = default_vault_name(vault_root);
        }
        return Ok(parsed);
    }

    let settings = VaultSettings {
        vault_name: default_vault_name(vault_root),
        ..VaultSettings::default()
    };
    save_settings_atomic(vault_root, &settings)?;
    Ok(settings)
}

fn save_settings_atomic<T: Serialize>(vault_root: &Path, settings: &T) -> Result<()> {
    let path = vault_root.join(".synapse").join("settings.json");
    let json = serde_json::to_string_pretty(settings)?;
    write_file_atomic(&path, &json)
}

fn scan_vault_markdown_files(vault_root: &Path) -> Result<Vec<(String, ParsedMarkdown)>> {
    let mut out = Vec::new();
    let mut visited_dirs = HashSet::new();
    scan_dir_recursive(vault_root, vault_root, &mut visited_dirs, &mut out)?;
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

fn scan_dir_recursive(
    root: &Path,
    current: &Path,
    visited: &mut HashSet<PathBuf>,
    out: &mut Vec<(String, ParsedMarkdown)>,
) -> Result<()> {
    if !current.exists() {
        return Ok(());
    }
    let canon = fs::canonicalize(current).unwrap_or_else(|_| current.to_path_buf());
    if !visited.insert(canon) {
        return Ok(());
    }

    for entry in fs::read_dir(current)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || name_str.contains(".tmp.") {
            continue;
        }
        if path.is_dir() {
            scan_dir_recursive(root, &path, visited, out)?;
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
        {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_str = normalize_rel_path(&rel.to_string_lossy());
                if let Ok(raw) = fs::read_to_string(&path) {
                    let parsed = parse_markdown(&rel_str, &raw);
                    out.push((rel_str, parsed));
                }
            }
        }
    }
    Ok(())
}

fn truncate_boot_markdown(content: &str, max_chars: usize, node_id: &str) -> (String, bool, usize) {
    let total_chars = content.chars().count();
    if max_chars == 0 || total_chars <= max_chars {
        return (content.to_string(), false, total_chars);
    }

    let cut_byte = content
        .char_indices()
        .nth(max_chars)
        .map(|(idx, _)| idx)
        .unwrap_or(content.len());

    let min_nl_byte = cut_byte.saturating_mul(4) / 5;
    let slice_end = content[..cut_byte]
        .rfind('\n')
        .filter(|&pos| pos >= min_nl_byte)
        .unwrap_or(cut_byte);

    let slice = &content[..slice_end];
    let shown_chars = slice.chars().count();
    let truncated = format!(
        "{slice}\n\n[... truncated for compact boot context ({shown_chars}/{total_chars} chars). Call read_node(\"{node_id}\") or search_vault(...) for full details.]"
    );
    (truncated, true, total_chars)
}
