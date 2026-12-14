import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  Edit3,
  FileText,
  Inbox,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import {
  approveInboxItem,
  listInboxItems,
  onInboxUpdated,
  onVaultUpdated,
  rejectInboxItem,
} from "../../lib/tauri";
import type { Actor, InboxItem, InboxStatus } from "../../types/synapse";

export interface AgentInboxPanelProps {
  onInboxChanged: () => void;
  onOpenNode: (relativePath: string) => void;
}

type FilterTab = "pending" | "all" | "approved" | "rejected";

function formatActorLabel(actor: Actor): { label: string; badgeClass: string } {
  switch (actor) {
    case "mcp":
      return {
        label: "MCP",
        badgeClass: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
      };
    case "ollama":
      return {
        label: "Ollama",
        badgeClass: "border-violet-500/40 bg-violet-500/15 text-violet-300",
      };
    default:
      return {
        label: "Human",
        badgeClass: "border-slate-500/40 bg-slate-500/15 text-slate-300",
      };
  }
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderUnifiedDiff(diffText: string): React.ReactNode {
  if (!diffText.trim()) {
    return (
      <div className="px-3 py-2 font-mono text-[11px] text-slate-500">
        No line differences detected.
      </div>
    );
  }

  const lines = diffText.split(/\r?\n/);
  return (
    <div className="overflow-x-auto bg-[var(--bg-sunken)] font-mono text-[11px] leading-5">
      {lines.map((line, index) => {
        if (line.startsWith("+++") || line.startsWith("---")) {
          return (
            <div
              key={index}
              className="border-b border-[color:var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[color:var(--text-muted)]"
            >
              {line}
            </div>
          );
        }
        if (line.startsWith("@@")) {
          return (
            <div
              key={index}
              className="bg-cyan-500/15 px-2.5 py-0.5 text-cyan-300"
            >
              {line}
            </div>
          );
        }
        if (line.startsWith("+")) {
          return (
            <div
              key={index}
              className="whitespace-pre bg-emerald-500/15 px-2.5 text-emerald-300"
            >
              {line}
            </div>
          );
        }
        if (line.startsWith("-")) {
          return (
            <div
              key={index}
              className="whitespace-pre bg-rose-500/15 px-2.5 text-rose-300"
            >
              {line}
            </div>
          );
        }
        return (
          <div key={index} className="whitespace-pre px-2.5 text-[color:var(--text-muted)]">
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}

export const AgentInboxPanel: React.FC<AgentInboxPanelProps> = ({
  onInboxChanged,
  onOpenNode,
}) => {
  const [filterTab, setFilterTab] = useState<FilterTab>("pending");
  const [items, setItems] = useState<InboxItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editedMarkdown, setEditedMarkdown] = useState<string>("");

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const statusArg: InboxStatus | null =
        filterTab === "all" ? null : filterTab;
      const result = await listInboxItems(statusArg);
      setItems(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [filterTab]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    let unlistenInbox: (() => void) | null = null;
    let unlistenVault: (() => void) | null = null;
    let mounted = true;

    onInboxUpdated(() => {
      if (mounted) void loadItems();
    }).then((fn) => {
      if (mounted) unlistenInbox = fn;
      else fn();
    });

    onVaultUpdated(() => {
      if (mounted) void loadItems();
    }).then((fn) => {
      if (mounted) unlistenVault = fn;
      else fn();
    });

    return () => {
      mounted = false;
      unlistenInbox?.();
      unlistenVault?.();
    };
  }, [loadItems]);

  const pendingCount = useMemo(
    () => items.filter((item) => item.status === "pending").length,
    [items]
  );

  const handleApprove = async (item: InboxItem, customMarkdown: string | null) => {
    setBusyId(item.id);
    setError(null);
    try {
      await approveInboxItem(item.id, customMarkdown);
      if (editingId === item.id) {
        setEditingId(null);
        setEditedMarkdown("");
      }
      onInboxChanged();
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (item: InboxItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      await rejectInboxItem(item.id);
      if (editingId === item.id) {
        setEditingId(null);
        setEditedMarkdown("");
      }
      onInboxChanged();
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const startEditing = (item: InboxItem) => {
    setEditingId(item.id);
    setEditedMarkdown(item.proposed_content);
  };

  return (
    <div className="flex h-full flex-col bg-[var(--bg-primary)] text-xs text-[color:var(--text-primary)]">
      {/* Header & Filter Bar */}
      <div className="border-b border-[color:var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Inbox className="h-4 w-4 text-amber-400" />
            <span className="font-semibold text-[color:var(--text-primary)]">Agent Inbox</span>
            {filterTab === "pending" && pendingCount > 0 && (
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                {pendingCount} pending
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadItems()}
            disabled={loading}
            title="Refresh Inbox"
            className="rounded p-1 text-[color:var(--text-muted)] transition hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)] disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        <div className="mt-2 grid grid-cols-4 gap-1 rounded-lg bg-[var(--bg-primary)] p-1">
          {(["pending", "all", "approved", "rejected"] as FilterTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilterTab(tab)}
              className={`rounded-md py-1 text-[11px] font-medium capitalize transition ${
                filterTab === tab
                  ? "bg-[var(--bg-elevated)] text-amber-300"
                  : "text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Error banner */}
      {error && (
        <div className="mx-3 mt-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-[11px] text-rose-200">
          {error}
        </div>
      )}

      {/* Proposal List */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {!loading && items.length === 0 && (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[color:var(--border-subtle)] px-4 py-10 text-center">
            <CheckCircle2 className="mb-2 h-7 w-7 text-slate-600" />
            <p className="font-medium text-slate-300">
              {filterTab === "pending"
                ? "No pending proposals"
                : `No ${filterTab === "all" ? "" : filterTab + " "}inbox items`}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Writes to protected notes (like philosophy.md) or Inbox-Only MCP writes appear here for your review.
            </p>
          </div>
        )}

        {items.map((item) => {
          const actorMeta = formatActorLabel(item.source_agent);
          const isPending = item.status === "pending";
          const isEditing = editingId === item.id;
          const isBusy = busyId === item.id;

          return (
            <div
              key={item.id}
              className="overflow-hidden rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] shadow-sm"
            >
              {/* Card Header */}
              <div className="border-b border-[color:var(--border-subtle)] px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${actorMeta.badgeClass}`}
                      >
                        {item.source_agent === "mcp" ? (
                          <Cpu className="h-2.5 w-2.5" />
                        ) : (
                          <Bot className="h-2.5 w-2.5" />
                        )}
                        {actorMeta.label}
                      </span>

                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                          item.status === "pending"
                            ? "bg-amber-500/15 text-amber-300"
                            : item.status === "approved"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {item.status}
                      </span>

                      <span className="flex items-center gap-1 text-[10px] text-slate-500">
                        <Clock className="h-2.5 w-2.5" />
                        {formatTimestamp(item.created_at)}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenNode(item.target_path)}
                      className="mt-1.5 flex items-center gap-1.5 text-left font-mono text-[11px] font-semibold text-blue-300 hover:text-blue-200 hover:underline"
                      title="Open target file in editor"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="truncate">{item.target_path}</span>
                    </button>
                  </div>
                </div>

                {item.reason && (
                  <p className="mt-2 rounded-md bg-[var(--bg-primary-80)] px-2.5 py-1.5 text-[11px] text-[color:var(--text-secondary)]">
                    <span className="font-semibold text-[color:var(--text-muted)]">Reason: </span>
                    {item.reason}
                  </p>
                )}
              </div>

              {/* Diff Viewer or Inline Editor */}
              {isEditing ? (
                <div className="border-b border-[color:var(--border-subtle)] bg-[var(--bg-sunken)] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[11px] text-[color:var(--text-muted)]">
                    <span>Editing full proposed Markdown before approval:</span>
                    <span className="font-mono text-[10px] text-amber-300">
                      {item.target_path}
                    </span>
                  </div>
                  <textarea
                    value={editedMarkdown}
                    onChange={(e) => setEditedMarkdown(e.target.value)}
                    rows={14}
                    spellCheck={false}
                    className="w-full rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] p-2.5 font-mono text-[11px] leading-relaxed text-[color:var(--text-primary)] focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto border-b border-[color:var(--border-subtle)]">
                  {renderUnifiedDiff(item.unified_diff)}
                </div>
              )}

              {/* Actions */}
              {isPending && (
                <div className="flex flex-wrap items-center justify-end gap-2 bg-[var(--bg-surface)] px-3 py-2">
                  {isEditing ? (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingId(null);
                          setEditedMarkdown("");
                        }}
                        className="flex items-center gap-1 rounded-md border border-[color:var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[color:var(--text-secondary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>Cancel</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleApprove(item, editedMarkdown)}
                        className="flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-600/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-600/35 disabled:opacity-40"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Save &amp; Approve</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleReject(item)}
                        className="flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-40"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => startEditing(item)}
                        className="flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Edit &amp; Approve</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleApprove(item, null)}
                        className="flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-600/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-600/35 disabled:opacity-40"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Approve</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default AgentInboxPanel;
