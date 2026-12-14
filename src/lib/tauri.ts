import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AiDonePayload,
  AiErrorPayload,
  AiTokenPayload,
  AiToolResultPayload,
  AiToolStartPayload,
  AutoConnectResult,
  ChatInputMessage,
  Frontmatter,
  GraphData,
  InboxItem,
  InboxStatus,
  InboxUpdatedPayload,
  McpBinaryStatus,
  McpClientSnippet,
  McpPermissionMode,
  NodeStatus,
  NodeSummary,
  NodeType,
  OllamaStatus,
  ReadNodeResult,
  SearchResult,
  UiStateSettings,
  VaultInfo,
  VaultNode,
  VaultSettings,
  VaultUpdatedPayload,
} from "../types/synapse";

// ==================== VAULT & NODES ====================

export function getVaultInfo(): Promise<VaultInfo> {
  return invoke<VaultInfo>("get_vault_info");
}

export function switchVault(path: string): Promise<VaultInfo> {
  return invoke<VaultInfo>("switch_vault", { path });
}

export function pickVaultFolder(): Promise<string | null> {
  return invoke<string | null>("pick_vault_folder");
}

export function listNodes(): Promise<NodeSummary[]> {
  return invoke<NodeSummary[]>("list_nodes");
}

export function readNode(
  idOrPath: string,
  includeBacklinks = true,
  depth = 1
): Promise<ReadNodeResult> {
  return invoke<ReadNodeResult>("read_node", {
    id_or_path: idOrPath,
    include_backlinks: includeBacklinks,
    depth,
  });
}

export function saveNodeHuman(
  relativePath: string,
  frontmatter: Frontmatter,
  body: string
): Promise<VaultNode> {
  return invoke<VaultNode>("save_node_human", {
    relative_path: relativePath,
    frontmatter,
    body,
  });
}

export function createNodeHuman(
  relativePath: string,
  title: string,
  nodeType: NodeType
): Promise<VaultNode> {
  return invoke<VaultNode>("create_node_human", {
    relative_path: relativePath,
    title,
    node_type: nodeType,
  });
}

export function renameNodeHuman(
  oldPath: string,
  newPath: string
): Promise<VaultNode> {
  return invoke<VaultNode>("rename_node_human", {
    old_path: oldPath,
    new_path: newPath,
  });
}

export function deleteNodeHuman(relativePath: string): Promise<void> {
  return invoke<void>("delete_node_human", {
    relative_path: relativePath,
  });
}

export function searchVaultCmd(
  query: string,
  nodeType: NodeType | null = null,
  tags: string[] | null = null,
  status: NodeStatus | null = null,
  limit: number | null = 20
): Promise<SearchResult[]> {
  return invoke<SearchResult[]>("search_vault_cmd", {
    query,
    node_type: nodeType,
    tags,
    status,
    limit,
  });
}

// ==================== GRAPH ====================

export function getGraphData(
  centerId: string | null = null,
  depth = 2,
  includeTags = false,
  includeUnresolved = true
): Promise<GraphData> {
  return invoke<GraphData>("get_graph_data", {
    center_id: centerId,
    depth,
    include_tags: includeTags,
    include_unresolved: includeUnresolved,
  });
}

// ==================== SETTINGS ====================

export function getSettings(): Promise<VaultSettings> {
  return invoke<VaultSettings>("get_settings");
}

export function updateSettings(settings: VaultSettings): Promise<VaultSettings> {
  return invoke<VaultSettings>("update_settings", { settings });
}

export function setOllamaEditEnabled(enabled: boolean): Promise<VaultSettings> {
  return invoke<VaultSettings>("set_ollama_edit_enabled", { enabled });
}

export function setMcpPermissionMode(
  mode: McpPermissionMode
): Promise<VaultSettings> {
  return invoke<VaultSettings>("set_mcp_permission_mode", { mode });
}

export function setWallpaperBridgeEnabled(
  enabled: boolean
): Promise<VaultSettings> {
  return invoke<VaultSettings>("set_wallpaper_bridge_enabled", { enabled });
}

export function disableWallpaperBridgeAndQuit(): Promise<void> {
  return invoke<void>("disable_wallpaper_bridge_and_quit");
}

export function updateUiState(
  uiState: UiStateSettings
): Promise<UiStateSettings> {
  return invoke<UiStateSettings>("update_ui_state", { ui_state: uiState });
}

export function checkPathExists(path: string): Promise<boolean> {
  return invoke<boolean>("check_path_exists", { path });
}

// ==================== INBOX ====================

export function listInboxItems(
  status: InboxStatus | null = null
): Promise<InboxItem[]> {
  return invoke<InboxItem[]>("list_inbox_items", { status });
}

export function approveInboxItem(
  inboxId: string,
  editedMarkdown: string | null = null
): Promise<VaultNode> {
  return invoke<VaultNode>("approve_inbox_item", {
    inbox_id: inboxId,
    edited_markdown: editedMarkdown,
  });
}

export function rejectInboxItem(inboxId: string): Promise<void> {
  return invoke<void>("reject_inbox_item", {
    inbox_id: inboxId,
  });
}

// ==================== LOCAL AI ====================

export function checkOllamaStatus(): Promise<OllamaStatus> {
  return invoke<OllamaStatus>("check_ollama_status");
}

export function sendAiMessage(
  messages: ChatInputMessage[],
  activeNodePath: string | null = null,
  mentionedIds: string[] = []
): Promise<string> {
  return invoke<string>("send_ai_message", {
    messages,
    active_node_path: activeNodePath,
    mentioned_ids: mentionedIds,
  });
}

export function abortAiStream(streamId: string): Promise<void> {
  return invoke<void>("abort_ai_stream", {
    stream_id: streamId,
  });
}

export function rebuildEmbeddings(): Promise<number> {
  return invoke<number>("rebuild_embeddings");
}

// ==================== MCP HUB ====================

export function getMcpHubClients(): Promise<McpClientSnippet[]> {
  return invoke<McpClientSnippet[]>("get_mcp_hub_clients");
}

export function autoConnectMcpClient(
  clientId: string
): Promise<AutoConnectResult> {
  return invoke<AutoConnectResult>("auto_connect_mcp_client", {
    client_id: clientId,
  });
}

export function getMcpBinaryStatus(): Promise<McpBinaryStatus> {
  return invoke<McpBinaryStatus>("get_mcp_binary_status");
}

// ==================== TAURI EVENTS ====================

export function onVaultUpdated(
  handler: (payload: VaultUpdatedPayload) => void
): Promise<UnlistenFn> {
  return listen<VaultUpdatedPayload>("vault:updated", (e) => handler(e.payload));
}

export function onInboxUpdated(
  handler: (payload: InboxUpdatedPayload) => void
): Promise<UnlistenFn> {
  return listen<InboxUpdatedPayload>("inbox:updated", (e) => handler(e.payload));
}

export function onAiToken(
  handler: (payload: AiTokenPayload) => void
): Promise<UnlistenFn> {
  return listen<AiTokenPayload>("ai:token", (e) => handler(e.payload));
}

export function onAiToolStart(
  handler: (payload: AiToolStartPayload) => void
): Promise<UnlistenFn> {
  return listen<AiToolStartPayload>("ai:tool_start", (e) => handler(e.payload));
}

export function onAiToolResult(
  handler: (payload: AiToolResultPayload) => void
): Promise<UnlistenFn> {
  return listen<AiToolResultPayload>("ai:tool_result", (e) => handler(e.payload));
}

export function onAiDone(
  handler: (payload: AiDonePayload) => void
): Promise<UnlistenFn> {
  return listen<AiDonePayload>("ai:done", (e) => handler(e.payload));
}

export function onAiError(
  handler: (payload: AiErrorPayload) => void
): Promise<UnlistenFn> {
  return listen<AiErrorPayload>("ai:error", (e) => handler(e.payload));
}

export function onOllamaStatus(
  handler: (payload: OllamaStatus) => void
): Promise<UnlistenFn> {
  return listen<OllamaStatus>("ollama:status", (e) => handler(e.payload));
}
