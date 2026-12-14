import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Compartment,
  EditorSelection,
  EditorState,
  RangeSetBuilder,
} from "@codemirror/state";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  autocompletion,
  completionKeymap,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns,
  Eye,
  FileCode2,
  Lock,
  LockOpen,
  Plus,
  Save,
  Tag,
  X,
} from "lucide-react";
import type {
  EditorViewMode,
  Frontmatter,
  NodeStatus,
  NodeSummary,
  NodeType,
  NotificationSettings,
  Priority,
  VaultNode,
} from "../../types/synapse";
import { checkPathExists } from "../../lib/tauri";
import { DEFAULT_NOTIFICATIONS } from "../../lib/theme";
import { renderMarkdownToSafeHtml } from "./markdownPreview";

export interface MarkdownEditorProps {
  node: VaultNode | null;
  allNodes: NodeSummary[];
  notifications?: NotificationSettings;
  viewMode?: EditorViewMode;
  propsExpanded?: boolean;
  onViewModeChange?: (mode: EditorViewMode) => void;
  onPropsExpandedChange?: (expanded: boolean) => void;
  onSave: (
    relativePath: string,
    frontmatter: Frontmatter,
    body: string
  ) => Promise<void>;
  onNavigateWikilink: (targetIdOrPath: string, openInSplit?: boolean) => void;
}

const cmThemeCompartment = new Compartment();

function getCodeMirrorThemeExtension() {
  const isLight =
    typeof document !== "undefined" &&
    document.documentElement.dataset.theme === "light";
  if (isLight) {
    return [
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      EditorView.theme(
        {
          "&": {
            backgroundColor: "var(--bg-primary)",
            color: "var(--text-primary)",
          },
          ".cm-gutters": {
            backgroundColor: "var(--bg-primary)",
            color: "var(--text-muted)",
            borderRight: "1px solid var(--border-subtle)",
          },
          ".cm-activeLine": {
            backgroundColor: "var(--bg-elevated)",
          },
          ".cm-activeLineGutter": {
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
          },
          ".cm-cursor, .cm-dropCursor": {
            borderLeftColor: "var(--text-primary)",
          },
          "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
            backgroundColor: "var(--accent-soft)",
          },
        },
        { dark: false }
      ),
    ];
  }
  return oneDark;
}

const WIKILINK_MATCH_RE = /\[\[([^\]|\r\n]+?)(?:\|([^\]\r\n]+?))?\]\]/g;

function buildWikilinkDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    WIKILINK_MATCH_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WIKILINK_MATCH_RE.exec(text)) !== null) {
      const start = from + m.index;
      const end = start + m[0].length;
      const target = m[1].trim();
      builder.add(
        start,
        end,
        Decoration.mark({
          class: "cm-wikilink-token",
          attributes: {
            "data-wikilink": target,
            title: `Ctrl+Click to open [[${target}]] (Ctrl+Shift+Click for split)`,
          },
        })
      );
    }
  }
  return builder.finish();
}

const wikilinkHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildWikilinkDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildWikilinkDecorations(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);

export const MarkdownEditor: React.FC<MarkdownEditorProps> = ({
  node,
  allNodes,
  notifications = DEFAULT_NOTIFICATIONS,
  viewMode: controlledViewMode,
  propsExpanded: controlledPropsExpanded,
  onViewModeChange,
  onPropsExpandedChange,
  onSave,
  onNavigateWikilink,
}) => {
  const [frontmatter, setFrontmatter] = useState<Frontmatter | null>(null);
  const [frontmatterNodePath, setFrontmatterNodePath] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [localViewMode, setLocalViewMode] = useState<EditorViewMode>("split");
  const [localPropsExpanded, setLocalPropsExpanded] = useState(true);
  const viewMode = controlledViewMode ?? localViewMode;
  const propsExpanded = controlledPropsExpanded ?? localPropsExpanded;
  const [tagInput, setTagInput] = useState("");
  const [isDirty, setIsDirty] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [mcpSyncNotice, setMcpSyncNotice] = useState(false);
  const [projectPathExists, setProjectPathExists] = useState<boolean | null>(null);

  const cmHostRef = useRef<HTMLDivElement | null>(null);
  const cmViewRef = useRef<EditorView | null>(null);
  const allNodesRef = useRef<NodeSummary[]>(allNodes);
  const navRef = useRef(onNavigateWikilink);
  const saveFnRef = useRef<() => Promise<void>>(async () => {});
  const autoSaveTimerRef = useRef<number | null>(null);
  const mcpSyncTimerRef = useRef<number | null>(null);
  const loadedPathRef = useRef<string | null>(null);
  const loadedHashRef = useRef<string | null>(null);
  const bodyRef = useRef(body);
  const suppressCmChangeRef = useRef(false);
  const lastCheckedNodePathRef = useRef<string | null>(null);
  const checkSeqRef = useRef(0);

  const handleSetViewMode = (mode: EditorViewMode) => {
    if (onViewModeChange) {
      onViewModeChange(mode);
    } else {
      setLocalViewMode(mode);
    }
  };

  const handleTogglePropsExpanded = () => {
    const next = !propsExpanded;
    if (onPropsExpandedChange) {
      onPropsExpandedChange(next);
    } else {
      setLocalPropsExpanded(next);
    }
  };

  allNodesRef.current = allNodes;
  navRef.current = onNavigateWikilink;
  bodyRef.current = body;

  // Clear MCP sync notice timer on unmount
  useEffect(() => {
    return () => {
      if (mcpSyncTimerRef.current !== null) {
        window.clearTimeout(mcpSyncTimerRef.current);
        mcpSyncTimerRef.current = null;
      }
    };
  }, []);

  // Sync local editor state when switching nodes or receiving external non-dirty update
  useEffect(() => {
    if (!node) {
      if (mcpSyncTimerRef.current !== null) {
        window.clearTimeout(mcpSyncTimerRef.current);
        mcpSyncTimerRef.current = null;
      }
      loadedPathRef.current = null;
      loadedHashRef.current = null;
      bodyRef.current = "";
      setFrontmatter(null);
      setFrontmatterNodePath(null);
      setBody("");
      setIsDirty(false);
      setSaveState("idle");
      setMcpSyncNotice(false);
      return;
    }

    const isSameNode = loadedPathRef.current === node.relative_path;
    if (!isSameNode) {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      if (mcpSyncTimerRef.current !== null) {
        window.clearTimeout(mcpSyncTimerRef.current);
        mcpSyncTimerRef.current = null;
      }
      loadedPathRef.current = node.relative_path;
      loadedHashRef.current = node.content_hash;
      bodyRef.current = node.content;
      setFrontmatter({ ...node.frontmatter });
      setFrontmatterNodePath(node.relative_path);
      setBody(node.content);
      setIsDirty(false);
      setSaveState("idle");
      setSaveError(null);
      setMcpSyncNotice(false);

      if (cmViewRef.current) {
        suppressCmChangeRef.current = true;
        cmViewRef.current.dispatch({
          changes: {
            from: 0,
            to: cmViewRef.current.state.doc.length,
            insert: node.content,
          },
          selection: EditorSelection.cursor(0),
        });
        suppressCmChangeRef.current = false;
      }
    } else if (!isDirty && node.content_hash !== loadedHashRef.current) {
      loadedHashRef.current = node.content_hash;
      bodyRef.current = node.content;
      setFrontmatter({ ...node.frontmatter });
      setFrontmatterNodePath(node.relative_path);
      setBody(node.content);
      if (cmViewRef.current && cmViewRef.current.state.doc.toString() !== node.content) {
        const view = cmViewRef.current;
        const scrollTop = view.scrollDOM.scrollTop;
        const scrollLeft = view.scrollDOM.scrollLeft;
        const maxLen = node.content.length;
        const sel = view.state.selection.main;
        const anchor = Math.min(sel.anchor, maxLen);
        const head = Math.min(sel.head, maxLen);

        suppressCmChangeRef.current = true;
        view.dispatch({
          changes: {
            from: 0,
            to: view.state.doc.length,
            insert: node.content,
          },
          selection: EditorSelection.range(anchor, head),
          scrollIntoView: false,
        });
        suppressCmChangeRef.current = false;

        window.requestAnimationFrame(() => {
          if (cmViewRef.current === view) {
            view.scrollDOM.scrollTop = scrollTop;
            view.scrollDOM.scrollLeft = scrollLeft;
          }
        });
      }

      if (node.frontmatter.last_modified_by === "mcp") {
        if (mcpSyncTimerRef.current !== null) {
          window.clearTimeout(mcpSyncTimerRef.current);
        }
        setMcpSyncNotice(true);
        mcpSyncTimerRef.current = window.setTimeout(() => {
          setMcpSyncNotice(false);
          mcpSyncTimerRef.current = null;
        }, 3000);
      }
    }
  }, [node, isDirty]);

  // Check whether project_path exists on this machine (immediate on node load, 250ms debounced while typing)
  useEffect(() => {
    const nodePath = node?.relative_path ?? null;
    if (!nodePath) {
      checkSeqRef.current += 1;
      lastCheckedNodePathRef.current = null;
      setProjectPathExists(null);
      return;
    }

    if (frontmatterNodePath !== nodePath) {
      checkSeqRef.current += 1;
      return;
    }

    const trimmed = (frontmatter?.project_path ?? "").trim();
    if (!trimmed) {
      checkSeqRef.current += 1;
      lastCheckedNodePathRef.current = nodePath;
      setProjectPathExists(null);
      return;
    }

    const seq = ++checkSeqRef.current;
    const nodeChanged = lastCheckedNodePathRef.current !== nodePath;
    lastCheckedNodePathRef.current = nodePath;

    const runCheck = () => {
      void checkPathExists(trimmed)
        .then((exists) => {
          if (seq === checkSeqRef.current) {
            setProjectPathExists(exists);
          }
        })
        .catch(() => {
          if (seq === checkSeqRef.current) {
            setProjectPathExists(null);
          }
        });
    };

    if (nodeChanged) {
      runCheck();
      return;
    }

    const timer = window.setTimeout(runCheck, 250);
    return () => window.clearTimeout(timer);
  }, [node?.relative_path, frontmatterNodePath, frontmatter?.project_path]);

  const performSave = useCallback(async () => {
    if (!node || !frontmatter) return;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    setSaveState("saving");
    setSaveError(null);
    try {
      await onSave(node.relative_path, frontmatter, body);
      setIsDirty(false);
      setSaveState("saved");
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  }, [node, frontmatter, body, onSave]);

  saveFnRef.current = performSave;

  // Debounced auto-save when dirty
  useEffect(() => {
    if (!isDirty || !node || !frontmatter) return;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      void saveFnRef.current();
    }, 1400);
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [isDirty, body, frontmatter, node]);

  const hasFrontmatter = Boolean(frontmatter);

  // Mount CodeMirror 6 once when editor host is visible
  useEffect(() => {
    if (!cmHostRef.current || viewMode === "preview" || !node || !hasFrontmatter) {
      if (cmViewRef.current) {
        cmViewRef.current.destroy();
        cmViewRef.current = null;
      }
      return;
    }

    if (cmViewRef.current) {
      return;
    }

    const wikilinkSource = (
      context: CompletionContext
    ): CompletionResult | null => {
      const lineBefore = context.matchBefore(/\[\[[^\[\]\n]*$/);
      if (!lineBefore) return null;
      const typed = lineBefore.text.slice(2).toLowerCase();
      const after = context.state.sliceDoc(context.pos, context.pos + 2);
      const hasClosing = after === "]]";

      const options = allNodesRef.current
        .filter(
          (n) =>
            n.id.toLowerCase().includes(typed) ||
            n.title.toLowerCase().includes(typed) ||
            n.relative_path.toLowerCase().includes(typed)
        )
        .slice(0, 25)
        .map((n) => ({
          label: n.id,
          displayLabel: `${n.title}  [[${n.id}]]`,
          detail: n.node_type,
          info: n.description || n.relative_path,
          apply: hasClosing ? n.id : `${n.id}]]`,
          boost: n.node_type === "core" ? 2 : 0,
        }));

      return {
        from: lineBefore.from + 2,
        options,
        validFor: /^[^\[\]\n]*$/,
      };
    };

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        run: () => {
          void saveFnRef.current();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: bodyRef.current,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        markdown(),
        cmThemeCompartment.of(getCodeMirrorThemeExtension()),
        EditorView.lineWrapping,
        wikilinkHighlighter,
        autocompletion({
          override: [wikilinkSource],
          activateOnTyping: true,
        }),
        saveKeymap,
        keymap.of([...defaultKeymap, ...historyKeymap, ...completionKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressCmChangeRef.current) {
            setBody(update.state.doc.toString());
            setIsDirty(true);
            setSaveState("idle");
          }
        }),
        EditorView.domEventHandlers({
          mousedown: (event) => {
            if (!(event.ctrlKey || event.metaKey)) return false;
            const targetEl = (event.target as HTMLElement | null)?.closest(
              "[data-wikilink]"
            ) as HTMLElement | null;
            if (!targetEl) return false;
            const linkTarget = targetEl.getAttribute("data-wikilink");
            if (linkTarget) {
              event.preventDefault();
              navRef.current(linkTarget, event.shiftKey);
              return true;
            }
            return false;
          },
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: cmHostRef.current,
    });
    cmViewRef.current = view;

    return () => {
      view.destroy();
      cmViewRef.current = null;
    };
  }, [viewMode, node?.relative_path, hasFrontmatter]);

  // Reactively switch CodeMirror syntax & surface theme when data-theme changes
  useEffect(() => {
    const syncTheme = () => {
      const view = cmViewRef.current;
      if (!view) return;
      view.dispatch({
        effects: cmThemeCompartment.reconfigure(getCodeMirrorThemeExtension()),
      });
    };

    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  const updateFm = <K extends keyof Frontmatter>(key: K, value: Frontmatter[K]) => {
    setFrontmatter((prev) => (prev ? { ...prev, [key]: value } : prev));
    setIsDirty(true);
    setSaveState("idle");
  };

  const handleAddTag = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" && e.key !== ",") return;
    e.preventDefault();
    if (!frontmatter) return;
    const clean = tagInput.trim().replace(/^#/, "").toLowerCase();
    if (clean && !frontmatter.tags.includes(clean)) {
      updateFm("tags", [...frontmatter.tags, clean]);
    }
    setTagInput("");
  };

  const handleRemoveTag = (tag: string) => {
    if (!frontmatter) return;
    updateFm(
      "tags",
      frontmatter.tags.filter((t) => t !== tag)
    );
  };

  const previewHtml = useMemo(
    () => renderMarkdownToSafeHtml(body, allNodes),
    [body, allNodes]
  );

  const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const chip = (e.target as HTMLElement | null)?.closest(
      "[data-wikilink]"
    ) as HTMLElement | null;
    if (!chip) return;
    const target = chip.getAttribute("data-wikilink");
    if (target) {
      e.preventDefault();
      onNavigateWikilink(target, e.shiftKey);
    }
  };

  if (!node || !frontmatter) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-[var(--bg-primary)] text-[color:var(--text-muted)] p-8 text-center">
        <FileCode2 className="w-12 h-12 text-[color:var(--text-muted)] mb-3 opacity-60" />
        <h2 className="text-base font-semibold text-[color:var(--text-primary)]">
          No Note Selected
        </h2>
        <p className="text-xs text-[color:var(--text-muted)] mt-1 max-w-sm">
          Select a node from the Vault Explorer, press{" "}
          <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[color:var(--text-secondary)]">
            Ctrl+K
          </kbd>{" "}
          to jump anywhere, or press{" "}
          <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[color:var(--text-secondary)]">
            Ctrl+G
          </kbd>{" "}
          for the Global Graph.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-[var(--bg-primary)]">
      {/* Editor Top Toolbar */}
      <div className="h-11 px-4 border-b border-[color:var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-mono text-[color:var(--text-muted)] truncate">
            {node.relative_path}
          </span>
          {notifications.show_ai_modified_indicators &&
            node.modified_recently_by_agent && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-[10px] text-cyan-300 shrink-0">
                <Bot className="w-3 h-3" />
                AI Edited 24h
              </span>
            )}
          {node.has_pending_inbox && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[10px] text-amber-300 shrink-0">
              Pending Inbox Diff
            </span>
          )}
          {notifications.show_mcp_sync_badge && mcpSyncNotice && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10px] text-emerald-300 shrink-0">
              <CheckCircle2 className="w-3 h-3" />
              Synced via MCP
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Save status + button */}
          <span className="text-[11px] text-[color:var(--text-muted)] flex items-center gap-1">
            {saveState === "saving" && (
              <span className="text-amber-300">Saving...</span>
            )}
            {saveState === "saved" && !isDirty && (
              <span className="text-emerald-400 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Saved
              </span>
            )}
            {isDirty && saveState !== "saving" && (
              <span className="text-amber-400">Unsaved</span>
            )}
            {saveState === "error" && (
              <span className="text-rose-400" title={saveError ?? undefined}>
                Save Error
              </span>
            )}
          </span>

          <button
            type="button"
            onClick={() => void performSave()}
            disabled={saveState === "saving"}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
              isDirty
                ? "bg-amber-500/20 text-amber-200 border-amber-500/40 hover:bg-amber-500/30"
                : "bg-[var(--bg-elevated)] text-[color:var(--text-secondary)] border-[color:var(--border-subtle)] hover:bg-[var(--bg-hover)]"
            }`}
            title="Save (Ctrl+S)"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save</span>
          </button>

          {/* View Mode Switcher */}
          <div className="flex items-center bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] rounded-md p-0.5">
            <button
              type="button"
              onClick={() => handleSetViewMode("edit")}
              className={`px-2 py-1 rounded text-xs flex items-center gap-1 ${
                viewMode === "edit"
                  ? "bg-[var(--bg-elevated)] text-amber-300"
                  : "text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
              }`}
              title="Editor Only"
            >
              <FileCode2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleSetViewMode("split")}
              className={`px-2 py-1 rounded text-xs flex items-center gap-1 ${
                viewMode === "split"
                  ? "bg-[var(--bg-elevated)] text-amber-300"
                  : "text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
              }`}
              title="Side-by-Side Split Preview"
            >
              <Columns className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleSetViewMode("preview")}
              className={`px-2 py-1 rounded text-xs flex items-center gap-1 ${
                viewMode === "preview"
                  ? "bg-[var(--bg-elevated)] text-amber-300"
                  : "text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
              }`}
              title="Live Markdown Preview"
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Structured YAML Frontmatter Properties Bar */}
      <div className="border-b border-[color:var(--border-subtle)] bg-[var(--bg-header)] px-4 py-2.5 shrink-0">
        <div className="flex items-center justify-between gap-3">
          <input
            value={frontmatter.title}
            onChange={(e) => updateFm("title", e.target.value)}
            placeholder="Note title..."
            className="flex-1 min-w-0 bg-transparent text-lg font-bold text-[color:var(--text-primary)] focus:outline-none placeholder:text-[color:var(--text-muted)]"
          />

          <div className="flex items-center gap-2 shrink-0">
            {/* Prominent agent_writable toggle switch */}
            <button
              type="button"
              onClick={() => updateFm("agent_writable", !frontmatter.agent_writable)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium transition-all ${
                frontmatter.agent_writable
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/25"
                  : "bg-amber-500/15 text-amber-300 border-amber-500/45 hover:bg-amber-500/25"
              }`}
              title={
                frontmatter.agent_writable
                  ? "Agents may update this node directly when editing is enabled"
                  : "Protected node: all AI/MCP writes route to Agent Inbox for human approval"
              }
            >
              {frontmatter.agent_writable ? (
                <>
                  <LockOpen className="w-3.5 h-3.5" />
                  <span>Agent Writable</span>
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  <span>Protected (Inbox Only)</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleTogglePropsExpanded}
              className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
              title={propsExpanded ? "Collapse properties" : "Expand properties"}
            >
              {propsExpanded ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        {propsExpanded && (
          <div className="mt-2.5 space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] rounded px-2 py-1">
                <span className="text-[color:var(--text-muted)]">type:</span>
                <select
                  value={frontmatter.type}
                  onChange={(e) => updateFm("type", e.target.value as NodeType)}
                  className="bg-transparent text-[color:var(--text-primary)] focus:outline-none cursor-pointer"
                >
                  <option value="core" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">core</option>
                  <option value="instruction" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">instruction</option>
                  <option value="project" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">project</option>
                  <option value="skill" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">skill</option>
                  <option value="conversation" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">conversation</option>
                  <option value="wiki" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">wiki</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5 bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] rounded px-2 py-1">
                <span className="text-[color:var(--text-muted)]">status:</span>
                <select
                  value={frontmatter.status}
                  onChange={(e) =>
                    updateFm("status", e.target.value as NodeStatus)
                  }
                  className="bg-transparent text-[color:var(--text-primary)] focus:outline-none cursor-pointer"
                >
                  <option value="active" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">active</option>
                  <option value="draft" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">draft</option>
                  <option value="archived" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">archived</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5 bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] rounded px-2 py-1">
                <span className="text-[color:var(--text-muted)]">priority:</span>
                <select
                  value={frontmatter.priority}
                  onChange={(e) =>
                    updateFm("priority", e.target.value as Priority)
                  }
                  className="bg-transparent text-[color:var(--text-primary)] focus:outline-none cursor-pointer"
                >
                  <option value="high" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">high</option>
                  <option value="medium" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">medium</option>
                  <option value="low" className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]">low</option>
                </select>
              </label>

              <span className="px-2 py-1 rounded bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] text-[color:var(--text-muted)] font-mono">
                id: {frontmatter.id}
              </span>

              <span className="px-2 py-1 rounded bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] text-[color:var(--text-muted)]">
                updated: {frontmatter.updated_at}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[color:var(--text-muted)] shrink-0">description:</span>
              <input
                value={frontmatter.description}
                onChange={(e) => updateFm("description", e.target.value)}
                placeholder="Brief summary or skill trigger description..."
                className="flex-1 min-w-0 bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] rounded px-2 py-1 text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] focus:outline-none focus:border-amber-500/50"
              />
            </div>

            {(frontmatter.type === "project" || Boolean(frontmatter.project_path)) && (
              <div className="flex items-center gap-2">
                <span className="text-[color:var(--text-muted)] shrink-0">project_path:</span>
                <input
                  value={frontmatter.project_path ?? ""}
                  onChange={(e) =>
                    updateFm(
                      "project_path",
                      e.target.value.trim() ? e.target.value : null
                    )
                  }
                  placeholder="Absolute workspace path on disk (e.g. D:\my-project)..."
                  className={`flex-1 min-w-0 font-mono bg-[var(--bg-primary)] border rounded px-2 py-1 placeholder:text-[color:var(--text-muted)] focus:outline-none focus:border-amber-500/50 ${
                    projectPathExists === false
                      ? "line-through text-[color:var(--text-muted)] border-rose-500/35"
                      : "text-[color:var(--text-primary)] border-[color:var(--border-subtle)]"
                  }`}
                />
                {projectPathExists === false && (
                  <span
                    className="inline-flex items-center px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-[10px] font-medium text-rose-300 shrink-0"
                    title="This workspace folder does not exist on this computer"
                  >
                    not on this machine
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[color:var(--text-muted)] mr-1">
                <Tag className="w-3 h-3" />
                tags:
              </span>
              {frontmatter.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[color:var(--text-primary)]"
                >
                  <span>#{tag}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveTag(tag)}
                    className="text-[color:var(--text-muted)] hover:text-rose-400"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <div className="inline-flex items-center gap-1 bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] rounded-full px-2 py-0.5">
                <Plus className="w-3 h-3 text-[color:var(--text-muted)]" />
                <input
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={handleAddTag}
                  placeholder="add tag..."
                  className="w-24 bg-transparent text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] focus:outline-none text-xs"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Editor + Optional Live Preview Split */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {viewMode !== "preview" && (
          <div
            className={`synapse-cm-wrapper ${
              viewMode === "split" ? "w-1/2 border-r border-[color:var(--border-subtle)]" : "w-full"
            }`}
            ref={cmHostRef}
          />
        )}

        {viewMode !== "edit" && (
          <div
            onClick={handlePreviewClick}
            className={`${
              viewMode === "split" ? "w-1/2" : "w-full"
            } h-full overflow-y-auto px-6 py-5 bg-[var(--bg-primary)]`}
          >
            <div
              className="markdown-prose max-w-3xl mx-auto"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
