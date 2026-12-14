import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  FilePlus2,
  FileText,
  Lock,
  Search,
  SplitSquareHorizontal,
  X,
} from "lucide-react";
import type { NodeSummary, NodeType } from "../../types/synapse";

export interface QuickSwitcherModalProps {
  isOpen: boolean;
  nodes: NodeSummary[];
  onClose: () => void;
  onSelectNode: (relativePath: string, openInSplit?: boolean) => void;
  onCreateNode: (title: string) => void;
}

const TYPE_DOT_COLORS: Record<NodeType, string> = {
  core: "bg-amber-400",
  project: "bg-blue-400",
  skill: "bg-emerald-400",
  instruction: "bg-cyan-400",
  conversation: "bg-violet-400",
  wiki: "bg-slate-400",
};

function fuzzyScore(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 1;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  const idx = t.indexOf(q);
  if (idx !== -1) return 60 - Math.min(25, idx);

  // Ordered subsequence fuzzy match
  let qi = 0;
  let gaps = 0;
  let lastMatch = -1;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      if (lastMatch !== -1 && ti - lastMatch > 1) {
        gaps += ti - lastMatch - 1;
      }
      lastMatch = ti;
      qi++;
    }
  }
  if (qi < q.length) return 0;
  return Math.max(5, 35 - gaps);
}

function scoreNode(node: NodeSummary, rawQuery: string): number {
  const q = rawQuery.trim();
  if (!q) {
    // Prioritize core & high priority when empty
    const coreBonus = node.node_type === "core" ? 30 : 0;
    const priorityBonus =
      node.priority === "high" ? 15 : node.priority === "medium" ? 5 : 0;
    return 10 + coreBonus + priorityBonus + Math.min(10, node.in_degree);
  }

  const titleScore = fuzzyScore(node.title, q) * 2.0;
  const idScore = fuzzyScore(node.id, q) * 1.5;
  const pathScore = fuzzyScore(node.relative_path, q) * 1.2;
  const tagScore = node.tags.reduce(
    (best, tag) => Math.max(best, fuzzyScore(tag, q) * 1.1),
    0
  );
  const descScore = node.description
    ? fuzzyScore(node.description, q) * 0.5
    : 0;

  return Math.max(titleScore, idScore, pathScore, tagScore, descScore);
}

export const QuickSwitcherModal: React.FC<QuickSwitcherModalProps> = ({
  isOpen,
  nodes,
  onClose,
  onSelectNode,
  onCreateNode,
}) => {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [isOpen]);

  const { results, showCreateOption } = useMemo(() => {
    const trimmed = query.trim();
    const scored = nodes
      .map((node) => ({ node, score: scoreNode(node, trimmed) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.node.title.localeCompare(b.node.title);
      })
      .slice(0, 30)
      .map((entry) => entry.node);

    const lower = trimmed.toLowerCase();
    const hasExactMatch =
      trimmed.length === 0 ||
      nodes.some(
        (n) =>
          n.title.toLowerCase() === lower ||
          n.id.toLowerCase() === lower ||
          n.relative_path.toLowerCase() === lower ||
          n.relative_path.toLowerCase() === `${lower}.md`
      );

    return {
      results: scored,
      showCreateOption: trimmed.length > 0 && !hasExactMatch,
    };
  }, [nodes, query]);

  const totalRows = results.length + (showCreateOption ? 1 : 0);

  useEffect(() => {
    setSelectedIndex((prev) =>
      totalRows === 0 ? 0 : Math.min(prev, totalRows - 1)
    );
  }, [totalRows]);

  useEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return;
    const activeEl = listEl.querySelector<HTMLElement>(
      `[data-index="${selectedIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (!isOpen) return null;

  const triggerRow = (idx: number, openInSplit: boolean) => {
    if (idx < results.length) {
      const chosen = results[idx];
      onSelectNode(chosen.relative_path, openInSplit);
      onClose();
      return;
    }
    if (showCreateOption && idx === results.length) {
      const title = query.trim();
      if (title) {
        onCreateNode(title);
        onClose();
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (totalRows > 0) {
        setSelectedIndex((prev) => (prev + 1) % totalRows);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (totalRows > 0) {
        setSelectedIndex((prev) => (prev - 1 + totalRows) % totalRows);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (totalRows > 0) {
        triggerRow(selectedIndex, e.shiftKey);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--bg-backdrop)] pt-20 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-[color:var(--text-primary)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-[color:var(--border-subtle)] px-3.5 py-3">
          <Search className="h-4 w-4 shrink-0 text-amber-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Jump to note by title, path, ID, or #tag..."
            className="w-full bg-transparent text-sm text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              className="rounded p-1 text-[color:var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-80 overflow-y-auto p-1.5">
          {totalRows === 0 && (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              No matching notes in this vault.
            </div>
          )}

          {results.map((node, idx) => {
            const active = idx === selectedIndex;
            return (
              <div
                key={node.id}
                data-index={idx}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={(e) => triggerRow(idx, e.shiftKey)}
                className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-xs transition ${
                  active
                    ? "bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                    : "text-[color:var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      TYPE_DOT_COLORS[node.node_type] ?? "bg-slate-400"
                    }`}
                  />
                  <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{node.title}</span>
                      {!node.agent_writable && (
                        <Lock
                          className="h-3 w-3 shrink-0 text-amber-400"
                          aria-label="Protected from direct agent edits"
                        />
                      )}
                    </div>
                    <div className="truncate font-mono text-[10px] text-slate-500">
                      {node.relative_path}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {node.tags.slice(0, 2).map((tag) => (
                    <span
                      key={tag}
                      className="rounded bg-[var(--bg-primary)] px-1.5 py-0.5 text-[10px] text-[color:var(--text-muted)]"
                    >
                      #{tag}
                    </span>
                  ))}
                  <span className="rounded bg-[var(--bg-primary)] px-1.5 py-0.5 text-[10px] uppercase text-[color:var(--text-muted)]">
                    {node.node_type}
                  </span>
                  <button
                    type="button"
                    title="Open in Split Pane (Shift+Enter)"
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerRow(idx, true);
                    }}
                    className="rounded p-1 text-[color:var(--text-muted)] hover:bg-[var(--bg-primary)] hover:text-amber-300"
                  >
                    <SplitSquareHorizontal className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}

          {showCreateOption && (
            <div
              data-index={results.length}
              onMouseEnter={() => setSelectedIndex(results.length)}
              onClick={() => triggerRow(results.length, false)}
              className={`mt-1 flex cursor-pointer items-center gap-2.5 rounded-lg border border-dashed border-emerald-500/35 px-3 py-2 text-xs transition ${
                selectedIndex === results.length
                  ? "bg-emerald-500/15 text-emerald-200"
                  : "text-emerald-300 hover:bg-emerald-500/10"
              }`}
            >
              <FilePlus2 className="h-4 w-4 shrink-0" />
              <span>
                Create new note:{" "}
                <strong className="font-semibold">"{query.trim()}"</strong>
              </span>
            </div>
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 py-2 text-[10px] text-[color:var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[color:var(--text-secondary)]">
                ↑↓
              </kbd>{" "}
              Navigate
            </span>
            <span>
              <kbd className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[color:var(--text-secondary)]">
                Enter
              </kbd>{" "}
              Open
            </span>
            <span>
              <kbd className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[color:var(--text-secondary)]">
                Shift+Enter
              </kbd>{" "}
              Split
            </span>
          </div>
          <span>
            <kbd className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[color:var(--text-secondary)]">
              Esc
            </kbd>{" "}
            Close
          </span>
        </div>
      </div>
    </div>
  );
};

export default QuickSwitcherModal;
