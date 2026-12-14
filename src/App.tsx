import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Bot,
  Inbox,
  Link2,
  Lock,
  Network,
  X,
} from "lucide-react";
import {
  checkOllamaStatus,
  createNodeHuman,
  deleteNodeHuman,
  disableWallpaperBridgeAndQuit,
  getMcpBinaryStatus,
  getVaultInfo,
  listNodes,
  onInboxUpdated,
  onOllamaStatus,
  onVaultUpdated,
  pickVaultFolder,
  readNode,
  rebuildEmbeddings,
  renameNodeHuman,
  saveNodeHuman,
  setMcpPermissionMode,
  setOllamaEditEnabled,
  setWallpaperBridgeEnabled,
  switchVault,
  updateSettings,
  updateUiState,
} from "./lib/tauri";
import type {
  EditorViewMode,
  Frontmatter,
  GraphSettings,
  McpBinaryStatus,
  McpPermissionMode,
  NodeSummary,
  NodeType,
  OllamaStatus,
  RightTab,
  UiStateSettings,
  VaultInfo,
  VaultNode,
  VaultSettings,
} from "./types/synapse";
import {
  applyAppearanceSettings,
  DEFAULT_APPEARANCE,
  DEFAULT_GRAPH_SETTINGS,
  DEFAULT_NOTIFICATIONS,
} from "./lib/theme";
import { Sidebar } from "./components/Sidebar/Sidebar";
import { MarkdownEditor } from "./components/Editor/MarkdownEditor";
import { renderMarkdownToSafeHtml } from "./components/Editor/markdownPreview";
import { LocalAiPanel } from "./components/LocalAI/LocalAiPanel";
import { ForceGraphCanvas } from "./components/Graph/ForceGraphCanvas";
import { BacklinksPanel } from "./components/Backlinks/BacklinksPanel";
import { AgentInboxPanel } from "./components/Inbox/AgentInboxPanel";
import { QuickSwitcherModal } from "./components/Modals/QuickSwitcherModal";
import { McpHubModal } from "./components/Modals/McpHubModal";
import {
  SettingsView,
  type SettingsTab,
} from "./components/Settings/SettingsView";

const DEFAULT_UI_STATE: UiStateSettings = {
  editor_view_mode: "split",
  editor_props_expanded: true,
  right_tab: "ai",
  collapsed_sections: {},
  collapsed_projects: {},
  last_active_node_path: null,
};

const DEFAULT_SETTINGS: VaultSettings = {
  vault_name: "Synapse Vault",
  ollama_edit_enabled: false,
  mcp_permission_mode: "allow_write",
  ai: {
    provider: "ollama",
    base_url: "http://127.0.0.1:11434",
    model: "qwen2.5:7b",
    api_key: null,
    temperature: 0.3,
    inject_core_context: true,
    inject_active_file: true,
    embeddings_enabled: false,
    embedding_model: "nomic-embed-text",
  },
  recent_vaults: [],
  appearance: DEFAULT_APPEARANCE,
  notifications: DEFAULT_NOTIFICATIONS,
  graph: DEFAULT_GRAPH_SETTINGS,
  wallpaper_bridge_enabled: false,
  ui_state: DEFAULT_UI_STATE,
};

function normalizeUiState(
  raw?: Partial<UiStateSettings> | null
): UiStateSettings {
  const validViewModes: EditorViewMode[] = ["edit", "split", "preview"];
  const validRightTabs: RightTab[] = ["ai", "graph", "backlinks", "inbox"];
  const editor_view_mode =
    raw?.editor_view_mode &&
    validViewModes.includes(raw.editor_view_mode as EditorViewMode)
      ? (raw.editor_view_mode as EditorViewMode)
      : DEFAULT_UI_STATE.editor_view_mode;
  const right_tab =
    raw?.right_tab && validRightTabs.includes(raw.right_tab as RightTab)
      ? (raw.right_tab as RightTab)
      : DEFAULT_UI_STATE.right_tab;
  return {
    editor_view_mode,
    editor_props_expanded:
      typeof raw?.editor_props_expanded === "boolean"
        ? raw.editor_props_expanded
        : DEFAULT_UI_STATE.editor_props_expanded,
    right_tab,
    collapsed_sections: { ...(raw?.collapsed_sections ?? {}) },
    collapsed_projects: { ...(raw?.collapsed_projects ?? {}) },
    last_active_node_path:
      typeof raw?.last_active_node_path === "string" &&
      raw.last_active_node_path.trim()
        ? raw.last_active_node_path
        : null,
  };
}

function pickInitialNode(
  nodeList: NodeSummary[],
  lastActivePath: string | null
): NodeSummary | undefined {
  if (nodeList.length === 0) return undefined;
  if (lastActivePath) {
    const lower = lastActivePath.toLowerCase();
    const saved =
      nodeList.find((n) => n.relative_path === lastActivePath) ??
      nodeList.find((n) => n.relative_path.toLowerCase() === lower);
    if (saved) return saved;
  }
  return (
    nodeList.find((n) => n.relative_path.toLowerCase() === "brain.md") ??
    nodeList[0]
  );
}

function slugifyTarget(raw: string): string {
  const clean = raw
    .split("#")[0]
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "new-node";
}

function humanizeTarget(raw: string): string {
  const stem = raw.split("#")[0].split("/").pop() ?? raw;
  return stem
    .replace(/\.md$/i, "")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ") || "Untitled Note";
}

export function App() {
  const [vaultInfo, setVaultInfo] = useState<VaultInfo | null>(null);
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [activeNode, setActiveNode] = useState<VaultNode | null>(null);
  const [splitNode, setSplitNode] = useState<VaultNode | null>(null);
  const [editorViewMode, setEditorViewMode] = useState<EditorViewMode>(
    DEFAULT_UI_STATE.editor_view_mode
  );
  const [editorPropsExpanded, setEditorPropsExpanded] = useState<boolean>(
    DEFAULT_UI_STATE.editor_props_expanded
  );
  const [rightTab, setRightTab] = useState<RightTab>(DEFAULT_UI_STATE.right_tab);
  const [collapsedSections, setCollapsedSections] = useState<
    Record<string, boolean>
  >({});
  const [collapsedProjects, setCollapsedProjects] = useState<
    Record<string, boolean>
  >({});
  const [, setLastActiveNodePath] = useState<string | null>(null);
  const [pendingInboxCount, setPendingInboxCount] = useState(0);
  const [graphRefreshKey, setGraphRefreshKey] = useState(0);

  const uiHydratedRef = useRef(false);
  const uiStateRef = useRef<UiStateSettings>(DEFAULT_UI_STATE);
  const uiSaveTimerRef = useRef<number | null>(null);
  const vaultInfoRef = useRef<VaultInfo | null>(vaultInfo);
  vaultInfoRef.current = vaultInfo;

  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus>({
    online: false,
    base_url: "http://127.0.0.1:11434",
    models: [],
    error: null,
  });
  const [mcpBinaryStatus, setMcpBinaryStatus] = useState<McpBinaryStatus>({
    available: false,
    executable_path: "synapse-mcp.exe",
  });

  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [globalGraphOpen, setGlobalGraphOpen] = useState(false);
  const [mcpHubOpen, setMcpHubOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [toastError, setToastError] = useState<string | null>(null);

  const showError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setToastError(msg);
    window.setTimeout(() => {
      setToastError((curr) => (curr === msg ? null : curr));
    }, 5000);
  }, []);

  const refreshVaultState = useCallback(async () => {
    try {
      const [info, nodeList] = await Promise.all([getVaultInfo(), listNodes()]);
      setVaultInfo(info);
      setPendingInboxCount(info.pending_inbox_count);
      setNodes(nodeList);
      setGraphRefreshKey((k) => k + 1);
      return { info, nodeList };
    } catch (err) {
      showError(err);
      return null;
    }
  }, [showError]);

  const hydrateUiState = useCallback(
    (raw?: Partial<UiStateSettings> | null) => {
      const normalized = normalizeUiState(raw);
      uiStateRef.current = normalized;
      setEditorViewMode(normalized.editor_view_mode);
      setEditorPropsExpanded(normalized.editor_props_expanded);
      setRightTab(normalized.right_tab);
      setCollapsedSections(normalized.collapsed_sections);
      setCollapsedProjects(normalized.collapsed_projects);
      setLastActiveNodePath(normalized.last_active_node_path);
      return normalized;
    },
    []
  );

  const flushPendingUiSave = useCallback(async () => {
    if (uiSaveTimerRef.current !== null) {
      window.clearTimeout(uiSaveTimerRef.current);
      uiSaveTimerRef.current = null;
      if (uiHydratedRef.current) {
        try {
          await updateUiState(uiStateRef.current);
        } catch {
          // Non-fatal on vault switch / quit
        }
      }
    }
  }, []);

  const scheduleUiStatePersist = useCallback((next: UiStateSettings) => {
    uiStateRef.current = next;
    setVaultInfo((prev) =>
      prev
        ? { ...prev, settings: { ...prev.settings, ui_state: next } }
        : prev
    );
    if (!uiHydratedRef.current) return;
    if (uiSaveTimerRef.current !== null) {
      window.clearTimeout(uiSaveTimerRef.current);
    }
    uiSaveTimerRef.current = window.setTimeout(() => {
      uiSaveTimerRef.current = null;
      void updateUiState(uiStateRef.current).catch(() => {});
    }, 250);
  }, []);

  const handleEditorViewModeChange = useCallback(
    (mode: EditorViewMode) => {
      setEditorViewMode(mode);
      scheduleUiStatePersist({
        ...uiStateRef.current,
        editor_view_mode: mode,
      });
    },
    [scheduleUiStatePersist]
  );

  const handleEditorPropsExpandedChange = useCallback(
    (expanded: boolean) => {
      setEditorPropsExpanded(expanded);
      scheduleUiStatePersist({
        ...uiStateRef.current,
        editor_props_expanded: expanded,
      });
    },
    [scheduleUiStatePersist]
  );

  const handleRightTabChange = useCallback(
    (tab: RightTab) => {
      setRightTab(tab);
      scheduleUiStatePersist({
        ...uiStateRef.current,
        right_tab: tab,
      });
    },
    [scheduleUiStatePersist]
  );

  const handleCollapsedSectionsChange = useCallback(
    (next: Record<string, boolean>) => {
      setCollapsedSections(next);
      scheduleUiStatePersist({
        ...uiStateRef.current,
        collapsed_sections: next,
      });
    },
    [scheduleUiStatePersist]
  );

  const handleCollapsedProjectsChange = useCallback(
    (next: Record<string, boolean>) => {
      setCollapsedProjects(next);
      scheduleUiStatePersist({
        ...uiStateRef.current,
        collapsed_projects: next,
      });
    },
    [scheduleUiStatePersist]
  );

  const activeRelativePath = activeNode?.relative_path ?? null;
  useEffect(() => {
    if (!uiHydratedRef.current) return;
    if (activeRelativePath === uiStateRef.current.last_active_node_path) {
      return;
    }
    setLastActiveNodePath(activeRelativePath);
    scheduleUiStatePersist({
      ...uiStateRef.current,
      last_active_node_path: activeRelativePath,
    });
  }, [activeRelativePath, scheduleUiStatePersist]);

  useEffect(() => {
    return () => {
      if (uiSaveTimerRef.current !== null) {
        window.clearTimeout(uiSaveTimerRef.current);
        uiSaveTimerRef.current = null;
      }
    };
  }, []);

  const handleSelectNode = useCallback(
    async (idOrPath: string, openInSplit = false) => {
      try {
        const res = await readNode(idOrPath, true, 1);
        if (openInSplit) {
          setSplitNode(res.node);
        } else {
          setActiveNode(res.node);
        }
      } catch (err) {
        showError(err);
      }
    },
    [showError]
  );

  // Initial load + Tauri real-time event listeners
  useEffect(() => {
    let mounted = true;
    const unlisteners: Array<() => void> = [];

    const init = async () => {
      uiHydratedRef.current = false;
      const loaded = await refreshVaultState();
      if (!mounted) return;

      if (loaded) {
        const hydrated = hydrateUiState(loaded.info.settings.ui_state);
        const initialNode = pickInitialNode(
          loaded.nodeList,
          hydrated.last_active_node_path
        );
        if (initialNode) {
          await handleSelectNode(initialNode.relative_path, false);
        }
      }
      if (mounted) {
        uiHydratedRef.current = true;
      }

      try {
        const [binStatus, olStatus] = await Promise.all([
          getMcpBinaryStatus(),
          checkOllamaStatus(),
        ]);
        if (mounted) {
          setMcpBinaryStatus(binStatus);
          setOllamaStatus(olStatus);
        }
      } catch {
        // Non-fatal
      }

      unlisteners.push(
        await onVaultUpdated(async () => {
          if (!mounted) return;
          const res = await refreshVaultState();
          if (!res || !mounted) return;

          setActiveNode((curr) => {
            if (!curr) return null;
            const targetPath = curr.relative_path;
            void readNode(targetPath, true, 1)
              .then((r) => {
                if (!mounted) return;
                setActiveNode((latest) =>
                  latest?.relative_path === r.node.relative_path ? r.node : latest
                );
              })
              .catch(() => {
                if (!mounted) return;
                setActiveNode((latest) =>
                  latest?.relative_path === targetPath ? null : latest
                );
              });
            return curr;
          });

          setSplitNode((curr) => {
            if (!curr) return null;
            const targetPath = curr.relative_path;
            void readNode(targetPath, true, 1)
              .then((r) => {
                if (!mounted) return;
                setSplitNode((latest) =>
                  latest?.relative_path === r.node.relative_path ? r.node : latest
                );
              })
              .catch(() => {
                if (!mounted) return;
                setSplitNode((latest) =>
                  latest?.relative_path === targetPath ? null : latest
                );
              });
            return curr;
          });
        })
      );

      unlisteners.push(
        await onInboxUpdated((payload) => {
          if (!mounted) return;
          setPendingInboxCount(payload.pending_count);
          setGraphRefreshKey((k) => k + 1);
        })
      );

      unlisteners.push(
        await onOllamaStatus((status) => {
          if (mounted) setOllamaStatus(status);
        })
      );
    };

    void init();

    const interval = window.setInterval(() => {
      void checkOllamaStatus().catch(() => {});
    }, 30000);

    return () => {
      mounted = false;
      window.clearInterval(interval);
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [refreshVaultState, handleSelectNode, hydrateUiState]);

  // Global keyboard shortcuts: Ctrl+K Quick Switcher, Ctrl+G Global Graph, Ctrl+, Settings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickSwitcherOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        setGlobalGraphOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        setSettingsTab("appearance");
        setSettingsOpen((v) => !v);
      } else if (e.key === "Escape" && globalGraphOpen && !settingsOpen) {
        setGlobalGraphOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [globalGraphOpen, settingsOpen]);

  const handleSaveNode = useCallback(
    async (relativePath: string, frontmatter: Frontmatter, body: string) => {
      const updated = await saveNodeHuman(relativePath, frontmatter, body);
      setActiveNode(updated);
      if (splitNode?.relative_path === updated.relative_path) {
        setSplitNode(updated);
      }
      await refreshVaultState();
    },
    [refreshVaultState, splitNode?.relative_path]
  );

  const handleCreateNode = useCallback(
    async (relativePath: string, title: string, nodeType: NodeType) => {
      try {
        const created = await createNodeHuman(relativePath, title, nodeType);
        await refreshVaultState();
        setActiveNode(created);
      } catch (err) {
        showError(err);
      }
    },
    [refreshVaultState, showError]
  );

  const handleCreateLinkedChat = useCallback(
    async (projectId: string, relativePath: string, title: string) => {
      try {
        const created = await createNodeHuman(
          relativePath,
          title,
          "conversation"
        );
        const baseBody = created.content.trimEnd();
        const linkedBody = `${baseBody}\n\n## Related Nodes\n\n- [[${projectId}]]\n`;
        const saved = await saveNodeHuman(
          created.relative_path,
          created.frontmatter,
          linkedBody
        );
        await refreshVaultState();
        setActiveNode(saved);
      } catch (err) {
        showError(err);
      }
    },
    [refreshVaultState, showError]
  );

  const handleRenameNode = useCallback(
    async (oldPath: string, newPath: string) => {
      try {
        const renamed = await renameNodeHuman(oldPath, newPath);
        await refreshVaultState();
        if (activeNode?.relative_path === oldPath) {
          setActiveNode(renamed);
        }
        if (splitNode?.relative_path === oldPath) {
          setSplitNode(renamed);
        }
      } catch (err) {
        showError(err);
      }
    },
    [activeNode?.relative_path, splitNode?.relative_path, refreshVaultState, showError]
  );

  const handleDeleteNode = useCallback(
    async (relativePath: string) => {
      try {
        await deleteNodeHuman(relativePath);
        if (activeNode?.relative_path === relativePath) {
          setActiveNode(null);
        }
        if (splitNode?.relative_path === relativePath) {
          setSplitNode(null);
        }
        await refreshVaultState();
      } catch (err) {
        showError(err);
      }
    },
    [activeNode?.relative_path, splitNode?.relative_path, refreshVaultState, showError]
  );

  const handleSwitchVault = useCallback(
    async (path: string) => {
      await flushPendingUiSave();
      uiHydratedRef.current = false;
      try {
        const info = await switchVault(path);
        setVaultInfo(info);
        setPendingInboxCount(info.pending_inbox_count);
        setActiveNode(null);
        setSplitNode(null);
        const hydrated = hydrateUiState(info.settings.ui_state);
        const nodeList = await listNodes();
        setNodes(nodeList);
        setGraphRefreshKey((k) => k + 1);
        const initialNode = pickInitialNode(
          nodeList,
          hydrated.last_active_node_path
        );
        if (initialNode) {
          await handleSelectNode(initialNode.relative_path, false);
        }
      } catch (err) {
        showError(err);
      } finally {
        uiHydratedRef.current = true;
      }
    },
    [flushPendingUiSave, handleSelectNode, hydrateUiState, showError]
  );

  const handlePickVaultFolder = useCallback(async () => {
    try {
      const picked = await pickVaultFolder();
      if (picked) {
        await handleSwitchVault(picked);
      }
    } catch (err) {
      showError(err);
    }
  }, [handleSwitchVault, showError]);

  const handleToggleOllamaEdit = useCallback(
    async (enabled: boolean) => {
      try {
        const updatedSettings = await setOllamaEditEnabled(enabled);
        setVaultInfo((prev) =>
          prev ? { ...prev, settings: updatedSettings } : prev
        );
      } catch (err) {
        showError(err);
      }
    },
    [showError]
  );

  const handleSelectModel = useCallback(
    async (model: string) => {
      const currentSettings = vaultInfoRef.current?.settings;
      if (!currentSettings) return;
      try {
        const updatedSettings = await updateSettings({
          ...currentSettings,
          ai: { ...currentSettings.ai, model },
          ui_state: uiHydratedRef.current
            ? uiStateRef.current
            : currentSettings.ui_state,
          wallpaper_bridge_enabled: currentSettings.wallpaper_bridge_enabled,
        });
        setVaultInfo((prev) =>
          prev ? { ...prev, settings: updatedSettings } : prev
        );
      } catch (err) {
        showError(err);
      }
    },
    [showError]
  );

  const handleChangeMcpPermissionMode = useCallback(
    async (mode: McpPermissionMode) => {
      try {
        const updatedSettings = await setMcpPermissionMode(mode);
        setVaultInfo((prev) =>
          prev ? { ...prev, settings: updatedSettings } : prev
        );
      } catch (err) {
        showError(err);
      }
    },
    [showError]
  );

  const handleCreateUnresolvedOrQuick = useCallback(
    async (titleOrTarget: string) => {
      const slug = slugifyTarget(titleOrTarget);
      const title = humanizeTarget(titleOrTarget);
      await handleCreateNode(`wiki/${slug}.md`, title, "wiki");
    },
    [handleCreateNode]
  );

  const settings = vaultInfo?.settings ?? DEFAULT_SETTINGS;

  useEffect(() => {
    applyAppearanceSettings(settings.appearance);
  }, [settings.appearance]);

  const handlePersistGraphSettings = useCallback(
    async (nextGraph: GraphSettings) => {
      const currentSettings = vaultInfoRef.current?.settings;
      if (!currentSettings) return;
      const nextSettings: VaultSettings = {
        ...currentSettings,
        graph: nextGraph,
        ui_state: uiHydratedRef.current
          ? uiStateRef.current
          : currentSettings.ui_state,
        wallpaper_bridge_enabled: currentSettings.wallpaper_bridge_enabled,
      };
      setVaultInfo((prev) =>
        prev ? { ...prev, settings: nextSettings } : prev
      );
      try {
        const saved = await updateSettings(nextSettings);
        setVaultInfo((prev) =>
          prev ? { ...prev, settings: saved } : prev
        );
      } catch (err) {
        showError(err);
      }
    },
    [showError]
  );

  const handleToggleWallpaperBridge = useCallback(async (enabled: boolean) => {
    const updatedSettings = await setWallpaperBridgeEnabled(enabled);
    setVaultInfo((prev) =>
      prev
        ? {
            ...prev,
            settings: {
              ...updatedSettings,
              ui_state: uiHydratedRef.current
                ? uiStateRef.current
                : updatedSettings.ui_state,
            },
          }
        : prev
    );
  }, []);

  const handleDisableWallpaperBridgeAndQuit = useCallback(async () => {
    await flushPendingUiSave();
    await disableWallpaperBridgeAndQuit();
  }, [flushPendingUiSave]);

  return (
    <div className="h-screen w-screen flex bg-[var(--bg-primary)] text-[color:var(--text-primary)] overflow-hidden relative">
      {/* Left Sidebar */}
      <Sidebar
        vaultInfo={vaultInfo}
        nodes={nodes}
        activeNodePath={activeNode?.relative_path ?? null}
        ollamaStatus={ollamaStatus}
        mcpBinaryStatus={mcpBinaryStatus}
        showAiModifiedIndicators={settings.notifications.show_ai_modified_indicators}
        onSelectNode={handleSelectNode}
        onCreateNode={handleCreateNode}
        onCreateLinkedChat={handleCreateLinkedChat}
        onRenameNode={handleRenameNode}
        onDeleteNode={handleDeleteNode}
        onSwitchVault={handleSwitchVault}
        onPickVaultFolder={handlePickVaultFolder}
        onOpenQuickSwitcher={() => setQuickSwitcherOpen(true)}
        onToggleGlobalGraph={() => setGlobalGraphOpen((v) => !v)}
        onOpenMcpHub={() => setMcpHubOpen(true)}
        onOpenOllamaSettings={() => {
          setSettingsTab("appearance");
          setSettingsOpen(true);
        }}
        onCycleMcpPermissionMode={handleChangeMcpPermissionMode}
        collapsedSections={collapsedSections}
        collapsedProjects={collapsedProjects}
        onCollapsedSectionsChange={handleCollapsedSectionsChange}
        onCollapsedProjectsChange={handleCollapsedProjectsChange}
      />

      {/* Center Editor + Optional Secondary Split Preview Pane */}
      <main className="flex-1 flex min-w-0 h-full overflow-hidden">
        <MarkdownEditor
          node={activeNode}
          allNodes={nodes}
          notifications={settings.notifications}
          viewMode={editorViewMode}
          propsExpanded={editorPropsExpanded}
          onViewModeChange={handleEditorViewModeChange}
          onPropsExpandedChange={handleEditorPropsExpandedChange}
          onSave={handleSaveNode}
          onNavigateWikilink={handleSelectNode}
        />

        {splitNode && (
          <section className="w-[38%] min-w-[300px] max-w-[540px] border-l border-[color:var(--border-subtle)] bg-[var(--bg-sunken)] flex flex-col h-full shrink-0">
            <div className="h-11 px-3 border-b border-[color:var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0 flex items-center gap-2">
                <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                  Split
                </span>
                <span className="text-xs font-semibold text-[color:var(--text-primary)] truncate">
                  {splitNode.frontmatter.title}
                </span>
                {!splitNode.frontmatter.agent_writable && (
                  <Lock className="w-3 h-3 text-amber-400 shrink-0" />
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const prevActive = activeNode;
                    setActiveNode(splitNode);
                    if (prevActive) setSplitNode(prevActive);
                  }}
                  className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                  title="Swap with main editor"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setSplitNode(null)}
                  className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                  title="Close split pane"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="px-3 py-1.5 border-b border-[color:var(--border-subtle)] text-[11px] font-mono text-[color:var(--text-muted)] flex items-center justify-between">
              <span className="truncate">{splitNode.relative_path}</span>
              <span className="text-[color:var(--text-muted)] shrink-0">
                {splitNode.frontmatter.type}
              </span>
            </div>

            <div
              onClick={(e) => {
                const chip = (e.target as HTMLElement | null)?.closest(
                  "[data-wikilink]"
                ) as HTMLElement | null;
                if (!chip) return;
                const target = chip.getAttribute("data-wikilink");
                if (target) {
                  e.preventDefault();
                  void handleSelectNode(target, e.shiftKey);
                }
              }}
              className="flex-1 overflow-y-auto px-5 py-4"
            >
              <div
                className="markdown-prose text-xs"
                dangerouslySetInnerHTML={{
                  __html: renderMarkdownToSafeHtml(splitNode.content, nodes),
                }}
              />
            </div>
          </section>
        )}
      </main>

      {/* Right Sidebar (4 Tabs: Local AI, Local Graph, Backlinks, Agent Inbox) */}
      <aside className="w-[380px] shrink-0 border-l border-[color:var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col h-full">
        <div className="h-11 border-b border-[color:var(--border-subtle)] bg-[var(--bg-header)] grid grid-cols-4 shrink-0">
          <button
            type="button"
            onClick={() => handleRightTabChange("ai")}
            className={`flex items-center justify-center gap-1.5 text-xs font-medium border-b-2 transition-colors ${
              rightTab === "ai"
                ? "border-amber-400 text-amber-300 bg-[var(--bg-surface)]"
                : "border-transparent text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            }`}
          >
            <Bot className="w-3.5 h-3.5" />
            <span>Local AI</span>
          </button>

          <button
            type="button"
            onClick={() => handleRightTabChange("graph")}
            className={`flex items-center justify-center gap-1.5 text-xs font-medium border-b-2 transition-colors ${
              rightTab === "graph"
                ? "border-amber-400 text-amber-300 bg-[var(--bg-surface)]"
                : "border-transparent text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            }`}
          >
            <Network className="w-3.5 h-3.5" />
            <span>Graph</span>
          </button>

          <button
            type="button"
            onClick={() => handleRightTabChange("backlinks")}
            className={`flex items-center justify-center gap-1.5 text-xs font-medium border-b-2 transition-colors ${
              rightTab === "backlinks"
                ? "border-amber-400 text-amber-300 bg-[var(--bg-surface)]"
                : "border-transparent text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Links</span>
          </button>

          <button
            type="button"
            onClick={() => handleRightTabChange("inbox")}
            className={`flex items-center justify-center gap-1.5 text-xs font-medium border-b-2 transition-colors relative ${
              rightTab === "inbox"
                ? "border-amber-400 text-amber-300 bg-[var(--bg-surface)]"
                : "border-transparent text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            }`}
          >
            <Inbox className="w-3.5 h-3.5" />
            <span>Inbox</span>
            {pendingInboxCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold leading-tight">
                {pendingInboxCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden">
          {rightTab === "ai" && (
            <LocalAiPanel
              settings={settings}
              ollamaStatus={ollamaStatus}
              nodes={nodes}
              activeNodePath={activeNode?.relative_path ?? null}
              onToggleOllamaEdit={handleToggleOllamaEdit}
              onSelectModel={handleSelectModel}
              onNavigateNode={handleSelectNode}
              onRefreshOllamaStatus={async () => {
                const st = await checkOllamaStatus();
                setOllamaStatus(st);
              }}
              onOpenAiSettings={() => {
                setSettingsTab("ai");
                setSettingsOpen(true);
              }}
            />
          )}

          {rightTab === "graph" && (
            <div className="h-full w-full relative">
              <ForceGraphCanvas
                mode="local"
                activeNodeId={activeNode?.frontmatter.id ?? null}
                onSelectNode={(nodeId, openInSplit) =>
                  void handleSelectNode(nodeId, openInSplit)
                }
                refreshKey={graphRefreshKey}
                graphSettings={settings.graph}
                appearance={settings.appearance}
                notifications={settings.notifications}
                onPersistGraphSettings={(next) =>
                  void handlePersistGraphSettings(next)
                }
              />
            </div>
          )}

          {rightTab === "backlinks" && (
            <BacklinksPanel
              activeNode={activeNode}
              onSelectNode={(idOrPath, openInSplit) =>
                void handleSelectNode(idOrPath, openInSplit)
              }
              onCreateUnresolvedNode={(targetId) =>
                void handleCreateUnresolvedOrQuick(targetId)
              }
            />
          )}

          {rightTab === "inbox" && (
            <AgentInboxPanel
              onInboxChanged={() => void refreshVaultState()}
              onOpenNode={(relPath) => void handleSelectNode(relPath, false)}
            />
          )}
        </div>
      </aside>

      {/* Fullscreen Global Graph Overlay (Ctrl+G) */}
      {globalGraphOpen && (
        <div className="fixed inset-0 z-40 bg-[var(--bg-primary-95)] backdrop-blur-sm flex flex-col">
          <div className="h-12 px-4 border-b border-[color:var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <Network className="w-4 h-4 text-amber-400" />
              <span className="text-sm font-semibold text-[color:var(--text-primary)]">
                Global Knowledge Graph
              </span>
              <span className="text-xs text-[color:var(--text-muted)]">
                ({nodes.length} nodes)
              </span>
            </div>
            <button
              type="button"
              onClick={() => setGlobalGraphOpen(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[color:var(--border-subtle)] text-xs text-[color:var(--text-primary)]"
            >
              <span>Close</span>
              <kbd className="text-[10px] text-[color:var(--text-muted)]">Esc</kbd>
            </button>
          </div>
          <div className="flex-1 min-h-0 relative">
            <ForceGraphCanvas
              mode="global"
              activeNodeId={activeNode?.frontmatter.id ?? null}
              onSelectNode={(nodeId, openInSplit) => {
                if (!openInSplit) setGlobalGraphOpen(false);
                void handleSelectNode(nodeId, openInSplit);
              }}
              refreshKey={graphRefreshKey}
              graphSettings={settings.graph}
              appearance={settings.appearance}
              notifications={settings.notifications}
              onPersistGraphSettings={(next) =>
                void handlePersistGraphSettings(next)
              }
            />
          </div>
        </div>
      )}

      {/* Modals */}
      <QuickSwitcherModal
        isOpen={quickSwitcherOpen}
        nodes={nodes}
        onClose={() => setQuickSwitcherOpen(false)}
        onSelectNode={(relPath, openInSplit) => {
          setQuickSwitcherOpen(false);
          void handleSelectNode(relPath, openInSplit);
        }}
        onCreateNode={(title) => {
          setQuickSwitcherOpen(false);
          void handleCreateUnresolvedOrQuick(title);
        }}
      />

      <McpHubModal
        isOpen={mcpHubOpen}
        onClose={() => setMcpHubOpen(false)}
        mcpPermissionMode={settings.mcp_permission_mode}
        onChangeMcpPermissionMode={(mode) =>
          void handleChangeMcpPermissionMode(mode)
        }
      />

      <SettingsView
        isOpen={settingsOpen}
        initialTab={settingsTab}
        settings={settings}
        ollamaStatus={ollamaStatus}
        onClose={() => setSettingsOpen(false)}
        onSaveSettings={async (updated) => {
          const currentSettings = vaultInfoRef.current?.settings;
          const merged: VaultSettings = {
            ...updated,
            ui_state: uiHydratedRef.current
              ? uiStateRef.current
              : updated.ui_state,
            wallpaper_bridge_enabled:
              currentSettings?.wallpaper_bridge_enabled ??
              updated.wallpaper_bridge_enabled,
          };
          const saved = await updateSettings(merged);
          setVaultInfo((prev) =>
            prev ? { ...prev, settings: saved } : prev
          );
          if (
            merged.ai.base_url !==
              (currentSettings?.ai.base_url ?? settings.ai.base_url) ||
            merged.ai.provider !==
              (currentSettings?.ai.provider ?? settings.ai.provider)
          ) {
            const st = await checkOllamaStatus();
            setOllamaStatus(st);
          }
        }}
        onTestConnection={async () => {
          const st = await checkOllamaStatus();
          setOllamaStatus(st);
        }}
        onRebuildEmbeddings={async () => {
          return await rebuildEmbeddings();
        }}
        onToggleWallpaperBridge={handleToggleWallpaperBridge}
        onDisableWallpaperBridgeAndQuit={handleDisableWallpaperBridgeAndQuit}
      />

      {/* Non-intrusive Error Toast */}
      {toastError && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-[var(--bg-surface)] border border-rose-500/50 text-rose-300 text-xs shadow-2xl flex items-center gap-2.5 max-w-lg">
          <span className="truncate">{toastError}</span>
          <button
            type="button"
            onClick={() => setToastError(null)}
            className="text-rose-300 hover:text-[color:var(--text-primary)] shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
