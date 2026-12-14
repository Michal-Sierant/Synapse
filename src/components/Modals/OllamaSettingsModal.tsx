import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Database,
  RefreshCw,
  Save,
  Sliders,
  Sparkles,
  X,
} from "lucide-react";
import type {
  AiProviderConfig,
  AiProviderKind,
  OllamaStatus,
  VaultSettings,
} from "../../types/synapse";

export interface OllamaSettingsModalProps {
  isOpen: boolean;
  settings: VaultSettings;
  ollamaStatus: OllamaStatus;
  onClose: () => void;
  onSaveSettings: (updated: VaultSettings) => Promise<void>;
  onTestConnection: () => Promise<void>;
  onRebuildEmbeddings: () => Promise<number>;
}

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const DEFAULT_OPENAI_COMPAT_URL = "http://127.0.0.1:1234/v1";

export const OllamaSettingsModal: React.FC<OllamaSettingsModalProps> = ({
  isOpen,
  settings,
  ollamaStatus,
  onClose,
  onSaveSettings,
  onTestConnection,
  onRebuildEmbeddings,
}) => {
  const [aiForm, setAiForm] = useState<AiProviderConfig>(settings.ai);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (isOpen) {
      setAiForm({ ...settings.ai });
      setStatusMessage(null);
    }
  }, [isOpen, settings]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleProviderChange = (nextProvider: AiProviderKind) => {
    setAiForm((prev) => {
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

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMessage(null);
    try {
      const cleaned: AiProviderConfig = {
        ...aiForm,
        base_url: aiForm.base_url.trim() || DEFAULT_OLLAMA_URL,
        model: aiForm.model.trim() || "qwen2.5:7b",
        api_key: aiForm.api_key?.trim() ? aiForm.api_key.trim() : null,
        embedding_model:
          aiForm.embedding_model.trim() || "nomic-embed-text",
      };
      await onSaveSettings({
        ...settings,
        ai: cleaned,
      });
      onClose();
    } catch (err) {
      setStatusMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void handleSave(e)}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[color:var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[color:var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300">
              <Sliders className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Local AI &amp; Embeddings Settings
              </h2>
              <p className="text-[11px] text-slate-400">
                Configure Ollama or an OpenAI-compatible local server for chat, tools, and hybrid search.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[color:var(--text-muted)] transition hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Live Status Card */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  ollamaStatus.online ? "bg-emerald-400" : "bg-rose-400"
                }`}
              />
              <div>
                <div className="font-medium text-slate-100">
                  {ollamaStatus.online ? "Server Online" : "Server Offline"}
                </div>
                <div className="text-[10px] text-slate-400">
                  {ollamaStatus.online
                    ? `${ollamaStatus.models.length} discovered ${
                        ollamaStatus.models.length === 1 ? "model" : "models"
                      } at ${ollamaStatus.base_url}`
                    : ollamaStatus.error || `Unable to reach ${ollamaStatus.base_url}`}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTest()}
              className="flex items-center gap-1.5 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] font-medium text-[color:var(--text-primary)] transition hover:border-[color:var(--text-muted)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              <Activity
                className={`h-3.5 w-3.5 text-cyan-400 ${
                  testing ? "animate-pulse" : ""
                }`}
              />
              <span>{testing ? "Testing..." : "Test Connection"}</span>
            </button>
          </div>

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

          {/* Provider Selection */}
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Provider Protocol
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleProviderChange("ollama")}
                className={`rounded-lg border px-3 py-2 text-left transition ${
                  aiForm.provider === "ollama"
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
                  aiForm.provider === "open_ai_compat"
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
                value={aiForm.base_url}
                onChange={(e) =>
                  setAiForm((prev) => ({ ...prev, base_url: e.target.value }))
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
                value={aiForm.model}
                onChange={(e) =>
                  setAiForm((prev) => ({ ...prev, model: e.target.value }))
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
                  ollamaStatus.models.includes(aiForm.model) ? aiForm.model : ""
                }
                onChange={(e) => {
                  if (e.target.value) {
                    setAiForm((prev) => ({ ...prev, model: e.target.value }));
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
                value={aiForm.api_key ?? ""}
                onChange={(e) =>
                  setAiForm((prev) => ({
                    ...prev,
                    api_key: e.target.value || null,
                  }))
                }
                placeholder={
                  aiForm.provider === "ollama"
                    ? "Not required for local Ollama"
                    : "Bearer token if required"
                }
                className="w-full rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 text-xs text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] focus:border-amber-500/60 focus:outline-none"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="font-medium text-slate-300">Temperature</span>
                <span className="font-mono text-slate-400">
                  {aiForm.temperature.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1.2}
                step={0.05}
                value={aiForm.temperature}
                onChange={(e) =>
                  setAiForm((prev) => ({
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
                checked={aiForm.inject_core_context}
                onChange={(e) =>
                  setAiForm((prev) => ({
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
                checked={aiForm.inject_active_file}
                onChange={(e) =>
                  setAiForm((prev) => ({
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
                checked={aiForm.embeddings_enabled}
                onChange={(e) =>
                  setAiForm((prev) => ({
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
                  value={aiForm.embedding_model}
                  onChange={(e) =>
                    setAiForm((prev) => ({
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
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-1.5 text-xs font-medium text-[color:var(--text-secondary)] transition hover:bg-[var(--bg-hover)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/20 px-4 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/30 disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? "Saving..." : "Save Settings"}</span>
          </button>
        </div>
      </form>
    </div>
  );
};

export default OllamaSettingsModal;
