import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookmarkPlus,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Edit3,
  Link2,
  Loader2,
  Lock,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import {
  abortAiStream,
  onAiDone,
  onAiError,
  onAiToken,
  onAiToolResult,
  onAiToolStart,
  sendAiMessage,
} from "../../lib/tauri";
import type {
  ChatInputMessage,
  NodeSummary,
  OllamaStatus,
  ToolCallEvent,
  VaultSettings,
} from "../../types/synapse";
import { renderMarkdownToSafeHtml } from "../Editor/markdownPreview";

export interface LocalAiPanelProps {
  settings: VaultSettings;
  ollamaStatus: OllamaStatus;
  nodes: NodeSummary[];
  activeNodePath: string | null;
  onToggleOllamaEdit: (enabled: boolean) => Promise<void>;
  onSelectModel: (model: string) => Promise<void>;
  onNavigateNode: (idOrPath: string, openInSplit?: boolean) => void;
  onRefreshOllamaStatus: () => Promise<void>;
  onOpenAiSettings: () => void;
}

interface UiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls?: ToolCallEvent[];
  error?: string;
}

interface MentionMatch {
  trigger: "@" | "[[";
  startIndex: number;
  query: string;
}

function detectMentionAtCursor(
  text: string,
  cursor: number
): MentionMatch | null {
  const before = text.slice(0, cursor);
  const wikiMatch = before.match(/\[\[([^\[\]\n]*)$/);
  if (wikiMatch && wikiMatch.index !== undefined) {
    return {
      trigger: "[[",
      startIndex: wikiMatch.index,
      query: wikiMatch[1],
    };
  }
  const atMatch = before.match(/(?:^|\s)@([a-zA-Z0-9_./-]*)$/);
  if (atMatch && atMatch.index !== undefined) {
    const offset = atMatch[0].startsWith("@") ? 0 : 1;
    return {
      trigger: "@",
      startIndex: atMatch.index + offset,
      query: atMatch[1],
    };
  }
  return null;
}

function extractMentionedIds(text: string): string[] {
  const ids = new Set<string>();
  const wikiRe = /\[\[([^\]|\r\n]+)/g;
  let m: RegExpExecArray | null;
  while ((m = wikiRe.exec(text)) !== null) {
    const clean = m[1].trim();
    if (clean) ids.add(clean);
  }
  const atRe = /(?:^|\s)@([a-zA-Z0-9_./-]+)/g;
  while ((m = atRe.exec(text)) !== null) {
    const clean = m[1].trim();
    if (clean) ids.add(clean);
  }
  return Array.from(ids);
}

export const LocalAiPanel: React.FC<LocalAiPanelProps> = ({
  settings,
  ollamaStatus,
  nodes,
  activeNodePath,
  onToggleOllamaEdit,
  onSelectModel,
  onNavigateNode,
  onRefreshOllamaStatus,
  onOpenAiSettings,
}) => {
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [composer, setComposer] = useState("");
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [mentionMatch, setMentionMatch] = useState<MentionMatch | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [readOnlyNotice, setReadOnlyNotice] = useState<string | null>(null);

  const activeStreamIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const editEnabled = settings.ollama_edit_enabled;

  const modelOptions = useMemo(() => {
    const list = [...ollamaStatus.models];
    if (settings.ai.model && !list.includes(settings.ai.model)) {
      list.unshift(settings.ai.model);
    }
    return list;
  }, [ollamaStatus.models, settings.ai.model]);

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query.toLowerCase();
    return nodes
      .filter(
        (n) =>
          n.id.toLowerCase().includes(q) ||
          n.title.toLowerCase().includes(q) ||
          n.relative_path.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [mentionMatch, nodes]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamingId]);

  useEffect(() => {
    let mounted = true;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      unlisteners.push(
        await onAiToken((payload) => {
          if (!mounted || payload.stream_id !== activeStreamIdRef.current) return;
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === payload.stream_id
                ? { ...msg, content: msg.content + payload.delta }
                : msg
            )
          );
        })
      );

      unlisteners.push(
        await onAiToolStart((payload) => {
          if (!mounted || payload.stream_id !== activeStreamIdRef.current) return;
          const tc: ToolCallEvent = {
            id: payload.call_id,
            name: payload.name,
            arguments: payload.arguments,
            summary: `${payload.name}(...)`,
            result: null,
            status: "running",
            permission_denied: false,
          };
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === payload.stream_id
                ? { ...msg, toolCalls: [...(msg.toolCalls ?? []), tc] }
                : msg
            )
          );
        })
      );

      unlisteners.push(
        await onAiToolResult((payload) => {
          if (!mounted || payload.stream_id !== activeStreamIdRef.current) return;
          setMessages((prev) =>
            prev.map((msg) => {
              if (msg.id !== payload.stream_id) return msg;
              const existing = msg.toolCalls ?? [];
              const updated = existing.map((tc) =>
                tc.id === payload.call_id
                  ? {
                      ...tc,
                      summary: payload.summary,
                      result: payload.result,
                      status: payload.status,
                      permission_denied: payload.permission_denied,
                    }
                  : tc
              );
              return { ...msg, toolCalls: updated };
            })
          );
        })
      );

      unlisteners.push(
        await onAiDone((payload) => {
          if (!mounted || payload.stream_id !== activeStreamIdRef.current) return;
          activeStreamIdRef.current = null;
          setStreamingId(null);
        })
      );

      unlisteners.push(
        await onAiError((payload) => {
          if (!mounted || payload.stream_id !== activeStreamIdRef.current) return;
          activeStreamIdRef.current = null;
          setStreamingId(null);
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === payload.stream_id
                ? { ...msg, error: payload.error }
                : msg
            )
          );
        })
      );
    };

    void setup();
    return () => {
      mounted = false;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, []);

  const dispatchPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || streamingId) return;

    setReadOnlyNotice(null);
    const userMsg: UiChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: trimmed,
    };

    const historyForRust: ChatInputMessage[] = [...messages, userMsg].map(
      (m) => ({
        role: m.role,
        content: m.content,
      })
    );
    const mentionedIds = extractMentionedIds(trimmed);

    try {
      const sid = await sendAiMessage(
        historyForRust,
        activeNodePath,
        mentionedIds
      );
      activeStreamIdRef.current = sid;
      setStreamingId(sid);
      setMessages((prev) => [
        ...prev,
        userMsg,
        {
          id: sid,
          role: "assistant",
          content: "",
          toolCalls: [],
        },
      ]);
      setComposer("");
      setMentionMatch(null);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [
        ...prev,
        userMsg,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content: "",
          error: errMsg,
        },
      ]);
    }
  };

  const handleStopStream = async () => {
    if (!streamingId) return;
    await abortAiStream(streamingId);
    activeStreamIdRef.current = null;
    setStreamingId(null);
  };

  const applyMention = (node: NodeSummary) => {
    if (!mentionMatch || !textareaRef.current) return;
    const cursor = textareaRef.current.selectionStart;
    const before = composer.slice(0, mentionMatch.startIndex);
    const after = composer.slice(cursor);
    const replacement =
      mentionMatch.trigger === "[[" ? `[[${node.id}]] ` : `@${node.id} `;
    const nextText = before + replacement + after;
    setComposer(nextText);
    setMentionMatch(null);
    setMentionIdx(0);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        const pos = before.length + replacement.length;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(pos, pos);
      }
    });
  };

  const handleComposerChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setComposer(val);
    const match = detectMentionAtCursor(val, e.target.selectionStart);
    setMentionMatch(match);
    setMentionIdx(0);
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionMatch && mentionCandidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIdx(
          (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyMention(mentionCandidates[mentionIdx]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMentionMatch(null);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void dispatchPrompt(composer);
    }
  };

  const handleQuickSaveConversation = () => {
    if (!editEnabled) {
      setReadOnlyNotice(
        "Saving conversations to /conversations requires Vault Edit mode."
      );
      return;
    }
    const prompt =
      messages.length > 0
        ? "Summarize our current conversation above into a structured note in /conversations/ using log_conversation, extracting key decisions, action items, and [[wikilinks]] to related vault nodes."
        : "Call get_boot_context and log a concise session kickoff note into /conversations/ with current active projects linked.";
    void dispatchPrompt(prompt);
  };

  const handleQuickDistillSkill = () => {
    if (!editEnabled) {
      setReadOnlyNotice(
        "Distilling a reusable skill into /skills requires Vault Edit mode."
      );
      return;
    }
    const targetCtx = activeNodePath ? ` based on ${activeNodePath}` : "";
    const prompt = `Read skill-authoring-guide, then distill a clean reusable SOP skill${targetCtx} and save it using save_new_skill.`;
    void dispatchPrompt(prompt);
  };

  const handleQuickSuggestWikilinks = () => {
    if (!activeNodePath) {
      void dispatchPrompt(
        "Inspect the vault via search_vault and suggest useful [[wikilink]] connections between existing notes."
      );
      return;
    }
    void dispatchPrompt(
      `Read the active file "${activeNodePath}" and search the vault for related notes. Suggest concrete [[wikilink]] connections with brief reasons.`
    );
  };

  const handleMarkdownClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const chip = (e.target as HTMLElement | null)?.closest(
      "[data-wikilink]"
    ) as HTMLElement | null;
    if (!chip) return;
    const target = chip.getAttribute("data-wikilink");
    if (target) {
      e.preventDefault();
      onNavigateNode(target, e.shiftKey);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg-surface)]">
      {/* Sticky Header: Model Selector + Vault Edit Toggle */}
      <div className="p-2.5 border-b border-[color:var(--border-subtle)] bg-[var(--bg-header)] space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] rounded-md px-2 py-1">
            <Cpu
              className={`w-3.5 h-3.5 shrink-0 ${
                ollamaStatus.online ? "text-emerald-400" : "text-slate-500"
              }`}
            />
            <select
              value={settings.ai.model}
              onChange={(e) => void onSelectModel(e.target.value)}
              className="w-full bg-transparent text-xs text-[color:var(--text-primary)] focus:outline-none truncate cursor-pointer"
              title="Select Local AI Model"
            >
              {modelOptions.map((m) => (
                <option
                  key={m}
                  value={m}
                  className="bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                >
                  {m}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => void onToggleOllamaEdit(!editEnabled)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold shrink-0 transition-all ${
              editEnabled
                ? "bg-amber-500/20 text-amber-200 border-amber-500/50 shadow-[0_0_12px_rgba(245,158,11,0.25)] hover:bg-amber-500/30"
                : "bg-[var(--bg-elevated)] text-[color:var(--text-secondary)] border-[color:var(--border-subtle)] hover:bg-[var(--bg-hover)]"
            }`}
            title={
              editEnabled
                ? "Vault Edit is ON: Local AI can call write tools (protected files still route to Agent Inbox)"
                : "Read-Only Mode: Write tools are excluded from Ollama and blocked in Rust"
            }
          >
            {editEnabled ? (
              <>
                <Edit3 className="w-3.5 h-3.5 text-amber-400" />
                <span>Vault Edit: ON</span>
              </>
            ) : (
              <>
                <Lock className="w-3.5 h-3.5 text-slate-400" />
                <span>Read-Only</span>
              </>
            )}
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setMessages([])}
              className="p-1.5 rounded-md bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[color:var(--border-subtle)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
              title="Clear chat history"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {!ollamaStatus.online && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
            <span className="truncate">
              AI endpoint offline ({ollamaStatus.base_url})
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void onRefreshOllamaStatus()}
                className="underline hover:text-rose-200"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={onOpenAiSettings}
                className="underline hover:text-rose-200"
              >
                Settings
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Chat Messages */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8">
            <div className="w-10 h-10 rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mb-3">
              <Bot className="w-5 h-5 text-amber-400" />
            </div>
            <h3 className="text-sm font-semibold text-slate-200">
              Synapse Local AI
            </h3>
            <p className="text-xs text-slate-400 mt-1 max-w-[260px]">
              Ask questions across your vault, reference nodes with{" "}
              <code className="text-amber-300">@id</code> or{" "}
              <code className="text-amber-300">[[node]]</code>, or enable{" "}
              <span className="text-amber-300 font-medium">Vault Edit</span> to
              let the assistant create notes and skills.
            </p>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-lg p-2.5 text-xs ${
                msg.role === "user"
                  ? "bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[color:var(--text-primary)] ml-5"
                  : "bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] text-[color:var(--text-primary)]"
              }`}
            >
              <div className="flex items-center gap-1.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {msg.role === "user" ? (
                  <span>You</span>
                ) : (
                  <>
                    <Bot className="w-3 h-3 text-amber-400" />
                    <span className="text-amber-300/90">Local AI</span>
                  </>
                )}
              </div>

              {/* Collapsible Tool Execution Blocks */}
              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <div className="space-y-1.5 mb-2.5">
                  {msg.toolCalls.map((tc) => {
                    const isOpen = !!expandedTools[tc.id];
                    return (
                      <div
                        key={tc.id}
                        className={`rounded-md border text-[11px] overflow-hidden ${
                          tc.permission_denied
                            ? "bg-amber-500/10 border-amber-500/40"
                            : tc.status === "error"
                            ? "bg-rose-500/10 border-rose-500/35"
                            : "bg-[var(--bg-surface)] border-[color:var(--border-subtle)]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTools((prev) => ({
                              ...prev,
                              [tc.id]: !prev[tc.id],
                            }))
                          }
                          className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {tc.status === "running" ? (
                              <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />
                            ) : tc.permission_denied ? (
                              <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            ) : tc.status === "error" ? (
                              <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            )}
                            <Wrench className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="font-mono truncate text-slate-200">
                              {tc.summary || tc.name}
                            </span>
                          </div>
                          {isOpen ? (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                        </button>

                        {tc.permission_denied && !editEnabled && (
                          <div className="px-2 pb-2 pt-0.5 flex items-center justify-between gap-2 border-t border-amber-500/20">
                            <span className="text-[11px] text-amber-200/90">
                              Blocked in Read-Only mode
                            </span>
                            <button
                              type="button"
                              onClick={() => void onToggleOllamaEdit(true)}
                              className="px-2 py-0.5 rounded-full bg-amber-500 text-slate-950 font-semibold text-[11px] hover:bg-amber-400 transition-colors shrink-0"
                            >
                              Enable Vault Editing
                            </button>
                          </div>
                        )}

                        {isOpen && (
                          <div className="px-2 py-2 border-t border-[color:var(--border-subtle)] bg-[var(--bg-sunken)] space-y-1.5 font-mono text-[10px]">
                            <div>
                              <div className="text-slate-500 mb-0.5">
                                Arguments:
                              </div>
                              <pre className="whitespace-pre-wrap text-slate-300 overflow-x-auto">
                                {JSON.stringify(tc.arguments, null, 2)}
                              </pre>
                            </div>
                            {tc.result !== null && (
                              <div>
                                <div className="text-slate-500 mb-0.5">
                                  Result:
                                </div>
                                <pre className="whitespace-pre-wrap text-slate-300 max-h-40 overflow-y-auto">
                                  {JSON.stringify(tc.result, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Assistant / User Message Body */}
              {msg.role === "assistant" ? (
                msg.content ? (
                  <div
                    onClick={handleMarkdownClick}
                    className="markdown-prose text-xs"
                    dangerouslySetInnerHTML={{
                      __html: renderMarkdownToSafeHtml(msg.content, nodes),
                    }}
                  />
                ) : (
                  !msg.error &&
                  streamingId === msg.id && (
                    <div className="flex items-center gap-1.5 text-slate-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                      <span>Thinking...</span>
                    </div>
                  )
                )
              ) : (
                <div className="whitespace-pre-wrap leading-relaxed">
                  {msg.content}
                </div>
              )}

              {msg.error && (
                <div className="mt-2 px-2 py-1.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-300 text-[11px]">
                  {msg.error}
                </div>
              )}
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick Actions + Composer */}
      <div className="p-2.5 border-t border-[color:var(--border-subtle)] bg-[var(--bg-header)] space-y-2 relative shrink-0">
        {readOnlyNotice && !editEnabled && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-amber-500/15 border border-amber-500/40 text-[11px] text-amber-200">
            <span>{readOnlyNotice}</span>
            <button
              type="button"
              onClick={() => {
                setReadOnlyNotice(null);
                void onToggleOllamaEdit(true);
              }}
              className="px-2 py-0.5 rounded-full bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 shrink-0"
            >
              Enable Vault Editing
            </button>
          </div>
        )}

        {/* Quick Actions Bar */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleQuickSaveConversation}
            disabled={!!streamingId}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition-colors ${
              editEnabled
                ? "bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border-[color:var(--border-subtle)] text-[color:var(--text-primary)]"
                : "bg-[var(--bg-surface)] border-[color:var(--border-subtle)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            }`}
            title="Save conversation to /conversations (requires Vault Edit ON)"
          >
            <BookmarkPlus className="w-3 h-3 text-violet-400" />
            <span>Save conversation</span>
            {!editEnabled && <Lock className="w-2.5 h-2.5 text-amber-400" />}
          </button>

          <button
            type="button"
            onClick={handleQuickDistillSkill}
            disabled={!!streamingId}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition-colors ${
              editEnabled
                ? "bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border-[color:var(--border-subtle)] text-[color:var(--text-primary)]"
                : "bg-[var(--bg-surface)] border-[color:var(--border-subtle)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            }`}
            title="Distill reusable skill into /skills (requires Vault Edit ON)"
          >
            <Sparkles className="w-3 h-3 text-emerald-400" />
            <span>Distill skill</span>
            {!editEnabled && <Lock className="w-2.5 h-2.5 text-amber-400" />}
          </button>

          <button
            type="button"
            onClick={handleQuickSuggestWikilinks}
            disabled={!!streamingId}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[color:var(--border-subtle)] text-[color:var(--text-primary)] transition-colors"
            title="Suggest [[wikilinks]] for the active file"
          >
            <Link2 className="w-3 h-3 text-amber-400" />
            <span>Suggest [[wikilinks]]</span>
          </button>
        </div>

        {/* @file / [[node]] Mention Autocomplete Popup */}
        {mentionMatch && mentionCandidates.length > 0 && (
          <div className="absolute left-2.5 right-2.5 bottom-[calc(100%-6px)] z-30 bg-[var(--bg-elevated)] border border-[color:var(--border-subtle)] rounded-lg shadow-2xl overflow-hidden max-h-52 overflow-y-auto">
            <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-[color:var(--text-muted)] border-b border-[color:var(--border-subtle)]">
              Reference Vault Node ({mentionMatch.trigger})
            </div>
            {mentionCandidates.map((cand, idx) => (
              <button
                key={cand.id}
                type="button"
                onClick={() => applyMention(cand)}
                className={`w-full text-left px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs ${
                  idx === mentionIdx
                    ? "bg-amber-500/20 text-amber-200"
                    : "text-[color:var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="truncate font-medium">{cand.title}</span>
                <span className="text-[10px] font-mono text-[color:var(--text-muted)] shrink-0">
                  {cand.id}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Composer Input */}
        <div className="flex items-end gap-1.5 bg-[var(--bg-primary)] border border-[color:var(--border-subtle)] focus-within:border-amber-500/50 rounded-lg p-1.5">
          <textarea
            ref={textareaRef}
            rows={2}
            value={composer}
            onChange={handleComposerChange}
            onKeyDown={handleComposerKeyDown}
            placeholder="Ask Local AI... (@node or [[wikilink]] to attach context)"
            className="flex-1 bg-transparent text-xs text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] resize-none focus:outline-none px-1.5 py-1 leading-relaxed"
          />

          {streamingId ? (
            <button
              type="button"
              onClick={() => void handleStopStream()}
              className="p-2 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 shrink-0"
              title="Stop generation"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void dispatchPrompt(composer)}
              disabled={!composer.trim()}
              className="p-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-[var(--bg-elevated)] disabled:text-[color:var(--text-muted)] text-slate-950 font-semibold transition-colors shrink-0"
              title="Send message (Enter)"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
