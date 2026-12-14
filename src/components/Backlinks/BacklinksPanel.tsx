import React, { useMemo } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  FilePlus2,
  Link2,
  MessageSquare,
  Network,
} from "lucide-react";
import type { BacklinkInfo, NodeType, VaultNode } from "../../types/synapse";

export interface BacklinksPanelProps {
  activeNode: VaultNode | null;
  onSelectNode: (idOrPath: string, openInSplit?: boolean) => void;
  onCreateUnresolvedNode: (targetId: string) => void;
}

const TYPE_BADGE_STYLES: Record<NodeType, string> = {
  core: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  project: "bg-blue-500/15 text-blue-300 border-blue-500/30",
  skill: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  instruction: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  conversation: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  wiki: "bg-slate-500/15 text-slate-300 border-slate-500/30",
};

interface UnresolvedEntry {
  targetId: string;
  rawTarget: string;
  aliases: string[];
  occurrences: number;
}

export const BacklinksPanel: React.FC<BacklinksPanelProps> = ({
  activeNode,
  onSelectNode,
  onCreateUnresolvedNode,
}) => {
  const { conversations, knowledgeNodes, unresolvedOutgoing } = useMemo(() => {
    if (!activeNode) {
      return {
        conversations: [] as BacklinkInfo[],
        knowledgeNodes: [] as BacklinkInfo[],
        unresolvedOutgoing: [] as UnresolvedEntry[],
      };
    }

    const convs: BacklinkInfo[] = [];
    const knowledge: BacklinkInfo[] = [];
    for (const bl of activeNode.backlinks) {
      if (bl.source_type === "conversation") {
        convs.push(bl);
      } else {
        knowledge.push(bl);
      }
    }

    const unresolvedMap = new Map<string, UnresolvedEntry>();
    for (const link of activeNode.outgoing_links) {
      if (link.is_resolved) continue;
      const cleanTarget = link.raw_target.split("#")[0].trim();
      if (!cleanTarget) continue;
      const key = cleanTarget.toLowerCase();
      const existing = unresolvedMap.get(key);
      if (existing) {
        existing.occurrences += 1;
        if (link.alias && !existing.aliases.includes(link.alias)) {
          existing.aliases.push(link.alias);
        }
      } else {
        unresolvedMap.set(key, {
          targetId: cleanTarget,
          rawTarget: link.raw_target,
          aliases: link.alias ? [link.alias] : [],
          occurrences: 1,
        });
      }
    }

    return {
      conversations: convs,
      knowledgeNodes: knowledge,
      unresolvedOutgoing: Array.from(unresolvedMap.values()),
    };
  }, [activeNode]);

  if (!activeNode) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-slate-400">
        <Network className="mb-2 h-7 w-7 text-slate-600" />
        <p className="font-medium text-slate-300">No Active Note</p>
        <p className="mt-1 text-slate-500">
          Open a note to inspect its incoming backlinks, linked conversations, and unresolved wikilinks.
        </p>
      </div>
    );
  }

  const renderBacklinkCard = (bl: BacklinkInfo, idx: number) => (
    <div
      key={`${bl.source_id}:${idx}`}
      onClick={(e) => onSelectNode(bl.source_path || bl.source_id, e.shiftKey)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelectNode(bl.source_path || bl.source_id, e.shiftKey);
        }
      }}
      title="Click to open · Shift+Click to open in split pane"
      className="group cursor-pointer rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 transition hover:border-[color:var(--text-muted)] hover:bg-[var(--bg-elevated)]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${
                TYPE_BADGE_STYLES[bl.source_type] ?? TYPE_BADGE_STYLES.wiki
              }`}
            >
              {bl.source_type}
            </span>
            <span className="truncate text-xs font-semibold text-[color:var(--text-primary)] group-hover:text-amber-300">
              {bl.source_title}
            </span>
          </div>
          <div className="mt-0.5 truncate font-mono text-[10px] text-[color:var(--text-muted)]">
            {bl.source_path}
            {bl.alias ? ` · as "${bl.alias}"` : ""}
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelectNode(bl.source_path || bl.source_id, true);
          }}
          title="Open in Split Pane"
          className="rounded p-1 text-[color:var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-primary)] hover:text-amber-300 group-hover:opacity-100"
        >
          <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
      </div>
      {bl.snippet && (
        <p className="mt-1.5 line-clamp-3 rounded bg-[var(--bg-primary-80)] px-2 py-1.5 text-[11px] leading-relaxed text-[color:var(--text-secondary)]">
          {bl.snippet}
        </p>
      )}
    </div>
  );

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-[var(--bg-primary)] p-3 text-xs text-[color:var(--text-primary)]">
      {/* Header Summary */}
      <div className="mb-3 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="truncate font-semibold text-[color:var(--text-primary)]">
          {activeNode.frontmatter.title}
        </div>
        <div className="mt-1 flex items-center gap-3 text-[11px] text-[color:var(--text-muted)]">
          <span>
            <strong className="text-[color:var(--text-primary)]">{activeNode.in_degree}</strong> incoming
          </span>
          <span>
            <strong className="text-[color:var(--text-primary)]">{activeNode.out_degree}</strong> resolved outgoing
          </span>
          {unresolvedOutgoing.length > 0 && (
            <span className="text-amber-400">
              <strong>{unresolvedOutgoing.length}</strong> unresolved
            </span>
          )}
        </div>
      </div>

      <div className="space-y-4">
        {/* Section 1: Linked Conversations */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-violet-300">
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Linked Conversations</span>
            </h3>
            <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-mono text-[color:var(--text-muted)]">
              {conversations.length}
            </span>
          </div>
          {conversations.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[color:var(--border-subtle)] px-3 py-2.5 text-[11px] text-[color:var(--text-muted)]">
              No logged conversations reference this node yet.
            </div>
          ) : (
            <div className="space-y-2">
              {conversations.map((bl, idx) => renderBacklinkCard(bl, idx))}
            </div>
          )}
        </section>

        {/* Section 2: Knowledge Nodes */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
              <Link2 className="h-3.5 w-3.5" />
              <span>Knowledge Nodes</span>
            </h3>
            <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-mono text-[color:var(--text-muted)]">
              {knowledgeNodes.length}
            </span>
          </div>
          {knowledgeNodes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[color:var(--border-subtle)] px-3 py-2.5 text-[11px] text-[color:var(--text-muted)]">
              No other knowledge nodes link here yet.
            </div>
          ) : (
            <div className="space-y-2">
              {knowledgeNodes.map((bl, idx) => renderBacklinkCard(bl, idx))}
            </div>
          )}
        </section>

        {/* Section 3: Unresolved Outgoing Links */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>Unresolved Outgoing Links</span>
            </h3>
            <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-mono text-[color:var(--text-muted)]">
              {unresolvedOutgoing.length}
            </span>
          </div>
          {unresolvedOutgoing.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[color:var(--border-subtle)] px-3 py-2.5 text-[11px] text-[color:var(--text-muted)]">
              All outgoing [[wikilinks]] resolve to existing nodes.
            </div>
          ) : (
            <div className="space-y-2">
              {unresolvedOutgoing.map((entry) => (
                <div
                  key={entry.targetId.toLowerCase()}
                  className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-[var(--bg-surface)] px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-xs font-medium text-amber-200">
                      [[{entry.rawTarget}]]
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-500">
                      {entry.occurrences > 1
                        ? `Referenced ${entry.occurrences} times`
                        : "Broken link target"}
                      {entry.aliases.length > 0
                        ? ` · alias: ${entry.aliases.join(", ")}`
                        : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCreateUnresolvedNode(entry.targetId)}
                    className="flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    <span>Create Node</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="mt-4 pt-2 text-center text-[10px] text-slate-500">
        Tip: Hold Shift while clicking a backlink to open it in a split pane.
      </div>
    </div>
  );
};

export default BacklinksPanel;
