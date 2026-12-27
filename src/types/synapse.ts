export type NodeType =
  | "core"
  | "instruction"
  | "project"
  | "skill"
  | "conversation"
  | "wiki";

export type NodeStatus = "active" | "draft" | "archived";

export type Priority = "high" | "medium" | "low";

export type Actor = "human" | "mcp" | "ollama";

export type InboxStatus = "pending" | "approved" | "rejected";

export type McpPermissionMode = "allow_write" | "inbox_only" | "read_only";

export type AiProviderKind = "ollama" | "open_ai_compat";

export type EditorViewMode = "edit" | "split" | "preview";

export type RightTab = "ai" | "graph" | "backlinks" | "inbox";

export interface Frontmatter {
  id: string;
  type: NodeType;
  title: string;
  description: string;
  tags: string[];
  status: NodeStatus;
  updated_at: string;
  agent_writable: boolean;
  priority: Priority;
  project_path?: string | null;
  last_modified_by?: Actor | null;
  last_agent_modified_at?: string | null;
}

export interface WikilinkRef {
  raw_target: string;
  resolved_id: string | null;
  alias: string | null;
  is_resolved: boolean;
}

export interface BacklinkInfo {
  source_id: string;
  source_title: string;
  source_path: string;
  source_type: NodeType;
  alias: string | null;
  snippet: string;
}

export interface VaultNode {
  frontmatter: Frontmatter;
  relative_path: string;
  content: string;
  raw_markdown: string;
  content_hash: string;
  outgoing_links: WikilinkRef[];
  backlinks: BacklinkInfo[];
  in_degree: number;
  out_degree: number;
  is_orphan: boolean;
  has_pending_inbox: boolean;
  modified_recently_by_agent: boolean;
}

export interface NodeSummary {
  id: string;
  relative_path: string;
  node_type: NodeType;
  title: string;
  description: string;
  tags: string[];
  status: NodeStatus;
  priority: Priority;
  updated_at: string;
  agent_writable: boolean;
  in_degree: number;
  out_degree: number;
  is_orphan: boolean;
  unresolved_links_count: number;
  has_pending_inbox: boolean;
  last_modified_by: Actor | null;
  last_agent_modified_at: string | null;
  modified_recently_by_agent: boolean;
  linked_node_ids: string[];
  project_path?: string | null;
  project_path_exists?: boolean | null;
}

export interface GraphNode {
  id: string;
  label: string;
  node_type: NodeType;
  relative_path: string | null;
  tags: string[];
  status: NodeStatus | null;
  priority: Priority | null;
  agent_writable: boolean;
  in_degree: number;
  out_degree: number;
  is_orphan: boolean;
  is_unresolved: boolean;
  is_tag_node: boolean;
  has_pending_inbox: boolean;
  modified_recently_by_agent: boolean;
}

export interface GraphEdge {
  source: string;
  target: string;
  alias: string | null;
  is_resolved: boolean;
  is_tag_edge: boolean;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface InboxItem {
  id: string;
  target_path: string;
  target_node_id: string;
  proposed_frontmatter: Frontmatter;
  proposed_content: string;
  base_content: string;
  unified_diff: string;
  reason: string;
  source_agent: Actor;
  status: InboxStatus;
  created_at: string;
  resolved_at: string | null;
}

export interface AiProviderConfig {
  provider: AiProviderKind;
  base_url: string;
  model: string;
  api_key: string | null;
  temperature: number;
  inject_core_context: boolean;
  inject_active_file: boolean;
  embeddings_enabled: boolean;
  embedding_model: string;
}

export type ThemePresetId =
  | "obsidian-dark"
  | "midnight"
  | "nord"
  | "dracula"
  | "light";

export type UiDensity = "comfortable" | "compact";

export interface AppearanceSettings {
  theme_preset: ThemePresetId | string;
  accent_color: string;
  editor_font_size: number;
  ui_density: UiDensity | string;
  graph_node_colors: Record<string, string>;
}

export interface NotificationSettings {
  show_ai_modified_indicators: boolean;
  show_mcp_sync_badge: boolean;
  show_inbox_pulse_ring: boolean;
}

export interface GraphSettings {
  show_orphans: boolean;
  show_unresolved: boolean;
  show_tags: boolean;
  visible_types: Record<string, boolean>;
  show_arrows: boolean;
  show_cluster_halos: boolean;
  text_fade_threshold: number;
  node_size: number;
  link_thickness: number;
  center_force: number;
  repel_force: number;
  link_force: number;
  link_distance: number;
  cluster_force: number;
  local_depth: number;
}

export interface UiStateSettings {
  editor_view_mode: EditorViewMode;
  editor_props_expanded: boolean;
  right_tab: RightTab;
  collapsed_sections: Record<string, boolean>;
  collapsed_projects: Record<string, boolean>;
  last_active_node_path: string | null;
}

export interface VaultSettings {
  vault_name: string;
  ollama_edit_enabled: boolean;
  mcp_permission_mode: McpPermissionMode;
  ai: AiProviderConfig;
  recent_vaults: string[];
  appearance: AppearanceSettings;
  notifications: NotificationSettings;
  graph: GraphSettings;
  wallpaper_bridge_enabled: boolean;
  ui_state: UiStateSettings;
}

export type UpsertResult =
  | {
      status: "saved";
      node_id: string;
      relative_path: string;
      updated_at: string;
    }
  | {
      status: "pending_approval";
      inbox_id: string;
      target_path: string;
      node_id: string;
      reason: string;
    };

export interface SearchResult {
  id: string;
  relative_path: string;
  node_type: NodeType;
  title: string;
  description: string;
  tags: string[];
  status: NodeStatus;
  priority: Priority;
  score: number;
  snippet: string;
}

export interface BootContext {
  vault_path: string;
  vault_name: string;
  brain: VaultNode | null;
  philosophy: VaultNode | null;
  active_projects: NodeSummary[];
  skills_catalog: NodeSummary[];
  pending_inbox_count: number;
  mcp_permission_mode: McpPermissionMode;
  ollama_edit_enabled: boolean;
  compact_mode?: boolean;
  brain_truncated?: boolean;
  brain_total_chars?: number;
  philosophy_truncated?: boolean;
  philosophy_total_chars?: number;
  total_active_projects?: number;
  total_skills?: number;
}

export interface ReadNodeResult {
  node: VaultNode;
  neighborhood: NodeSummary[];
}

export interface VaultInfo {
  path: string;
  name: string;
  settings: VaultSettings;
  node_count: number;
  pending_inbox_count: number;
}

export interface OllamaStatus {
  online: boolean;
  base_url: string;
  models: string[];
  error: string | null;
}

export interface ChatInputMessage {
  role: string;
  content: string;
}

export interface ToolCallEvent {
  id: string;
  name: string;
  arguments: unknown;
  summary: string | null;
  result: unknown | null;
  status: string;
  permission_denied: boolean;
}

export interface McpClientSnippet {
  client_id: string;
  display_name: string;
  transport: string;
  config_path: string | null;
  detected: boolean;
  already_configured: boolean;
  auto_connect_supported: boolean;
  snippet: string;
  instructions: string;
}

export interface AutoConnectResult {
  client_id: string;
  success: boolean;
  config_path: string;
  backup_path: string | null;
  message: string;
}

export interface McpBinaryStatus {
  available: boolean;
  executable_path: string;
}

export interface VaultUpdatedPayload {
  reason: string;
}

export interface InboxUpdatedPayload {
  pending_count: number;
}

export interface AiTokenPayload {
  stream_id: string;
  delta: string;
}

export interface AiToolStartPayload {
  stream_id: string;
  call_id: string;
  name: string;
  arguments: unknown;
}

export interface AiToolResultPayload {
  stream_id: string;
  call_id: string;
  name: string;
  summary: string;
  result: unknown;
  status: string;
  permission_denied: boolean;
}

export interface AiDonePayload {
  stream_id: string;
  final_text: string;
}

export interface AiErrorPayload {
  stream_id: string;
  error: string;
}
