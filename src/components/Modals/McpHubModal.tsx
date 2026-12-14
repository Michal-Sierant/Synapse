import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  FolderCog,
  Plug,
  RefreshCw,
  Shield,
  Terminal,
  X,
} from "lucide-react";
import {
  autoConnectMcpClient,
  getMcpBinaryStatus,
  getMcpHubClients,
} from "../../lib/tauri";
import type {
  AutoConnectResult,
  McpBinaryStatus,
  McpClientSnippet,
  McpPermissionMode,
} from "../../types/synapse";

export interface McpHubModalProps {
  isOpen: boolean;
  onClose: () => void;
  mcpPermissionMode: McpPermissionMode;
  onChangeMcpPermissionMode: (mode: McpPermissionMode) => void;
}

const PERMISSION_MODES: Array<{
  mode: McpPermissionMode;
  label: string;
  description: string;
}> = [
  {
    mode: "allow_write",
    label: "Allow Write",
    description: "External MCP agents can update writable notes directly (protected nodes still route to Inbox).",
  },
  {
    mode: "inbox_only",
    label: "All Writes to Inbox",
    description: "Every external MCP write creates a pending diff proposal in Agent Inbox.",
  },
  {
    mode: "read_only",
    label: "Read-Only",
    description: "All MCP write tools are blocked; external agents can only read and search.",
  },
];

export const McpHubModal: React.FC<McpHubModalProps> = ({
  isOpen,
  onClose,
  mcpPermissionMode,
  onChangeMcpPermissionMode,
}) => {
  const [clients, setClients] = useState<McpClientSnippet[]>([]);
  const [binaryStatus, setBinaryStatus] = useState<McpBinaryStatus | null>(null);
  const [selectedClientId, setSelectedClientId] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [copiedClientId, setCopiedClientId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<boolean>(false);
  const [connectResult, setConnectResult] = useState<AutoConnectResult | null>(
    null
  );

  const loadHubData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [fetchedClients, bin] = await Promise.all([
        getMcpHubClients(),
        getMcpBinaryStatus(),
      ]);
      setClients(fetchedClients);
      setBinaryStatus(bin);
      setSelectedClientId((prev) => {
        if (prev && fetchedClients.some((c) => c.client_id === prev)) {
          return prev;
        }
        return fetchedClients[0]?.client_id ?? "";
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setConnectResult(null);
    setCopiedClientId(null);
    void loadHubData();
  }, [isOpen, loadHubData]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  const activeClient = useMemo(
    () => clients.find((c) => c.client_id === selectedClientId) ?? clients[0] ?? null,
    [clients, selectedClientId]
  );

  if (!isOpen) return null;

  const handleCopySnippet = async (client: McpClientSnippet) => {
    try {
      await navigator.clipboard.writeText(client.snippet);
      setCopiedClientId(client.client_id);
      setTimeout(() => {
        setCopiedClientId((curr) => (curr === client.client_id ? null : curr));
      }, 2000);
    } catch (err) {
      setError(
        `Clipboard copy failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleAutoConnect = async (client: McpClientSnippet) => {
    setConnecting(true);
    setError(null);
    setConnectResult(null);
    try {
      const res = await autoConnectMcpClient(client.client_id);
      setConnectResult(res);
      await loadHubData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[color:var(--text-primary)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="flex items-center justify-between border-b border-[color:var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-300">
              <Plug className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Universal MCP Connection Hub
              </h2>
              <p className="text-[11px] text-slate-400">
                Connect external AI coding agents and desktop assistants to this Synapse vault.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {binaryStatus && (
              <div
                title={binaryStatus.executable_path}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                  binaryStatus.available
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                }`}
              >
                <Terminal className="h-3 w-3" />
                <span>
                  {binaryStatus.available
                    ? "synapse-mcp.exe Ready"
                    : "MCP Binary Not Built"}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => void loadHubData()}
              disabled={loading}
              title="Refresh clients"
              className="rounded-lg p-1.5 text-[color:var(--text-muted)] transition hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[color:var(--text-muted)] transition hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* MCP Permission Mode Strip */}
        <div className="border-b border-[color:var(--border-subtle)] bg-[var(--bg-primary-80)] px-5 py-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <Shield className="h-3.5 w-3.5 text-amber-400" />
              <span>External MCP Write Permission Mode</span>
            </div>
            {binaryStatus && (
              <span className="max-w-md truncate font-mono text-[10px] text-slate-500">
                {binaryStatus.executable_path}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {PERMISSION_MODES.map((item) => {
              const selected = mcpPermissionMode === item.mode;
              return (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() => onChangeMcpPermissionMode(item.mode)}
                  className={`rounded-lg border px-3 py-2 text-left transition ${
                    selected
                      ? "border-amber-500/60 bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                      : "border-[color:var(--border-subtle)] bg-[var(--bg-surface)] text-[color:var(--text-muted)] hover:border-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{item.label}</span>
                    {selected && (
                      <CheckCircle2 className="h-3.5 w-3.5 text-amber-400" />
                    )}
                  </div>
                  <p className="mt-0.5 text-[10px] leading-snug text-slate-400">
                    {item.description}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Content: Client Tabs + Details */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Left Client List */}
          <div className="w-full shrink-0 space-y-1 overflow-y-auto border-b border-[color:var(--border-subtle)] bg-[var(--bg-primary-60)] p-2.5 sm:w-60 sm:border-b-0 sm:border-r">
            {clients.map((client) => {
              const selected = activeClient?.client_id === client.client_id;
              return (
                <button
                  key={client.client_id}
                  type="button"
                  onClick={() => {
                    setSelectedClientId(client.client_id);
                    setConnectResult(null);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition ${
                    selected
                      ? "bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                      : "text-[color:var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">
                      {client.display_name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                      <span className="uppercase">{client.transport}</span>
                      {client.detected && (
                        <span className="text-cyan-400">• Detected</span>
                      )}
                    </div>
                  </div>
                  {client.already_configured && (
                    <span
                      title="Configured"
                      className="ml-2 h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Right Client Config Detail */}
          <div className="flex min-w-0 flex-1 flex-col overflow-y-auto p-4">
            {error && (
              <div className="mb-3 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-rose-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {connectResult && (
              <div
                className={`mb-3 rounded-lg border px-3 py-2.5 ${
                  connectResult.success
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                    : "border-rose-500/40 bg-rose-500/15 text-rose-200"
                }`}
              >
                <div className="font-semibold">{connectResult.message}</div>
                <div className="mt-1 font-mono text-[10px] text-slate-300">
                  Target: {connectResult.config_path}
                </div>
                {connectResult.backup_path && (
                  <div className="mt-0.5 font-mono text-[10px] text-amber-300">
                    Backup created: {connectResult.backup_path}
                  </div>
                )}
              </div>
            )}

            {activeClient ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Cpu className="h-4 w-4 text-cyan-400" />
                      <h3 className="text-sm font-semibold text-slate-100">
                        {activeClient.display_name}
                      </h3>
                      <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] uppercase text-[color:var(--text-secondary)]">
                        {activeClient.transport}
                      </span>
                      {activeClient.already_configured && (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          Configured
                        </span>
                      )}
                    </div>
                    {activeClient.config_path && (
                      <div className="mt-1 font-mono text-[11px] text-slate-400">
                        Config: {activeClient.config_path}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopySnippet(activeClient)}
                      className="flex items-center gap-1.5 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[color:var(--text-primary)] transition hover:border-[color:var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    >
                      {copiedClientId === activeClient.client_id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span className="text-emerald-300">Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>Copy Snippet</span>
                        </>
                      )}
                    </button>

                    {activeClient.auto_connect_supported && (
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={() => void handleAutoConnect(activeClient)}
                        className="flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/30 disabled:opacity-40"
                      >
                        <FolderCog className="h-3.5 w-3.5" />
                        <span>
                          {connecting ? "Connecting..." : "Auto-Connect"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {activeClient.instructions && (
                  <p className="rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-[11px] leading-relaxed text-[color:var(--text-secondary)]">
                    {activeClient.instructions}
                  </p>
                )}

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[color:var(--text-muted)]">
                    <span>Configuration Snippet</span>
                    {activeClient.auto_connect_supported && (
                      <span className="text-[10px] text-[color:var(--text-muted)]">
                        Auto-Connect creates a .bak backup before merging safely
                      </span>
                    )}
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-sunken)] p-3 font-mono text-[11px] leading-relaxed text-cyan-200">
                    {activeClient.snippet}
                  </pre>
                </div>
              </div>
            ) : (
              <div className="py-10 text-center text-slate-500">
                {loading
                  ? "Loading MCP client configurations..."
                  : "No MCP client templates available."}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default McpHubModal;
