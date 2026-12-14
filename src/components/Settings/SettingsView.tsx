import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  Bell,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  Network,
  Palette,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  X,
} from "lucide-react";
import type {
  AiProviderConfig,
  AiProviderKind,
  AppearanceSettings,
  GraphSettings,
  NodeType,
  NotificationSettings,
  OllamaStatus,
  VaultSettings,
} from "../../types/synapse";
import {
  ACCENT_PRESETS,
  DEFAULT_APPEARANCE,
  DEFAULT_GRAPH_SETTINGS,
  DEFAULT_NODE_TYPE_COLORS,
  DEFAULT_NOTIFICATIONS,
  THEME_PRESETS,
} from "../../lib/theme";

export type SettingsTab = "appearance" | "notifications" | "graph" | "ai";

export interface SettingsViewProps {
  isOpen: boolean;
  initialTab?: SettingsTab;
  settings: VaultSettings;
  ollamaStatus: OllamaStatus;
  onClose: () => void;
  onSaveSettings: (updated: VaultSettings) => Promise<void>;
  onTestConnection: () => Promise<void>;
  onRebuildEmbeddings: () => Promise<number>;
  onToggleWallpaperBridge: (enabled: boolean) => Promise<void>;
  onDisableWallpaperBridgeAndQuit: () => Promise<void>;
}

const NODE_TYPE_ROWS: Array<{ type: NodeType; label: string; hint: string }> = [
  { type: "core", label: "Core", hint: "brain.md & philosophy.md" },
  { type: "project", label: "Project", hint: "User projects & cluster anchors" },
  { type: "skill", label: "Skill", hint: "Reusable procedures in /skills" },
  { type: "instruction", label: "Instruction", hint: "Agent guides in /instructions" },
  { type: "conversation", label: "Conversation", hint: "Chat logs in /conversations" },
  { type: "wiki", label: "Wiki", hint: "Reference notes in /wiki" },
];

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const DEFAULT_OPENAI_COMPAT_URL = "http://127.0.0.1:1234/v1";

export const SettingsView: React.FC<SettingsViewProps> = ({
  isOpen,
  initialTab = "appearance",
  settings,
  ollamaStatus,
  onClose,
  onSaveSettings,
  onTestConnection,
  onRebuildEmbeddings,
  onToggleWallpaperBridge,
  onDisableWallpaperBridgeAndQuit,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [draft, setDraft] = useState<VaultSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const persistTimerRef = useRef<number | null>(null);
  const latestDraftRef = useRef<VaultSettings>(draft);
  latestDraftRef.current = draft;
  const wasOpenRef = useRef(false);
  const prevInitialTabRef = useRef<SettingsTab>(initialTab);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      prevInitialTabRef.current = initialTab;
      setActiveTab(initialTab);
      setDraft({
        ...settings,
        appearance: {
          ...DEFAULT_APPEARANCE,
          ...settings.appearance,
          graph_node_colors: {
            ...DEFAULT_NODE_TYPE_COLORS,
            ...(settings.appearance?.graph_node_colors ?? {}),
          },
        },
        notifications: {
          ...DEFAULT_NOTIFICATIONS,
          ...settings.notifications,
        },
        graph: {
          ...DEFAULT_GRAPH_SETTINGS,
          ...settings.graph,
          visible_types: {
            ...DEFAULT_GRAPH_SETTINGS.visible_types,
            ...(settings.graph?.visible_types ?? {}),
          },
        },
      });
      setStatusMessage(null);
      return;
    }

    if (prevInitialTabRef.current !== initialTab) {
      prevInitialTabRef.current = initialTab;
      setActiveTab(initialTab);
    }

    setDraft((prev) => ({
      ...prev,
      wallpaper_bridge_enabled: settings.wallpaper_bridge_enabled,
      ui_state: settings.ui_state,
    }));
  }, [isOpen, initialTab, settings]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
    };
  }, []);

  if (!isOpen) return null;

  const commitNow = async (next: VaultSettings, toastText?: string) => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    setSaving(true);
    try {
      await onSaveSettings(next);
      if (toastText) {
        setStatusMessage({ kind: "success", text: toastText });
      }
    } catch (err) {
      setStatusMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const commitDebounced = () => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      void onSaveSettings(latestDraftRef.current).catch((err) => {
        setStatusMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      });
    }, 300);
  };

  const updateAppearance = (
    updater: (prev: AppearanceSettings) => AppearanceSettings,
    immediate = true
  ) => {
    setDraft((prev) => {
      const next: VaultSettings = {
        ...prev,
        appearance: updater(prev.appearance),
      };
      if (immediate) {
        void commitNow(next);
      } else {
        commitDebounced();
      }
      return next;
    });
  };

  const updateNotifications = (
    updater: (prev: NotificationSettings) => NotificationSettings
  ) => {
    setDraft((prev) => {
      const next: VaultSettings = {
        ...prev,
        notifications: updater(prev.notifications),
      };
      void commitNow(next);
      return next;
    });
  };

  const updateGraph = (
    updater: (prev: GraphSettings) => GraphSettings,
    immediate = true
  ) => {
    setDraft((prev) => {
      const next: VaultSettings = {
        ...prev,
        graph: updater(prev.graph),
      };
      if (immediate) {
        void commitNow(next);
      } else {
        commitDebounced();
      }
      return next;
    });
  };

  const updateAi = (updater: (prev: AiProviderConfig) => AiProviderConfig) => {
    setDraft((prev) => ({
      ...prev,
      ai: updater(prev.ai),
    }));
  };

  const handleProviderChange = (nextProvider: AiProviderKind) => {
    updateAi((prev) => {
      let nextUrl = prev.base_url;
      if (
        nextProvider === "open_ai_compat" &&
        prev.base_url.trim() === DEFAULT_OLLAMA_URL
      ) {
        nextUrl = DEFAULT_OPENAI_COMPAT_URL;
      } else if (
        nextProvider === "ollama" &&
        prev.base_url.trim() === DEFAULT_OPENAI_COMPAT_URL
      ) {
        nextUrl = DEFAULT_OLLAMA_URL;
      }
      return {
        ...prev,
        provider: nextProvider,
        base_url: nextUrl,
      };
    });
  };

  const handleSaveAi = async () => {
    const cleaned: AiProviderConfig = {
      ...draft.ai,
      base_url: draft.ai.base_url.trim() || DEFAULT_OLLAMA_URL,
      model: draft.ai.model.trim() || "qwen2.5:7b",
      api_key: draft.ai.api_key?.trim() ? draft.ai.api_key.trim() : null,
      embedding_model:
        draft.ai.embedding_model.trim() || "nomic-embed-text",
    };
    const next = { ...draft, ai: cleaned };
    setDraft(next);
    await commitNow(next, "Local AI configuration saved.");
  };

  const handleTest = async () => {
    setTesting(true);
    setStatusMessage(null);
    try {
      await onTestConnection();
      setStatusMessage({
        kind: "success",
        text: "Connection check completed.",
      });
    } catch (err) {
      setStatusMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleRebuild = async () => {
    setRebuilding(true);
    setStatusMessage(null);
    try {
      const count = await onRebuildEmbeddings();
      setStatusMessage({
        kind: "success",
        text: `Vector index rebuilt for ${count} ${count === 1 ? "node" : "nodes"}.`,
      });
    } catch (err) {
      setStatusMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRebuilding(false);
    }
  };

  const handleToggleBridge = async () => {
    if (bridgeBusy) return;
    const nextEnabled = !draft.wallpaper_bridge_enabled;
    setBridgeBusy(true);
    setStatusMessage(null);
    try {
      await onToggleWallpaperBridge(nextEnabled);
      setDraft((prev) => ({
        ...prev,
        wallpaper_bridge_enabled: nextEnabled,
      }));
    } catch (err) {
      setStatusMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleDisconnectAndQuit = async () => {
    if (bridgeBusy) return;
    setBridgeBusy(true);
    setStatusMessage(null);
    try {
      await onDisableWallpaperBridgeAndQuit();
    } catch (err) {
      setStatusMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
      setBridgeBusy(false);
    }
  };

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "appearance",
      label: "Appearance & Colors",
      icon: <Palette className="h-4 w-4" />,
    },
    {
      id: "notifications",
      label: "Notifications & Badges",
      icon: <Bell className="h-4 w-4" />,
    },
    {
      id: "graph",
      label: "Graph & Clustering",
      icon: <Network className="h-4 w-4" />,
    },
    {
      id: "ai",
      label: "Local AI & Embeddings",
      icon: <Cpu className="h-4 w-4" />,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[color:var(--text-primary)] shadow-2xl"
      >
        {/* Top Header */}
        <div className="flex items-center justify-between border-b border-[color:var(--border-subtle)] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[color:var(--text-primary)]">
              Synapse Settings
            </h2>
            <p className="text-[11px] text-[color:var(--text-muted)]">
              Personalize themes, colors, AI activity indicators, graph clustering, and local models. Saved to{" "}
              <span className="font-mono">.synapse/settings.json</span>.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {saving && (
              <span className="text-[11px] text-[color:var(--text-muted)]">Saving...</span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[color:var(--text-muted)] transition hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
              title="Close Settings (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Two-column body */}
        <div className="flex min-h-0 flex-1">
          {/* Left Navigation */}
          <nav className="w-56 shrink-0 border-r border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-3 space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setStatusMessage(null);
                  }}
                  style={
                    active
                      ? {
                          backgroundColor: "var(--accent-soft)",
                          borderColor: "var(--accent-border)",
                          color: "var(--accent)",
                        }
                      : undefined
                  }
                  className={`flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-xs font-medium transition ${
                    active
                      ? ""
                      : "border-transparent text-[color:var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Scrollable Content */}
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            {statusMessage && (
              <div
                className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${
                  statusMessage.kind === "success"
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                    : "border-rose-500/40 bg-rose-500/15 text-rose-200"
                }`}
              >
                {statusMessage.kind === "success" ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span>{statusMessage.text}</span>
              </div>
            )}

            {/* TAB 1: APPEARANCE */}
            {activeTab === "appearance" && (
              <div className="space-y-6">
                {/* Theme Presets */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2.5">
                    Color Theme
                  </h3>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {THEME_PRESETS.map((preset) => {
                      const selected =
                        draft.appearance.theme_preset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            updateAppearance((prev) => ({
                              ...prev,
                              theme_preset: preset.id,
                              accent_color: preset.defaultAccent,
                            }))
                          }
                          style={
                            selected
                              ? {
                                  borderColor: "var(--accent)",
                                  boxShadow: "0 0 0 1px var(--accent-border)",
                                }
                              : undefined
                          }
                          className={`flex flex-col rounded-xl border p-3 text-left transition ${
                            selected
                              ? "bg-[var(--bg-elevated)]"
                              : "border-[color:var(--border-subtle)] bg-[var(--bg-primary)] hover:bg-[var(--bg-elevated)]"
                          }`}
                        >
                          <div className="flex items-center justify-between w-full mb-2">
                            <span className="font-semibold text-[color:var(--text-primary)]">
                              {preset.name}
                            </span>
                            {selected && (
                              <Check
                                className="h-3.5 w-3.5"
                                style={{ color: "var(--accent)" }}
                              />
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 mb-2">
                            <span
                              className="h-4 w-4 rounded-full border border-[color:var(--border-subtle)]"
                              style={{ backgroundColor: preset.bgPrimary }}
                              title="Primary background"
                            />
                            <span
                              className="h-4 w-4 rounded-full border border-[color:var(--border-subtle)]"
                              style={{ backgroundColor: preset.bgSurface }}
                              title="Panel surface"
                            />
                            <span
                              className="h-4 w-4 rounded-full border border-[color:var(--border-subtle)]"
                              style={{ backgroundColor: preset.bgElevated }}
                              title="Elevated surface"
                            />
                            <span
                              className="h-4 w-4 rounded-full border border-[color:var(--border-subtle)]"
                              style={{ backgroundColor: preset.defaultAccent }}
                              title="Default accent"
                            />
                          </div>
                          <p className="text-[11px] text-[color:var(--text-muted)] leading-snug">
                            {preset.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Accent Color */}
                <div className="rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-xs font-semibold text-[color:var(--text-primary)]">
                        Accent Color
                      </h3>
                      <p className="text-[11px] text-[color:var(--text-muted)]">
                        Used for wikilinks, active highlights, and interactive controls.
                      </p>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <span className="font-mono text-[11px] text-[color:var(--text-muted)]">
                        {draft.appearance.accent_color}
                      </span>
                      <input
                        type="color"
                        value={draft.appearance.accent_color}
                        onChange={(e) =>
                          updateAppearance(
                            (prev) => ({
                              ...prev,
                              accent_color: e.target.value,
                            }),
                            false
                          )
                        }
                        className="h-7 w-9 cursor-pointer rounded border border-[color:var(--border-subtle)] bg-transparent p-0.5"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {ACCENT_PRESETS.map((preset) => {
                      const active =
                        draft.appearance.accent_color.toLowerCase() ===
                        preset.hex.toLowerCase();
                      return (
                        <button
                          key={preset.hex}
                          type="button"
                          onClick={() =>
                            updateAppearance((prev) => ({
                              ...prev,
                              accent_color: preset.hex,
                            }))
                          }
                          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                            active
                              ? "border-[color:var(--accent)] bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                              : "border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-[color:var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                          }`}
                        >
                          <span
                            className="h-3 w-3 rounded-full"
                            style={{ backgroundColor: preset.hex }}
                          />
                          <span>{preset.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Graph Node Colors */}
                <div className="rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-xs font-semibold text-[color:var(--text-primary)]">
                        Graph Node Type Colors
                      </h3>
                      <p className="text-[11px] text-[color:var(--text-muted)]">
                        Customize node colors across Global Graph and Local Graph.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        updateAppearance((prev) => ({
                          ...prev,
                          graph_node_colors: { ...DEFAULT_NODE_TYPE_COLORS },
                        }))
                      }
                      className="flex items-center gap-1 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[color:var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Reset Colors</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {NODE_TYPE_ROWS.map((row) => {
                      const colorVal =
                        draft.appearance.graph_node_colors[row.type] ??
                        DEFAULT_NODE_TYPE_COLORS[row.type];
                      return (
                        <label
                          key={row.type}
                          className="flex items-center justify-between rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 cursor-pointer"
                        >
                          <div>
                            <div className="font-medium text-[color:var(--text-primary)]">
                              {row.label}
                            </div>
                            <div className="text-[10px] text-[color:var(--text-muted)]">
                              {row.hint}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-[color:var(--text-muted)]">
                              {colorVal}
                            </span>
                            <input
                              type="color"
                              value={colorVal}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateAppearance(
                                  (prev) => ({
                                    ...prev,
                                    graph_node_colors: {
                                      ...prev.graph_node_colors,
                                      [row.type]: val,
                                    },
                                  }),
                                  false
                                );
                              }}
                              className="h-6 w-8 cursor-pointer rounded border border-[color:var(--border-subtle)] bg-transparent p-0.5"
                            />
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Typography & Density */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[color:var(--text-primary)]">
                        Editor Font Size
                      </span>
                      <span className="font-mono text-[11px] text-[color:var(--text-muted)]">
                        {draft.appearance.editor_font_size}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={20}
                      step={1}
                      value={draft.appearance.editor_font_size}
                      onChange={(e) =>
                        updateAppearance(
                          (prev) => ({
                            ...prev,
                            editor_font_size: Number(e.target.value),
                          }),
                          false
                        )
                      }
                      className="w-full accent-amber-500"
                    />
                  </div>

                  <div className="rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-4 space-y-2">
                    <span className="block font-semibold text-[color:var(--text-primary)]">
                      UI Density
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {(["comfortable", "compact"] as const).map((mode) => {
                        const active = draft.appearance.ui_density === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={() =>
                              updateAppearance((prev) => ({
                                ...prev,
                                ui_density: mode,
                              }))
                            }
                            style={
                              active
                                ? {
                                    borderColor: "var(--accent)",
                                    backgroundColor: "var(--accent-soft)",
                                    color: "var(--accent)",
                                  }
                                : undefined
                            }
                            className={`rounded-lg border px-3 py-1.5 capitalize transition ${
                              active
                                ? "font-semibold"
                                : "border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-[color:var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                            }`}
                          >
                            {mode}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: NOTIFICATIONS & BADGES */}
            {activeTab === "notifications" && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
                    AI Activity &amp; Sync Indicators
                  </h3>
                  <p className="text-[11px] text-[color:var(--text-muted)] mt-1">
                    Control status lights and badges across the Sidebar, Editor, and Knowledge Graph.
                  </p>
                </div>

                <div className="rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] divide-y divide-[color:var(--border-subtle)]">
                  <label className="flex cursor-pointer items-center justify-between gap-4 p-4">
                    <div>
                      <div className="font-semibold text-slate-100">
                        Show AI-modified indicators (24h)
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Display the glowing indicator dot in the Sidebar, the &ldquo;AI-modified (24h)&rdquo; editor pill, and the 24h halo ring on Graph nodes edited by MCP or Ollama.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.notifications.show_ai_modified_indicators}
                      onChange={(e) =>
                        updateNotifications((prev) => ({
                          ...prev,
                          show_ai_modified_indicators: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 shrink-0 accent-amber-500"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-4 p-4">
                    <div>
                      <div className="font-semibold text-slate-100">
                        Show &ldquo;Synced via MCP&rdquo; live badge
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Briefly show a confirmation pill in the editor toolbar whenever an external MCP agent updates the open note on disk.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.notifications.show_mcp_sync_badge}
                      onChange={(e) =>
                        updateNotifications((prev) => ({
                          ...prev,
                          show_mcp_sync_badge: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 shrink-0 accent-amber-500"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-4 p-4">
                    <div>
                      <div className="font-semibold text-slate-100">
                        Show Agent Inbox pulse ring on Graph
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Animate a pulsing amber ring around protected nodes awaiting approval in Agent Inbox.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.notifications.show_inbox_pulse_ring}
                      onChange={(e) =>
                        updateNotifications((prev) => ({
                          ...prev,
                          show_inbox_pulse_ring: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 shrink-0 accent-amber-500"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* TAB 3: GRAPH & CLUSTERING */}
            {activeTab === "graph" && (
              <div className="space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Graph Layout &amp; Project Clustering
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-1">
                      These settings sync automatically with the Graph overlay and persist across restarts.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateGraph(() => ({
                        ...DEFAULT_GRAPH_SETTINGS,
                        visible_types: { ...DEFAULT_GRAPH_SETTINGS.visible_types },
                      }))
                    }
                    className="flex items-center gap-1.5 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 text-[11px] text-[color:var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset Graph Defaults</span>
                  </button>
                </div>

                <div className="rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-4 space-y-4">
                  <label className="flex cursor-pointer items-center justify-between">
                    <div>
                      <div className="font-medium text-[color:var(--text-primary)]">
                        Show project cluster halos
                      </div>
                      <div className="text-[11px] text-[color:var(--text-muted)]">
                        Draw soft translucent constellation zones around project groups on the Global Graph.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.graph.show_cluster_halos}
                      onChange={(e) =>
                        updateGraph((prev) => ({
                          ...prev,
                          show_cluster_halos: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 accent-amber-500"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between border-t border-[color:var(--border-subtle)] pt-3">
                    <div>
                      <div className="font-medium text-[color:var(--text-primary)]">
                        Show directional link arrows
                      </div>
                      <div className="text-[11px] text-[color:var(--text-muted)]">
                        Display arrowheads showing outgoing [[wikilink]] direction.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.graph.show_arrows}
                      onChange={(e) =>
                        updateGraph((prev) => ({
                          ...prev,
                          show_arrows: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 accent-amber-500"
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-4 border-t border-[color:var(--border-subtle)] pt-4 sm:grid-cols-2">
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-200 font-medium">
                          Cluster Force (Project Grouping)
                        </span>
                        <span className="font-mono text-slate-400">
                          {draft.graph.cluster_force.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={draft.graph.cluster_force}
                        onChange={(e) =>
                          updateGraph(
                            (prev) => ({
                              ...prev,
                              cluster_force: Number(e.target.value),
                            }),
                            false
                          )
                        }
                        className="w-full accent-amber-500"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-200 font-medium">
                          Link Force
                        </span>
                        <span className="font-mono text-slate-400">
                          {draft.graph.link_force.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.05}
                        max={1.5}
                        step={0.05}
                        value={draft.graph.link_force}
                        onChange={(e) =>
                          updateGraph(
                            (prev) => ({
                              ...prev,
                              link_force: Number(e.target.value),
                            }),
                            false
                          )
                        }
                        className="w-full accent-amber-500"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-200 font-medium">
                          Link Distance
                        </span>
                        <span className="font-mono text-slate-400">
                          {Math.round(draft.graph.link_distance)}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={220}
                        step={5}
                        value={draft.graph.link_distance}
                        onChange={(e) =>
                          updateGraph(
                            (prev) => ({
                              ...prev,
                              link_distance: Number(e.target.value),
                            }),
                            false
                          )
                        }
                        className="w-full accent-amber-500"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-200 font-medium">
                          Repel Force
                        </span>
                        <span className="font-mono text-slate-400">
                          {Math.round(draft.graph.repel_force)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={50}
                        max={800}
                        step={10}
                        value={draft.graph.repel_force}
                        onChange={(e) =>
                          updateGraph(
                            (prev) => ({
                              ...prev,
                              repel_force: Number(e.target.value),
                            }),
                            false
                          )
                        }
                        className="w-full accent-amber-500"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-200 font-medium">
                          Center Force
                        </span>
                        <span className="font-mono text-slate-400">
                          {draft.graph.center_force.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={draft.graph.center_force}
                        onChange={(e) =>
                          updateGraph(
                            (prev) => ({
                              ...prev,
                              center_force: Number(e.target.value),
                            }),
                            false
                          )
                        }
                        className="w-full accent-amber-500"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-200 font-medium">
                          Local Graph Depth
                        </span>
                        <span className="font-mono text-slate-400">
                          {draft.graph.local_depth} {draft.graph.local_depth === 1 ? "hop" : "hops"}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={3}
                        step={1}
                        value={draft.graph.local_depth}
                        onChange={(e) =>
                          updateGraph(
                            (prev) => ({
                              ...prev,
                              local_depth: Number(e.target.value),
                            }),
                            false
                          )
                        }
                        className="w-full accent-amber-500"
                      />
                    </div>
                  </div>
                </div>

                {/* Wallpaper Engine Live Bridge */}
                <div className="rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Radio className="h-3.5 w-3.5 text-cyan-400" />
                        <h3 className="text-xs font-semibold text-[color:var(--text-primary)]">
                          Wallpaper Engine Live Bridge
                        </h3>
                      </div>
                      <p className="text-[11px] text-[color:var(--text-muted)] mt-1">
                        Streams live graph updates to the desktop wallpaper and keeps a system tray icon active when enabled. Turn OFF for zero open ports and immediate exit on window close.
                      </p>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={draft.wallpaper_bridge_enabled}
                      disabled={bridgeBusy}
                      onClick={() => void handleToggleBridge()}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 shrink-0 ${
                        draft.wallpaper_bridge_enabled
                          ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                          : "border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-[color:var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          draft.wallpaper_bridge_enabled
                            ? "bg-emerald-400"
                            : "bg-slate-500"
                        }`}
                      />
                      <span>
                        {bridgeBusy
                          ? "Updating..."
                          : draft.wallpaper_bridge_enabled
                          ? "ON"
                          : "OFF"}
                      </span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--border-subtle)] pt-3">
                    <div className="flex items-center gap-2 text-[11px]">
                      <span
                        className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                          draft.wallpaper_bridge_enabled
                            ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]"
                            : "bg-slate-500"
                        }`}
                      />
                      <span
                        className={
                          draft.wallpaper_bridge_enabled
                            ? "font-medium text-emerald-300"
                            : "text-[color:var(--text-muted)]"
                        }
                      >
                        {draft.wallpaper_bridge_enabled
                          ? "Active on 127.0.0.1:3846"
                          : "Stopped — zero background services"}
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={bridgeBusy}
                      onClick={() => void handleDisconnectAndQuit()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                    >
                      <Power className="h-3.5 w-3.5" />
                      <span>Disconnect API &amp; Quit Synapse</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: LOCAL AI & EMBEDDINGS */}
            {activeTab === "ai" && (
              <div className="space-y-4">
                {/* Live Status Card */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        ollamaStatus.online ? "bg-emerald-400" : "bg-rose-400"
                      }`}
                    />
                    <div>
                      <div className="font-medium text-[color:var(--text-primary)]">
                        {ollamaStatus.online ? "Server Online" : "Server Offline"}
                      </div>
                      <div className="text-[10px] text-[color:var(--text-muted)]">
                        {ollamaStatus.online
                          ? `${ollamaStatus.models.length} discovered ${
                              ollamaStatus.models.length === 1 ? "model" : "models"
                            } at ${ollamaStatus.base_url}`
                          : ollamaStatus.error ||
                            `Unable to reach ${ollamaStatus.base_url}`}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void handleTest()}
                    className="flex items-center gap-1.5 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] font-medium text-[color:var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <Activity
                      className={`h-3.5 w-3.5 text-cyan-400 ${
                        testing ? "animate-pulse" : ""
                      }`}
                    />
                    <span>{testing ? "Testing..." : "Test Connection"}</span>
                  </button>
                </div>

                {/* Provider Selection */}
                <div>
                  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
                    Provider Protocol
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleProviderChange("ollama")}
                      className={`rounded-lg border px-3 py-2 text-left transition ${
                        draft.ai.provider === "ollama"
                          ? "border-amber-500/60 bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                          : "border-[color:var(--border-subtle)] bg-[var(--bg-primary)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                      }`}
                    >
                      <div className="font-semibold">Ollama Native</div>
                      <div className="text-[10px] text-[color:var(--text-muted)]">
                        /api/chat, /api/tags &amp; /api/embed
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleProviderChange("open_ai_compat")}
                      className={`rounded-lg border px-3 py-2 text-left transition ${
                        draft.ai.provider === "open_ai_compat"
                          ? "border-amber-500/60 bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                          : "border-[color:var(--border-subtle)] bg-[var(--bg-primary)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                      }`}
                    >
                      <div className="font-semibold">OpenAI-Compatible</div>
                      <div className="text-[10px] text-[color:var(--text-muted)]">
                        LM Studio, vLLM, llama.cpp (/v1)
                      </div>
                    </button>
                  </div>
                </div>

                {/* Endpoint & Model */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[color:var(--text-secondary)]">
                      Base URL
                    </span>
                    <input
                      type="text"
                      value={draft.ai.base_url}
                      onChange={(e) =>
                        updateAi((prev) => ({
                          ...prev,
                          base_url: e.target.value,
                        }))
                      }
                      placeholder={DEFAULT_OLLAMA_URL}
                      className="w-full rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 font-mono text-xs text-[color:var(--text-primary)] focus:border-amber-500/60 focus:outline-none"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[color:var(--text-secondary)]">
                      Chat Model
                    </span>
                    <input
                      type="text"
                      value={draft.ai.model}
                      onChange={(e) =>
                        updateAi((prev) => ({ ...prev, model: e.target.value }))
                      }
                      placeholder="qwen2.5:7b"
                      className="w-full rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 font-mono text-xs text-[color:var(--text-primary)] focus:border-amber-500/60 focus:outline-none"
                    />
                  </label>
                </div>

                {ollamaStatus.models.length > 0 && (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-[color:var(--text-muted)]">
                      Discovered Models (Quick Select)
                    </span>
                    <select
                      value={
                        ollamaStatus.models.includes(draft.ai.model)
                          ? draft.ai.model
                          : ""
                      }
                      onChange={(e) => {
                        if (e.target.value) {
                          updateAi((prev) => ({
                            ...prev,
                            model: e.target.value,
                          }));
                        }
                      }}
                      className="w-full rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 text-xs text-[color:var(--text-primary)] focus:border-amber-500/60 focus:outline-none"
                    >
                      <option
                        value=""
                        className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                      >
                        -- Select a discovered model --
                      </option>
                      {ollamaStatus.models.map((m) => (
                        <option
                          key={m}
                          value={m}
                          className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                        >
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {/* API Key & Temperature */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[color:var(--text-secondary)]">
                      API Key (Optional)
                    </span>
                    <input
                      type="password"
                      value={draft.ai.api_key ?? ""}
                      onChange={(e) =>
                        updateAi((prev) => ({
                          ...prev,
                          api_key: e.target.value || null,
                        }))
                      }
                      placeholder={
                        draft.ai.provider === "ollama"
                          ? "Not required for local Ollama"
                          : "Bearer token if required"
                      }
                      className="w-full rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 text-xs text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] focus:border-amber-500/60 focus:outline-none"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="font-medium text-[color:var(--text-secondary)]">
                        Temperature
                      </span>
                      <span className="font-mono text-[color:var(--text-muted)]">
                        {draft.ai.temperature.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.2}
                      step={0.05}
                      value={draft.ai.temperature}
                      onChange={(e) =>
                        updateAi((prev) => ({
                          ...prev,
                          temperature: Number(e.target.value),
                        }))
                      }
                      className="mt-2 w-full accent-amber-500"
                    />
                  </label>
                </div>

                {/* Context Injection Toggles */}
                <div className="space-y-2 rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
                    <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                    <span>Automatic Context Injection</span>
                  </div>
                  <label className="flex cursor-pointer items-center justify-between pt-1">
                    <div>
                      <div className="text-[color:var(--text-primary)]">Inject Core Context</div>
                      <div className="text-[10px] text-[color:var(--text-muted)]">
                        Include brain.md and philosophy.md in the system prompt
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.ai.inject_core_context}
                      onChange={(e) =>
                        updateAi((prev) => ({
                          ...prev,
                          inject_core_context: e.target.checked,
                        }))
                      }
                      className="accent-amber-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between border-t border-[color:var(--border-subtle)] pt-2">
                    <div>
                      <div className="text-[color:var(--text-primary)]">Inject Active File</div>
                      <div className="text-[10px] text-[color:var(--text-muted)]">
                        Attach the currently focused editor note to chat turns
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.ai.inject_active_file}
                      onChange={(e) =>
                        updateAi((prev) => ({
                          ...prev,
                          inject_active_file: e.target.checked,
                        }))
                      }
                      className="accent-amber-500"
                    />
                  </label>
                </div>

                {/* Embeddings & Vector Index */}
                <div className="space-y-3 rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
                      <Database className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Hybrid Vector Embeddings</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.ai.embeddings_enabled}
                      onChange={(e) =>
                        updateAi((prev) => ({
                          ...prev,
                          embeddings_enabled: e.target.checked,
                        }))
                      }
                      className="accent-emerald-500"
                    />
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                    <label className="block flex-1 space-y-1">
                      <span className="text-[11px] text-[color:var(--text-muted)]">
                        Embedding Model
                      </span>
                      <input
                        type="text"
                        value={draft.ai.embedding_model}
                        onChange={(e) =>
                          updateAi((prev) => ({
                            ...prev,
                            embedding_model: e.target.value,
                          }))
                        }
                        placeholder="nomic-embed-text"
                        className="w-full rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-xs text-[color:var(--text-primary)] focus:border-emerald-500/60 focus:outline-none"
                      />
                    </label>

                    <button
                      type="button"
                      disabled={rebuilding}
                      onClick={() => void handleRebuild()}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${rebuilding ? "animate-spin" : ""}`}
                      />
                      <span>
                        {rebuilding ? "Rebuilding..." : "Rebuild Vector Index"}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveAi()}
                    className="flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/20 px-4 py-1.5 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/30 disabled:opacity-40"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{saving ? "Saving..." : "Save Local AI Config"}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SettingsView;
