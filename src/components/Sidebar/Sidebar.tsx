import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Cpu,
  Edit3,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GitFork,
  Lock,
  MessageSquare,
  Network,
  Plug,
  Plus,
  Search,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  McpBinaryStatus,
  McpPermissionMode,
  NodeSummary,
  NodeType,
  OllamaStatus,
  VaultInfo,
} from "../../types/synapse";

export interface SidebarProps {
  vaultInfo: VaultInfo | null;
  nodes: NodeSummary[];
  activeNodePath: string | null;
  ollamaStatus: OllamaStatus;
  mcpBinaryStatus: McpBinaryStatus;
  showAiModifiedIndicators?: boolean;
  onSelectNode: (relativePath: string, openInSplit?: boolean) => void;
  onCreateNode: (
    relativePath: string,
    title: string,
    nodeType: NodeType
  ) => Promise<void>;
  onCreateLinkedChat: (
    projectId: string,
    relativePath: string,
    title: string
  ) => Promise<void>;
  onRenameNode: (oldPath: string, newPath: string) => Promise<void>;
  onDeleteNode: (relativePath: string) => Promise<void>;
  onSwitchVault: (path: string) => Promise<void>;
  onPickVaultFolder: () => Promise<void>;
  onOpenQuickSwitcher: () => void;
  onToggleGlobalGraph: () => void;
  onOpenMcpHub: () => void;
  onOpenOllamaSettings: () => void;
  onCycleMcpPermissionMode: (mode: McpPermissionMode) => Promise<void>;
  collapsedSections?: Record<string, boolean>;
  collapsedProjects?: Record<string, boolean>;
  onCollapsedSectionsChange?: (next: Record<string, boolean>) => void;
  onCollapsedProjectsChange?: (next: Record<string, boolean>) => void;
}

interface AgentCategory {
  key: "skills" | "instructions" | "wiki";
  label: string;
  folderPrefix: string;
  nodeType: NodeType;
  accentClass: string;
}

const AGENT_CATEGORIES: AgentCategory[] = [
  {
    key: "skills",
    label: "/skills",
    folderPrefix: "skills/",
    nodeType: "skill",
    accentClass: "text-emerald-400",
  },
  {
    key: "instructions",
    label: "/instructions",
    folderPrefix: "instructions/",
    nodeType: "instruction",
    accentClass: "text-cyan-400",
  },
  {
    key: "wiki",
    label: "/wiki",
    folderPrefix: "wiki/",
    nodeType: "wiki",
    accentClass: "text-[color:var(--text-secondary)]",
  },
];

type CreateTarget =
  | { kind: "folder"; key: string; folderPrefix: string; nodeType: NodeType; placeholder: string }
  | { kind: "linked-chat"; projectId: string; projectTitle: string };

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "untitled-note";
}

function compareDesc(a: string, b: string): number {
  if (b > a) return 1;
  if (b < a) return -1;
  return 0;
}

function compareConversationsNewestFirst(a: NodeSummary, b: NodeSummary): number {
  const upd = compareDesc(a.updated_at || "", b.updated_at || "");
  if (upd !== 0) return upd;
  const agent = compareDesc(
    a.last_agent_modified_at || "",
    b.last_agent_modified_at || ""
  );
  if (agent !== 0) return agent;
  return compareDesc(a.relative_path, b.relative_path);
}

function mcpModeBadge(mode: McpPermissionMode): {
  label: string;
  classes: string;
  next: McpPermissionMode;
} {
  switch (mode) {
    case "allow_write":
      return {
        label: "MCP: Allow Write",
        classes: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
        next: "inbox_only",
      };
    case "inbox_only":
      return {
        label: "MCP: Inbox Only",
        classes: "bg-amber-500/15 text-amber-300 border-amber-500/30",
        next: "read_only",
      };
    case "read_only":
      return {
        label: "MCP: Read-Only",
        classes: "bg-rose-500/15 text-rose-300 border-rose-500/30",
        next: "allow_write",
      };
  }
}

export const Sidebar: React.FC<SidebarProps> = ({
  vaultInfo,
  nodes,
  activeNodePath,
  ollamaStatus,
  mcpBinaryStatus,
  showAiModifiedIndicators = true,
  onSelectNode,
  onCreateNode,
  onCreateLinkedChat,
  onRenameNode,
  onDeleteNode,
  onSwitchVault,
  onPickVaultFolder,
  onOpenQuickSwitcher,
  onToggleGlobalGraph,
  onOpenMcpHub,
  onOpenOllamaSettings,
  onCycleMcpPermissionMode,
  collapsedSections: controlledCollapsedSections,
  collapsedProjects: controlledCollapsedProjects,
  onCollapsedSectionsChange,
  onCollapsedProjectsChange,
}) => {
  const [vaultDropdownOpen, setVaultDropdownOpen] = useState(false);
  const [localCollapsedSections, setLocalCollapsedSections] = useState<Record<string, boolean>>({});
  const [localCollapsedProjects, setLocalCollapsedProjects] = useState<Record<string, boolean>>({});
  const collapsedSections = controlledCollapsedSections ?? localCollapsedSections;
  const collapsedProjects = controlledCollapsedProjects ?? localCollapsedProjects;
  const [createTarget, setCreateTarget] = useState<CreateTarget | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const {
    coreNodes,
    projectGroups,
    unlinkedChats,
    agentBuckets,
    otherNodes,
    workspaceRefCounts,
  } = useMemo(() => {
    const core: NodeSummary[] = [];
    const projects: NodeSummary[] = [];
    const conversations: NodeSummary[] = [];
    const skills: NodeSummary[] = [];
    const instructions: NodeSummary[] = [];
    const wiki: NodeSummary[] = [];
    const other: NodeSummary[] = [];

    // Strict single-pass mutually exclusive bucketing
    for (const node of nodes) {
      const rel = node.relative_path.toLowerCase();
      if (
        node.node_type === "core" ||
        rel === "brain.md" ||
        rel === "philosophy.md"
      ) {
        core.push(node);
      } else if (node.node_type === "project" || rel.startsWith("projects/")) {
        projects.push(node);
      } else if (
        node.node_type === "conversation" ||
        rel.startsWith("conversations/")
      ) {
        conversations.push(node);
      } else if (node.node_type === "skill" || rel.startsWith("skills/")) {
        skills.push(node);
      } else if (
        node.node_type === "instruction" ||
        rel.startsWith("instructions/")
      ) {
        instructions.push(node);
      } else if (node.node_type === "wiki" || rel.startsWith("wiki/")) {
        wiki.push(node);
      } else {
        other.push(node);
      }
    }

    // Core: brain.md before philosophy.md, then title
    core.sort((a, b) => {
      const aRel = a.relative_path.toLowerCase();
      const bRel = b.relative_path.toLowerCase();
      if (aRel === "brain.md") return -1;
      if (bRel === "brain.md") return 1;
      if (aRel === "philosophy.md") return -1;
      if (bRel === "philosophy.md") return 1;
      return a.title.localeCompare(b.title);
    });

    projects.sort((a, b) => a.title.localeCompare(b.title));

    // Bidirectional Project-Chat Grouping
    const matchedChatPaths = new Set<string>();
    const groups = projects.map((project) => {
      const pIdLower = project.id.toLowerCase();
      const pLinkedSet = new Set(
        (project.linked_node_ids ?? []).map((id) => id.toLowerCase())
      );

      const linkedChats = conversations
        .filter((chat) => {
          const cIdLower = chat.id.toLowerCase();
          const chatLinksToProject = (chat.linked_node_ids ?? []).some(
            (id) => id.toLowerCase() === pIdLower
          );
          const projectLinksToChat = pLinkedSet.has(cIdLower);
          return chatLinksToProject || projectLinksToChat;
        })
        .sort(compareConversationsNewestFirst);

      for (const chat of linkedChats) {
        matchedChatPaths.add(chat.relative_path);
      }

      return { project, linkedChats };
    });

    const unlinked = conversations
      .filter((c) => !matchedChatPaths.has(c.relative_path))
      .sort(compareConversationsNewestFirst);

    // Distinct project + conversation references per target node ID (case-insensitive)
    const refCounts = new Map<string, number>();
    for (const wn of [...projects, ...conversations]) {
      const uniqueTargets = new Set(
        (wn.linked_node_ids ?? []).map((id) => id.toLowerCase())
      );
      for (const targetId of uniqueTargets) {
        refCounts.set(targetId, (refCounts.get(targetId) ?? 0) + 1);
      }
    }

    return {
      coreNodes: core,
      projectGroups: groups,
      unlinkedChats: unlinked,
      agentBuckets: {
        skills,
        instructions,
        wiki,
      },
      otherNodes: other,
      workspaceRefCounts: refCounts,
    };
  }, [nodes]);

  const updateCollapsedSections = (
    updater: (prev: Record<string, boolean>) => Record<string, boolean>
  ) => {
    const next = updater(collapsedSections);
    if (onCollapsedSectionsChange) {
      onCollapsedSectionsChange(next);
    } else {
      setLocalCollapsedSections(next);
    }
  };

  const updateCollapsedProjects = (
    updater: (prev: Record<string, boolean>) => Record<string, boolean>
  ) => {
    const next = updater(collapsedProjects);
    if (onCollapsedProjectsChange) {
      onCollapsedProjectsChange(next);
    } else {
      setLocalCollapsedProjects(next);
    }
  };

  const toggleSection = (key: string) => {
    updateCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleProject = (projectId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    updateCollapsedProjects((prev) => ({
      ...prev,
      [projectId]: !prev[projectId],
    }));
  };

  const handleStartFolderCreate = (
    key: string,
    folderPrefix: string,
    nodeType: NodeType,
    placeholder: string,
    e: React.MouseEvent
  ) => {
    e.stopPropagation();
    updateCollapsedSections((prev) => ({ ...prev, [key]: false }));
    setCreateTarget({
      kind: "folder",
      key,
      folderPrefix,
      nodeType,
      placeholder,
    });
    setNewTitle("");
  };

  const handleStartCreateLinkedChat = (
    project: NodeSummary,
    e: React.MouseEvent
  ) => {
    e.stopPropagation();
    updateCollapsedSections((prev) => ({ ...prev, projects: false }));
    updateCollapsedProjects((prev) => ({ ...prev, [project.id]: false }));
    setCreateTarget({
      kind: "linked-chat",
      projectId: project.id,
      projectTitle: project.title,
    });
    setNewTitle("");
  };

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!createTarget || !title || busyAction) return;
    setBusyAction(true);
    try {
      const slug = slugifyTitle(title);
      if (createTarget.kind === "linked-chat") {
        const datePrefix = new Date().toISOString().slice(0, 10);
        const relPath = `conversations/${datePrefix}-${slug}.md`;
        await onCreateLinkedChat(createTarget.projectId, relPath, title);
      } else {
        const prefix =
          createTarget.nodeType === "conversation"
            ? `${new Date().toISOString().slice(0, 10)}-`
            : "";
        const relPath = `${createTarget.folderPrefix}${prefix}${slug}.md`;
        await onCreateNode(relPath, title, createTarget.nodeType);
      }
      setCreateTarget(null);
      setNewTitle("");
    } finally {
      setBusyAction(false);
    }
  };

  const handleStartRename = (
    rowKey: string,
    node: NodeSummary,
    e: React.MouseEvent
  ) => {
    e.stopPropagation();
    setRenamingKey(rowKey);
    setRenameValue(node.relative_path);
    setConfirmDeleteKey(null);
  };

  const handleSubmitRename = async (e: React.FormEvent, oldPath: string) => {
    e.preventDefault();
    const target = renameValue.trim();
    if (!target || target === oldPath || busyAction) {
      setRenamingKey(null);
      return;
    }
    setBusyAction(true);
    try {
      await onRenameNode(oldPath, target);
      setRenamingKey(null);
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDelete = async (relPath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (busyAction) return;
    setBusyAction(true);
    try {
      await onDeleteNode(relPath);
      setConfirmDeleteKey(null);
    } finally {
      setBusyAction(false);
    }
  };

  const renderNodeIndicators = (
    node: NodeSummary,
    options?: {
      workspaceRefCount?: number;
      showOrphan?: boolean;
    }
  ) => {
    const refCount = options?.workspaceRefCount ?? 0;
    const showOrphan = options?.showOrphan ?? true;

    return (
      <div className="flex items-center gap-1 shrink-0">
        {showAiModifiedIndicators && node.modified_recently_by_agent && (
          <span
            className="w-2 h-2 rounded-full bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.85)]"
            title="Modified by AI within last 24h"
          />
        )}
        {node.has_pending_inbox && (
          <span
            className="w-2 h-2 rounded-full bg-amber-400 animate-pulse"
            title="Pending Agent Inbox proposal"
          />
        )}
        {!node.agent_writable && (
          <span title="Protected (agent_writable: false)">
            <Lock className="w-3 h-3 text-amber-400/90" />
          </span>
        )}
        {refCount > 0 && (
          <span
            className="px-1.5 py-0.2 rounded-full bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[10px] text-[color:var(--text-secondary)] font-medium leading-tight"
            title={`${refCount} project/chat reference(s) · ${node.in_degree} total backlink(s)`}
          >
            {refCount}
          </span>
        )}
        {node.unresolved_links_count > 0 && (
          <span
            className="inline-flex items-center gap-0.5 text-[10px] text-rose-400"
            title={`${node.unresolved_links_count} broken/unresolved [[wikilink(s)]]`}
          >
            <AlertTriangle className="w-3 h-3" />
            {node.unresolved_links_count}
          </span>
        )}
        {showOrphan && node.is_orphan && (
          <span
            className="inline-flex items-center text-[color:var(--text-muted)]"
            title="Orphan node (0 resolved links)"
          >
            <GitFork className="w-3 h-3 opacity-75" />
          </span>
        )}
      </div>
    );
  };

  const renderHoverActions = (rowKey: string, node: NodeSummary) => {
    const isConfirmDelete = confirmDeleteKey === rowKey;
    return (
      <div className="hidden group-hover:flex items-center gap-0.5 ml-0.5 shrink-0">
        {isConfirmDelete ? (
          <>
            <button
              type="button"
              onClick={(e) => handleConfirmDelete(node.relative_path, e)}
              className="px-1 py-0.5 rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 text-[10px]"
              title="Confirm delete"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDeleteKey(null);
              }}
              className="p-0.5 text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
              title="Cancel delete"
            >
              <X className="w-3 h-3" />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={(e) => handleStartRename(rowKey, node, e)}
              className="p-0.5 text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)] rounded"
              title="Rename file"
            >
              <Edit3 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDeleteKey(rowKey);
              }}
              className="p-0.5 text-[color:var(--text-muted)] hover:text-rose-400 rounded"
              title="Delete file"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </>
        )}
      </div>
    );
  };

  const renderNodeRow = (
    node: NodeSummary,
    options?: {
      rowKey?: string;
      isCore?: boolean;
      isConversation?: boolean;
      workspaceRefCount?: number;
      indentClass?: string;
    }
  ) => {
    const rowKey = options?.rowKey ?? node.relative_path;
    const isCore = options?.isCore ?? false;
    const isConversation = options?.isConversation ?? false;
    const isActive = activeNodePath === node.relative_path;
    const isRenaming = renamingKey === rowKey;

    if (isRenaming) {
      return (
        <form
          key={rowKey}
          onSubmit={(e) => handleSubmitRename(e, node.relative_path)}
          className={`flex items-center gap-1 px-2 py-1 ${options?.indentClass ?? ""}`}
        >
          <input
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setRenamingKey(null);
            }}
            className="flex-1 min-w-0 bg-[var(--bg-primary)] border border-amber-500/50 rounded px-1.5 py-0.5 text-xs text-[color:var(--text-primary)] focus:outline-none"
          />
          <button
            type="submit"
            className="p-0.5 text-emerald-400 hover:text-emerald-300"
            title="Confirm rename"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setRenamingKey(null)}
            className="p-0.5 text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            title="Cancel"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </form>
      );
    }

    return (
      <div
        key={rowKey}
        onClick={(e) => onSelectNode(node.relative_path, e.shiftKey)}
        className={`group flex items-center gap-2 px-2.5 py-1.5 rounded-md cursor-pointer text-xs transition-colors select-none ${
          options?.indentClass ?? ""
        } ${
          isActive
            ? isCore
              ? "bg-[var(--accent-soft)] text-[color:var(--accent)] border border-[color:var(--accent-border)]"
              : "bg-[var(--bg-elevated)] text-[color:var(--text-primary)] border border-[color:var(--border-subtle)]"
            : isCore
            ? "text-[color:var(--text-primary)] hover:bg-[var(--accent-soft)] border border-transparent"
            : "text-[color:var(--text-secondary)] hover:bg-[var(--bg-elevated)] border border-transparent"
        }`}
        title={`${node.title} (${node.relative_path}) — Shift+Click to open split preview`}
      >
        {isCore ? (
          node.agent_writable ? (
            <Sparkles className="w-3.5 h-3.5 shrink-0 text-amber-400" />
          ) : (
            <Shield className="w-3.5 h-3.5 shrink-0 text-amber-400" />
          )
        ) : isConversation ? (
          <MessageSquare
            className={`w-3 h-3 shrink-0 ${
              isActive ? "text-violet-300" : "text-violet-400/75"
            }`}
          />
        ) : (
          <CircleDot
            className={`w-2.5 h-2.5 shrink-0 ${
              isActive ? "text-amber-400" : "text-slate-500"
            }`}
          />
        )}

        <span className="truncate flex-1 font-medium">{node.title}</span>

        {renderNodeIndicators(node, {
          workspaceRefCount: options?.workspaceRefCount,
          showOrphan: !isConversation,
        })}

        {!isCore && renderHoverActions(rowKey, node)}
      </div>
    );
  };

  const renderInlineCreateForm = (placeholder: string, indentClass = "px-2") => (
    <form
      onSubmit={handleSubmitCreate}
      className={`mt-1 mb-1.5 flex items-center gap-1 ${indentClass}`}
    >
        <input
          autoFocus
          placeholder={placeholder}
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setCreateTarget(null);
          }}
          className="flex-1 min-w-0 bg-[var(--bg-primary)] border border-amber-500/50 rounded px-2 py-1 text-xs text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={busyAction}
          className="p-1 rounded bg-amber-500/20 text-amber-300 hover:bg-amber-500/30"
          title="Create note"
        >
          <Check className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => setCreateTarget(null)}
          className="p-1 rounded text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
          title="Cancel"
        >
          <X className="w-3 h-3" />
        </button>
    </form>
  );

  const mcpMode = vaultInfo?.settings.mcp_permission_mode ?? "allow_write";
  const mcpBadge = mcpModeBadge(mcpMode);
  const ollamaEditOn = vaultInfo?.settings.ollama_edit_enabled ?? false;
  const recentVaults = vaultInfo?.settings.recent_vaults ?? [];
  const projectsCollapsed = !!collapsedSections["projects"];
  const unlinkedCollapsed = !!collapsedSections["unlinked-chats"];

  return (
    <aside className="w-64 shrink-0 bg-[var(--bg-surface)] border-r border-[color:var(--border-subtle)] flex flex-col h-full select-none">
      {/* Top Vault Switcher */}
      <div className="p-2.5 border-b border-[color:var(--border-subtle)] relative">
        <button
          type="button"
          onClick={() => setVaultDropdownOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[color:var(--border-subtle)] transition-colors text-left"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
              <span className="text-xs font-semibold text-[color:var(--text-primary)] truncate">
                {vaultInfo?.name || "Synapse Vault"}
              </span>
            </div>
            <div className="text-[10px] text-[color:var(--text-muted)] truncate mt-0.5">
              {vaultInfo?.path || "d:\\synapse\\vault"}
            </div>
          </div>
          <ChevronDown className="w-3.5 h-3.5 text-[color:var(--text-muted)] shrink-0" />
        </button>

        {vaultDropdownOpen && (
          <div className="absolute left-2.5 right-2.5 top-[calc(100%-4px)] z-30 mt-1 bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] rounded-lg shadow-2xl p-1.5 space-y-1">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
              Switch Vault
            </div>
            {recentVaults.map((vPath) => {
              const isCurr =
                vaultInfo?.path.toLowerCase() === vPath.toLowerCase();
              return (
                <button
                  key={vPath}
                  type="button"
                  onClick={async () => {
                    setVaultDropdownOpen(false);
                    if (!isCurr) await onSwitchVault(vPath);
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded text-xs truncate flex items-center justify-between ${
                    isCurr
                      ? "bg-amber-500/15 text-amber-300"
                      : "text-[color:var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                  title={vPath}
                >
                  <span className="truncate">{vPath}</span>
                  {isCurr && <Check className="w-3 h-3 shrink-0 ml-1" />}
                </button>
              );
            })}
            <button
              type="button"
              onClick={async () => {
                setVaultDropdownOpen(false);
                await onPickVaultFolder();
              }}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-xs text-amber-300 hover:bg-amber-500/10 border-t border-[color:var(--border-subtle)] mt-1 pt-2"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Open or Initialize Folder...</span>
            </button>
          </div>
        )}

        {/* Quick Actions: Ctrl+K & Ctrl+G */}
        <div className="grid grid-cols-2 gap-1.5 mt-2">
          <button
            type="button"
            onClick={onOpenQuickSwitcher}
            className="flex items-center justify-between px-2 py-1.5 rounded-md bg-[var(--bg-primary)] hover:bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-xs text-[color:var(--text-secondary)] transition-colors"
            title="Quick Switcher (Ctrl+K)"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Search className="w-3.5 h-3.5 text-[color:var(--text-muted)]" />
              <span>Search</span>
            </span>
            <kbd className="text-[10px] px-1 py-0.2 rounded bg-[var(--bg-elevated)] text-[color:var(--text-muted)] border border-[color:var(--border-subtle)]">
              ^K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onToggleGlobalGraph}
            className="flex items-center justify-between px-2 py-1.5 rounded-md bg-[var(--bg-primary)] hover:bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-xs text-[color:var(--text-secondary)] transition-colors"
            title="Global Knowledge Graph (Ctrl+G)"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Network className="w-3.5 h-3.5 text-amber-400" />
              <span>Graph</span>
            </span>
            <kbd className="text-[10px] px-1 py-0.2 rounded bg-[var(--bg-elevated)] text-[color:var(--text-muted)] border border-[color:var(--border-subtle)]">
              ^G
            </kbd>
          </button>
        </div>
      </div>

      {/* Scrollable Tree: User Workspace (No '/') vs Agent Knowledge (With '/') */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-3">
        {/* TOP SECTION: User Workspace (NO leading '/') */}
        <div className="space-y-2.5">
          <div className="px-2 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
              User Workspace
            </span>
          </div>

          {/* Projects (No '/') */}
          <div>
            <div
              onClick={() => toggleSection("projects")}
              className="group flex items-center justify-between px-1.5 py-1 rounded hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {projectsCollapsed ? (
                  <ChevronRight className="w-3.5 h-3.5 text-[color:var(--text-muted)]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[color:var(--text-muted)]" />
                )}
                <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-400">
                  Projects
                </span>
                <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[10px] text-[color:var(--text-muted)]">
                  {projectGroups.length}
                </span>
              </div>
              <button
                type="button"
                onClick={(e) =>
                  handleStartFolderCreate(
                    "projects",
                    "projects/",
                    "project",
                    "New project title...",
                    e
                  )
                }
                className="opacity-70 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-hover)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)] transition-opacity"
                title="New project"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {createTarget?.kind === "folder" &&
              createTarget.key === "projects" &&
              renderInlineCreateForm(createTarget.placeholder)}

            {!projectsCollapsed && (
              <div className="mt-0.5 space-y-1">
                {projectGroups.length === 0 ? (
                  <div className="px-3 py-1 text-[11px] text-[color:var(--text-muted)] italic">
                    No projects yet
                  </div>
                ) : (
                  projectGroups.map(({ project, linkedChats }) => {
                    const isProjectCollapsed = !!collapsedProjects[project.id];
                    const isActive = activeNodePath === project.relative_path;
                    const rowKey = `project::${project.relative_path}`;
                    const isRenaming = renamingKey === rowKey;

                    return (
                      <div key={project.id} className="space-y-0.5">
                        {isRenaming ? (
                          <form
                            onSubmit={(e) =>
                              handleSubmitRename(e, project.relative_path)
                            }
                            className="flex items-center gap-1 px-2 py-1"
                          >
                            <input
                              autoFocus
                              value={renameValue}
                              onChange={(e) => setRenameValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setRenamingKey(null);
                              }}
                              className="flex-1 min-w-0 bg-[var(--bg-primary)] border border-amber-500/50 rounded px-1.5 py-0.5 text-xs text-[color:var(--text-primary)] focus:outline-none"
                            />
                            <button
                              type="submit"
                              className="p-0.5 text-emerald-400 hover:text-emerald-300"
                              title="Confirm rename"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingKey(null)}
                              className="p-0.5 text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                              title="Cancel"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </form>
                        ) : (
                          <div
                            onClick={(e) =>
                              onSelectNode(project.relative_path, e.shiftKey)
                            }
                            className={`group flex items-center gap-1.5 px-1.5 py-1.5 rounded-md cursor-pointer text-xs transition-colors select-none ${
                              isActive
                                ? "bg-[var(--bg-elevated)] text-[color:var(--text-primary)] border border-[color:var(--border-subtle)]"
                                : "text-[color:var(--text-primary)] hover:bg-[var(--bg-elevated)] border border-transparent"
                            }`}
                            title={
                              project.project_path
                                ? `${project.title} (${project.project_path})${
                                    project.project_path_exists === false
                                      ? " (not on this machine)"
                                      : ""
                                  } — Shift+Click to open split preview`
                                : `${project.title} (${project.relative_path}) — Shift+Click to open split preview`
                            }
                          >
                            <button
                              type="button"
                              onClick={(e) => toggleProject(project.id, e)}
                              className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)] shrink-0"
                              title={
                                isProjectCollapsed
                                  ? "Expand project chats"
                                  : "Collapse project chats"
                              }
                            >
                              {isProjectCollapsed ? (
                                <ChevronRight className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>

                            <FolderKanban
                              className={`w-3.5 h-3.5 shrink-0 ${
                                isActive ? "text-blue-300" : "text-blue-400/85"
                              }`}
                            />

                            <span className="truncate flex-1 font-medium">
                              {project.title}
                            </span>

                            <div className="flex items-center gap-1 shrink-0">
                              {renderNodeIndicators(project, {
                                showOrphan: false,
                              })}
                              <span
                                className="px-1.5 py-0.2 rounded-full bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[10px] text-[color:var(--text-secondary)] font-medium leading-tight"
                                title={`${linkedChats.length} linked chat(s)`}
                              >
                                {linkedChats.length}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={(e) =>
                                handleStartCreateLinkedChat(project, e)
                              }
                              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-hover)] text-[color:var(--text-muted)] hover:text-blue-300 transition-opacity shrink-0"
                              title={`New linked chat in ${project.title}`}
                            >
                              <Plus className="w-3 h-3" />
                            </button>

                            {renderHoverActions(rowKey, project)}
                          </div>
                        )}

                        {createTarget?.kind === "linked-chat" &&
                          createTarget.projectId === project.id &&
                          renderInlineCreateForm(
                            `New chat in ${createTarget.projectTitle}...`,
                            "pl-6 pr-2"
                          )}

                        {!isProjectCollapsed && linkedChats.length > 0 && (
                          <div className="pl-4 space-y-0.5 border-l border-[color:var(--border-subtle)] ml-3">
                            {linkedChats.map((chat) =>
                              renderNodeRow(chat, {
                                rowKey: `${project.id}::${chat.relative_path}`,
                                isConversation: true,
                              })
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Unlinked Chats (No '/') */}
          <div>
            <div
              onClick={() => toggleSection("unlinked-chats")}
              className="group flex items-center justify-between px-1.5 py-1 rounded hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {unlinkedCollapsed ? (
                  <ChevronRight className="w-3.5 h-3.5 text-[color:var(--text-muted)]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[color:var(--text-muted)]" />
                )}
                <span className="text-[11px] font-semibold uppercase tracking-wider text-violet-400">
                  Unlinked Chats
                </span>
                <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[10px] text-[color:var(--text-muted)]">
                  {unlinkedChats.length}
                </span>
              </div>
              <button
                type="button"
                onClick={(e) =>
                  handleStartFolderCreate(
                    "unlinked-chats",
                    "conversations/",
                    "conversation",
                    "New chat title...",
                    e
                  )
                }
                className="opacity-70 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-hover)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)] transition-opacity"
                title="New standalone chat"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {createTarget?.kind === "folder" &&
              createTarget.key === "unlinked-chats" &&
              renderInlineCreateForm(createTarget.placeholder)}

            {!unlinkedCollapsed && (
              <div className="mt-0.5 space-y-0.5 pl-1">
                {unlinkedChats.length === 0 ? (
                  <div className="px-3 py-1 text-[11px] text-[color:var(--text-muted)] italic">
                    All chats linked to projects
                  </div>
                ) : (
                  unlinkedChats.map((chat) =>
                    renderNodeRow(chat, {
                      rowKey: `unlinked::${chat.relative_path}`,
                      isConversation: true,
                    })
                  )
                )}
              </div>
            )}
          </div>
        </div>

        {/* DIVIDER + BOTTOM SECTION: Agent Knowledge (WITH leading '/') */}
        <div className="border-t border-[color:var(--border-subtle)] pt-3 space-y-2.5">
          <div className="px-2 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
              Agent Knowledge
            </span>
          </div>

          {/* Core (Gold/Amber Accent & Lock Badge) */}
          <div>
            <div className="px-2 mb-1 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-400/90">
                Core
              </span>
              <span className="text-[10px] text-[color:var(--text-muted)]">
                {coreNodes.length}
              </span>
            </div>
            <div className="space-y-0.5">
              {coreNodes.map((n) =>
                renderNodeRow(n, {
                  rowKey: `core::${n.relative_path}`,
                  isCore: true,
                })
              )}
            </div>
          </div>

          {/* /skills, /instructions, /wiki (with leading '/') */}
          <div className="space-y-2">
            {AGENT_CATEGORIES.map((cat) => {
              const list = agentBuckets[cat.key];
              const isCollapsed = !!collapsedSections[cat.key];
              return (
                <div key={cat.key}>
                  <div
                    onClick={() => toggleSection(cat.key)}
                    className="group flex items-center justify-between px-1.5 py-1 rounded hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-[color:var(--text-muted)]" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-[color:var(--text-muted)]" />
                      )}
                      <span
                        className={`text-[11px] font-semibold uppercase tracking-wider ${cat.accentClass}`}
                      >
                        {cat.label}
                      </span>
                      <span className="text-[10px] text-[color:var(--text-muted)]">
                        ({list.length})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) =>
                        handleStartFolderCreate(
                          cat.key,
                          cat.folderPrefix,
                          cat.nodeType,
                          `New ${cat.nodeType} title...`,
                          e
                        )
                      }
                      className="opacity-70 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-hover)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)] transition-opacity"
                      title={`New ${cat.nodeType} note`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {createTarget?.kind === "folder" &&
                    createTarget.key === cat.key &&
                    renderInlineCreateForm(createTarget.placeholder)}

                  {!isCollapsed && (
                    <div className="mt-0.5 space-y-0.5 pl-1">
                      {list.length === 0 ? (
                        <div className="px-3 py-1 text-[11px] text-[color:var(--text-muted)] italic">
                          Empty folder
                        </div>
                      ) : (
                        list.map((n) =>
                          renderNodeRow(n, {
                            rowKey: `${cat.key}::${n.relative_path}`,
                            workspaceRefCount:
                              workspaceRefCounts.get(n.id.toLowerCase()) ?? 0,
                          })
                        )
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {otherNodes.length > 0 && (
              <div>
                <div className="px-2 py-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
                  <span className="flex items-center gap-1.5">
                    <FolderPlus className="w-3 h-3" />
                    Root / Other
                  </span>
                  <span className="text-[10px] text-[color:var(--text-muted)]">
                    {otherNodes.length}
                  </span>
                </div>
                <div className="space-y-0.5 pl-1">
                  {otherNodes.map((n) =>
                    renderNodeRow(n, {
                      rowKey: `other::${n.relative_path}`,
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Status Footer */}
      <div className="p-2.5 border-t border-[color:var(--border-subtle)] bg-[var(--bg-sunken)] space-y-2">
        {/* Binary & Permission Pills */}
        <div className="flex items-center justify-between gap-1.5 text-[11px]">
          <span
            className="inline-flex items-center gap-1.5 text-[color:var(--text-secondary)] truncate"
            title={mcpBinaryStatus.executable_path}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                mcpBinaryStatus.available ? "bg-emerald-400" : "bg-rose-400"
              }`}
            />
            <span className="truncate">
              MCP Binary: {mcpBinaryStatus.available ? "Ready" : "Missing"}
            </span>
          </span>

          <button
            type="button"
            onClick={() => onCycleMcpPermissionMode(mcpBadge.next)}
            className={`px-1.5 py-0.5 rounded border text-[10px] font-medium shrink-0 transition-colors ${mcpBadge.classes}`}
            title="Click to cycle External MCP Permission Mode"
          >
            {mcpBadge.label}
          </button>
        </div>

        {/* Ollama Status & Edit Mode Sync */}
        <div className="flex items-center justify-between gap-1.5 text-[11px]">
          <span
            className="inline-flex items-center gap-1.5 text-[color:var(--text-secondary)] truncate"
            title={
              ollamaStatus.error
                ? `${ollamaStatus.base_url}: ${ollamaStatus.error}`
                : ollamaStatus.base_url
            }
          >
            <Cpu
              className={`w-3.5 h-3.5 shrink-0 ${
                ollamaStatus.online ? "text-emerald-400" : "text-[color:var(--text-muted)]"
              }`}
            />
            <span className="truncate">
              Ollama: {ollamaStatus.online ? "Online" : "Offline"}
            </span>
          </span>

          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium ${
              ollamaEditOn
                ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                : "bg-[var(--bg-elevated)] text-[color:var(--text-muted)] border-[color:var(--border-subtle)]"
            }`}
            title="Synchronized with Local AI Vault Edit Toggle"
          >
            {ollamaEditOn ? (
              <>
                <Bot className="w-2.5 h-2.5" />
                Edit: ON
              </>
            ) : (
              <>
                <Lock className="w-2.5 h-2.5" />
                Read-Only
              </>
            )}
          </span>
        </div>

        {/* MCP Hub & AI Settings Triggers */}
        <div className="grid grid-cols-2 gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={onOpenMcpHub}
            className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[color:var(--border-subtle)] text-xs font-medium text-[color:var(--text-primary)] transition-colors"
          >
            <Plug className="w-3.5 h-3.5 text-emerald-400" />
            <span>MCP Hub</span>
          </button>

          <button
            type="button"
            onClick={onOpenOllamaSettings}
            className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[color:var(--border-subtle)] text-xs font-medium text-[color:var(--text-primary)] transition-colors"
            title="Open Settings (Ctrl+,)"
          >
            <Settings className="w-3.5 h-3.5 text-amber-400" />
            <span>Settings</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
