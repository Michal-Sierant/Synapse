use std::collections::HashMap;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum SynapseError {
    #[error("Permission denied: {0}")]
    PermissionDenied(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Invalid path: {0}")]
    InvalidPath(String),

    #[error("Validation error: {0}")]
    Validation(String),

    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Serialization error: {0}")]
    SerdeJson(#[from] serde_json::Error),

    #[error("AI provider error: {0}")]
    AiProvider(String),

    #[error("{0}")]
    Other(#[from] anyhow::Error),
}

pub type Result<T> = std::result::Result<T, SynapseError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum NodeType {
    Core,
    Instruction,
    Project,
    Skill,
    Conversation,
    #[default]
    Wiki,
}

impl NodeType {
    pub fn as_str(&self) -> &'static str {
        match self {
            NodeType::Core => "core",
            NodeType::Instruction => "instruction",
            NodeType::Project => "project",
            NodeType::Skill => "skill",
            NodeType::Conversation => "conversation",
            NodeType::Wiki => "wiki",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_lowercase().as_str() {
            "core" => NodeType::Core,
            "instruction" | "instructions" => NodeType::Instruction,
            "project" | "projects" => NodeType::Project,
            "skill" | "skills" => NodeType::Skill,
            "conversation" | "conversations" => NodeType::Conversation,
            "wiki" => NodeType::Wiki,
            _ => NodeType::Wiki,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum NodeStatus {
    #[default]
    Active,
    Draft,
    Archived,
}

impl NodeStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            NodeStatus::Active => "active",
            NodeStatus::Draft => "draft",
            NodeStatus::Archived => "archived",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_lowercase().as_str() {
            "active" => NodeStatus::Active,
            "draft" => NodeStatus::Draft,
            "archived" => NodeStatus::Archived,
            _ => NodeStatus::Active,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    High,
    #[default]
    Medium,
    Low,
}

impl Priority {
    pub fn as_str(&self) -> &'static str {
        match self {
            Priority::High => "high",
            Priority::Medium => "medium",
            Priority::Low => "low",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_lowercase().as_str() {
            "high" => Priority::High,
            "medium" => Priority::Medium,
            "low" => Priority::Low,
            _ => Priority::Medium,
        }
    }

    pub fn search_boost(&self) -> f64 {
        match self {
            Priority::High => 0.35,
            Priority::Medium => 0.15,
            Priority::Low => 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Actor {
    Human,
    Mcp,
    Ollama,
}

impl Actor {
    pub fn as_str(&self) -> &'static str {
        match self {
            Actor::Human => "human",
            Actor::Mcp => "mcp",
            Actor::Ollama => "ollama",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_lowercase().as_str() {
            "mcp" => Actor::Mcp,
            "ollama" => Actor::Ollama,
            _ => Actor::Human,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum InboxStatus {
    #[default]
    Pending,
    Approved,
    Rejected,
}

impl InboxStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            InboxStatus::Pending => "pending",
            InboxStatus::Approved => "approved",
            InboxStatus::Rejected => "rejected",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_lowercase().as_str() {
            "approved" => InboxStatus::Approved,
            "rejected" => InboxStatus::Rejected,
            _ => InboxStatus::Pending,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum McpPermissionMode {
    #[default]
    AllowWrite,
    InboxOnly,
    ReadOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AiProviderKind {
    #[default]
    Ollama,
    OpenAiCompat,
}

fn default_true() -> bool {
    true
}

fn today_ymd() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Frontmatter {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: NodeType,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub status: NodeStatus,
    pub updated_at: String,
    #[serde(default = "default_true")]
    pub agent_writable: bool,
    pub priority: Priority,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_modified_by: Option<Actor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_agent_modified_at: Option<String>,
}

impl Default for Frontmatter {
    fn default() -> Self {
        Self {
            id: String::new(),
            node_type: NodeType::Wiki,
            title: String::new(),
            description: String::new(),
            tags: Vec::new(),
            status: NodeStatus::Active,
            updated_at: today_ymd(),
            agent_writable: true,
            priority: Priority::Medium,
            project_path: None,
            last_modified_by: None,
            last_agent_modified_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WikilinkRef {
    pub raw_target: String,
    pub resolved_id: Option<String>,
    pub alias: Option<String>,
    pub is_resolved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BacklinkInfo {
    pub source_id: String,
    pub source_title: String,
    pub source_path: String,
    pub source_type: NodeType,
    pub alias: Option<String>,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VaultNode {
    pub frontmatter: Frontmatter,
    pub relative_path: String,
    pub content: String,
    pub raw_markdown: String,
    pub content_hash: String,
    pub outgoing_links: Vec<WikilinkRef>,
    pub backlinks: Vec<BacklinkInfo>,
    pub in_degree: usize,
    pub out_degree: usize,
    pub is_orphan: bool,
    pub has_pending_inbox: bool,
    pub modified_recently_by_agent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct NodeSummary {
    pub id: String,
    pub relative_path: String,
    pub node_type: NodeType,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub status: NodeStatus,
    pub priority: Priority,
    pub updated_at: String,
    pub agent_writable: bool,
    pub in_degree: usize,
    pub out_degree: usize,
    pub is_orphan: bool,
    pub unresolved_links_count: usize,
    pub has_pending_inbox: bool,
    pub last_modified_by: Option<Actor>,
    pub last_agent_modified_at: Option<String>,
    pub modified_recently_by_agent: bool,
    pub linked_node_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_path_exists: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub node_type: NodeType,
    pub relative_path: Option<String>,
    pub tags: Vec<String>,
    pub status: Option<NodeStatus>,
    pub priority: Option<Priority>,
    pub agent_writable: bool,
    pub in_degree: usize,
    pub out_degree: usize,
    pub is_orphan: bool,
    pub is_unresolved: bool,
    pub is_tag_node: bool,
    pub has_pending_inbox: bool,
    pub modified_recently_by_agent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub alias: Option<String>,
    pub is_resolved: bool,
    pub is_tag_edge: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct InboxItem {
    pub id: String,
    pub target_path: String,
    pub target_node_id: String,
    pub proposed_frontmatter: Frontmatter,
    pub proposed_content: String,
    pub base_content: String,
    pub unified_diff: String,
    pub reason: String,
    pub source_agent: Actor,
    pub status: InboxStatus,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct AiProviderConfig {
    pub provider: AiProviderKind,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub temperature: f32,
    pub inject_core_context: bool,
    pub inject_active_file: bool,
    pub embeddings_enabled: bool,
    pub embedding_model: String,
}

impl Default for AiProviderConfig {
    fn default() -> Self {
        Self {
            provider: AiProviderKind::Ollama,
            base_url: "http://127.0.0.1:11434".to_string(),
            model: "qwen2.5:7b".to_string(),
            api_key: None,
            temperature: 0.3,
            inject_core_context: true,
            inject_active_file: true,
            embeddings_enabled: false,
            embedding_model: "nomic-embed-text".to_string(),
        }
    }
}

fn default_graph_node_colors() -> HashMap<String, String> {
    HashMap::from([
        ("core".to_string(), "#f59e0b".to_string()),
        ("project".to_string(), "#3b82f6".to_string()),
        ("skill".to_string(), "#10b981".to_string()),
        ("instruction".to_string(), "#06b6d4".to_string()),
        ("conversation".to_string(), "#8b5cf6".to_string()),
        ("wiki".to_string(), "#94a3b8".to_string()),
    ])
}

fn default_visible_types() -> HashMap<String, bool> {
    HashMap::from([
        ("core".to_string(), true),
        ("project".to_string(), true),
        ("skill".to_string(), true),
        ("instruction".to_string(), true),
        ("conversation".to_string(), true),
        ("wiki".to_string(), true),
    ])
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct AppearanceSettings {
    pub theme_preset: String,
    pub accent_color: String,
    pub editor_font_size: u16,
    pub ui_density: String,
    pub graph_node_colors: HashMap<String, String>,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme_preset: "obsidian-dark".to_string(),
            accent_color: "#f59e0b".to_string(),
            editor_font_size: 14,
            ui_density: "comfortable".to_string(),
            graph_node_colors: default_graph_node_colors(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct NotificationSettings {
    pub show_ai_modified_indicators: bool,
    pub show_mcp_sync_badge: bool,
    pub show_inbox_pulse_ring: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            show_ai_modified_indicators: true,
            show_mcp_sync_badge: true,
            show_inbox_pulse_ring: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct GraphSettings {
    pub show_orphans: bool,
    pub show_unresolved: bool,
    pub show_tags: bool,
    pub visible_types: HashMap<String, bool>,
    pub show_arrows: bool,
    pub show_cluster_halos: bool,
    pub text_fade_threshold: f64,
    pub node_size: f64,
    pub link_thickness: f64,
    pub center_force: f64,
    pub repel_force: f64,
    pub link_force: f64,
    pub link_distance: f64,
    pub cluster_force: f64,
    pub local_depth: u8,
}

impl Default for GraphSettings {
    fn default() -> Self {
        Self {
            show_orphans: true,
            show_unresolved: true,
            show_tags: false,
            visible_types: default_visible_types(),
            show_arrows: false,
            show_cluster_halos: true,
            text_fade_threshold: 0.75,
            node_size: 1.0,
            link_thickness: 1.0,
            center_force: 0.08,
            repel_force: 280.0,
            link_force: 0.55,
            link_distance: 95.0,
            cluster_force: 0.38,
            local_depth: 2,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct UiStateSettings {
    pub editor_view_mode: String,
    pub editor_props_expanded: bool,
    pub right_tab: String,
    pub collapsed_sections: HashMap<String, bool>,
    pub collapsed_projects: HashMap<String, bool>,
    pub last_active_node_path: Option<String>,
}

impl Default for UiStateSettings {
    fn default() -> Self {
        Self {
            editor_view_mode: "split".to_string(),
            editor_props_expanded: true,
            right_tab: "ai".to_string(),
            collapsed_sections: HashMap::new(),
            collapsed_projects: HashMap::new(),
            last_active_node_path: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct VaultSettings {
    pub vault_name: String,
    pub ollama_edit_enabled: bool,
    pub mcp_permission_mode: McpPermissionMode,
    pub ai: AiProviderConfig,
    pub recent_vaults: Vec<String>,
    pub appearance: AppearanceSettings,
    pub notifications: NotificationSettings,
    pub graph: GraphSettings,
    #[serde(default)]
    pub wallpaper_bridge_enabled: bool,
    #[serde(default)]
    pub ui_state: UiStateSettings,
}

impl Default for VaultSettings {
    fn default() -> Self {
        Self {
            vault_name: "Synapse Vault".to_string(),
            ollama_edit_enabled: false,
            mcp_permission_mode: McpPermissionMode::AllowWrite,
            ai: AiProviderConfig::default(),
            recent_vaults: Vec::new(),
            appearance: AppearanceSettings::default(),
            notifications: NotificationSettings::default(),
            graph: GraphSettings::default(),
            wallpaper_bridge_enabled: false,
            ui_state: UiStateSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UpsertResult {
    Saved {
        node_id: String,
        relative_path: String,
        updated_at: String,
    },
    PendingApproval {
        inbox_id: String,
        target_path: String,
        node_id: String,
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SearchResult {
    pub id: String,
    pub relative_path: String,
    pub node_type: NodeType,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub status: NodeStatus,
    pub priority: Priority,
    pub score: f64,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BootContextOptions {
    pub full: bool,
    pub include_backlinks: bool,
    pub max_brain_chars: usize,
    pub max_philosophy_chars: usize,
    pub max_projects: usize,
    pub max_skills: usize,
}

impl Default for BootContextOptions {
    fn default() -> Self {
        Self {
            full: false,
            include_backlinks: false,
            max_brain_chars: 4000,
            max_philosophy_chars: 4000,
            max_projects: 20,
            max_skills: 30,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BootContext {
    pub vault_path: String,
    pub vault_name: String,
    pub brain: Option<VaultNode>,
    pub philosophy: Option<VaultNode>,
    pub active_projects: Vec<NodeSummary>,
    pub skills_catalog: Vec<NodeSummary>,
    pub pending_inbox_count: usize,
    pub mcp_permission_mode: McpPermissionMode,
    pub ollama_edit_enabled: bool,
    #[serde(default)]
    pub compact_mode: bool,
    #[serde(default)]
    pub brain_truncated: bool,
    #[serde(default)]
    pub brain_total_chars: usize,
    #[serde(default)]
    pub philosophy_truncated: bool,
    #[serde(default)]
    pub philosophy_total_chars: usize,
    #[serde(default)]
    pub total_active_projects: usize,
    #[serde(default)]
    pub total_skills: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReadNodeResult {
    pub node: VaultNode,
    pub neighborhood: Vec<NodeSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VaultInfo {
    pub path: String,
    pub name: String,
    pub settings: VaultSettings,
    pub node_count: usize,
    pub pending_inbox_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct OllamaStatus {
    pub online: bool,
    pub base_url: String,
    pub models: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChatInputMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToolCallEvent {
    pub id: String,
    pub name: String,
    pub arguments: serde_json::Value,
    pub summary: Option<String>,
    pub result: Option<serde_json::Value>,
    pub status: String,
    pub permission_denied: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct McpClientSnippet {
    pub client_id: String,
    pub display_name: String,
    pub transport: String,
    pub config_path: Option<String>,
    pub detected: bool,
    pub already_configured: bool,
    pub auto_connect_supported: bool,
    pub snippet: String,
    pub instructions: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AutoConnectResult {
    pub client_id: String,
    pub success: bool,
    pub config_path: String,
    pub backup_path: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct McpBinaryStatus {
    pub available: bool,
    pub executable_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WallpaperGraphSnapshot {
    pub vault_name: String,
    pub vault_path: String,
    pub generated_at: String,
    pub source: String,
    pub reason: String,
    pub changed_node_ids: Vec<String>,
    pub pending_inbox_count: usize,
    pub graph: GraphData,
    pub appearance: AppearanceSettings,
    pub graph_settings: GraphSettings,
    #[serde(default)]
    pub wallpaper_config: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default)]
pub struct UpsertPatch {
    pub title: String,
    pub node_type: Option<NodeType>,
    pub description: Option<String>,
    pub tags: Option<Vec<String>>,
    pub status: Option<NodeStatus>,
    pub priority: Option<Priority>,
    pub agent_writable: Option<bool>,
    pub project_path: Option<String>,
}
