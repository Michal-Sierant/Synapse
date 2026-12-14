import { DEMO_GRAPH_SNAPSHOT } from "./presets";
import type {
  SyncStatusKind,
  WallpaperConfig,
  WallpaperGraphSnapshot,
} from "./types";

const CACHE_KEY = "synapse_wallpaper_cache_v1";

export interface LiveSyncCallbacks {
  onSnapshot: (
    snapshot: WallpaperGraphSnapshot,
    status: SyncStatusKind,
    changedIds: string[],
    isLiveDelta: boolean
  ) => void;
  onStatusChange: (status: SyncStatusKind) => void;
}

function normalizeBaseUrl(url: string, defaultUrl: string): string {
  const clean = (url || defaultUrl).trim().replace(/\/+$/, "");
  return clean.length > 0 ? clean : defaultUrl;
}

function loadCachedSnapshot(): WallpaperGraphSnapshot | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WallpaperGraphSnapshot;
    if (parsed && parsed.graph && Array.isArray(parsed.graph.nodes)) {
      return parsed;
    }
  } catch {
    // Ignore invalid localStorage state
  }
  return null;
}

function saveCachedSnapshot(snapshot: WallpaperGraphSnapshot): void {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
}

export function diffSnapshots(
  prev: WallpaperGraphSnapshot | null,
  next: WallpaperGraphSnapshot
): string[] {
  const explicit = Array.isArray(next.changed_node_ids)
    ? next.changed_node_ids.filter(Boolean)
    : [];

  if (!prev) {
    return explicit;
  }

  const prevMap = new Map(prev.graph.nodes.map((n) => [n.id, n]));
  const diffIds = new Set<string>(explicit);

  for (const node of next.graph.nodes) {
    const old = prevMap.get(node.id);
    if (!old) {
      diffIds.add(node.id);
    } else if (
      old.label !== node.label ||
      old.in_degree !== node.in_degree ||
      old.out_degree !== node.out_degree ||
      old.has_pending_inbox !== node.has_pending_inbox ||
      old.modified_recently_by_agent !== node.modified_recently_by_agent
    ) {
      diffIds.add(node.id);
    }
  }

  return Array.from(diffIds);
}

export class LiveSyncClient {
  private primaryUrl: string;
  private fallbackUrl: string;
  private activeSource: "primary" | "fallback" = "primary";
  private eventSource: EventSource | null = null;
  private retryTimer: number | null = null;
  private retryCount = 0;
  private destroyed = false;
  private currentSnapshot: WallpaperGraphSnapshot | null = null;
  private currentStatus: SyncStatusKind = "demo";
  private readonly callbacks: LiveSyncCallbacks;

  constructor(
    primaryUrl: string,
    fallbackUrl: string,
    callbacks: LiveSyncCallbacks
  ) {
    this.primaryUrl = normalizeBaseUrl(primaryUrl, "http://127.0.0.1:3846");
    this.fallbackUrl = normalizeBaseUrl(fallbackUrl, "http://127.0.0.1:3845");
    this.callbacks = callbacks;
  }

  start(): void {
    const cached = loadCachedSnapshot();
    if (cached) {
      this.currentSnapshot = cached;
      this.currentStatus = "cached";
      this.callbacks.onSnapshot(cached, "cached", [], false);
    } else {
      this.currentSnapshot = DEMO_GRAPH_SNAPSHOT;
      this.currentStatus = "demo";
      this.callbacks.onSnapshot(DEMO_GRAPH_SNAPSHOT, "demo", [], false);
    }

    this.connect();
  }

  updateEndpoints(primaryUrl: string, fallbackUrl: string): void {
    const nextPrimary = normalizeBaseUrl(primaryUrl, "http://127.0.0.1:3846");
    const nextFallback = normalizeBaseUrl(fallbackUrl, "http://127.0.0.1:3845");
    if (nextPrimary === this.primaryUrl && nextFallback === this.fallbackUrl) {
      return;
    }
    this.primaryUrl = nextPrimary;
    this.fallbackUrl = nextFallback;
    this.activeSource = "primary";
    this.retryCount = 0;
    this.reconnectNow();
  }

  destroy(): void {
    this.destroyed = true;
    this.closeStream();
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  getActiveBaseUrl(): string | null {
    if (this.currentStatus === "desktop" || this.currentStatus === "mcp") {
      return this.activeSource === "primary"
        ? this.primaryUrl
        : this.fallbackUrl;
    }
    return null;
  }

  async saveWallpaperConfig(cfg: WallpaperConfig): Promise<boolean> {
    const baseUrl = this.getActiveBaseUrl();
    if (!baseUrl) return false;
    try {
      const res = await fetch(`${baseUrl}/api/wallpaper/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private reconnectNow(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.closeStream();
    this.connect();
  }

  private closeStream(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  private connect(): void {
    if (this.destroyed) return;
    this.closeStream();

    const base =
      this.activeSource === "primary" ? this.primaryUrl : this.fallbackUrl;
    const sseUrl = `${base}/api/wallpaper/events`;

    let es: EventSource;
    try {
      es = new EventSource(sseUrl);
    } catch {
      this.scheduleFailover();
      return;
    }

    this.eventSource = es;

    es.addEventListener("snapshot", (ev: MessageEvent<string>) => {
      this.handleIncomingPayload(ev.data);
    });

    es.onmessage = (ev: MessageEvent<string>) => {
      this.handleIncomingPayload(ev.data);
    };

    es.onopen = () => {
      this.retryCount = 0;
    };

    es.onerror = () => {
      this.closeStream();
      if (this.currentStatus === "desktop" || this.currentStatus === "mcp") {
        this.currentStatus = this.currentSnapshot?.source === "demo" ? "demo" : "cached";
        this.callbacks.onStatusChange(this.currentStatus);
      }
      this.scheduleFailover();
    };
  }

  private handleIncomingPayload(raw: string): void {
    if (!raw || raw === "{}") return;
    try {
      const incoming = JSON.parse(raw) as WallpaperGraphSnapshot;
      if (!incoming || !incoming.graph || !Array.isArray(incoming.graph.nodes)) {
        return;
      }

      const prevWasLive =
        this.currentStatus === "desktop" || this.currentStatus === "mcp";
      const isInit = incoming.reason === "init" || incoming.reason === "poll";
      const changedIds = diffSnapshots(this.currentSnapshot, incoming);
      const isLiveDelta = prevWasLive && !isInit && changedIds.length > 0;

      this.currentSnapshot = incoming;
      const nextStatus: SyncStatusKind =
        incoming.source === "synapse-mcp" ? "mcp" : "desktop";
      this.currentStatus = nextStatus;

      saveCachedSnapshot(incoming);
      this.callbacks.onSnapshot(incoming, nextStatus, changedIds, isLiveDelta);
    } catch {
      // Ignore malformed SSE event frames
    }
  }

  private scheduleFailover(): void {
    if (this.destroyed) return;
    this.retryCount++;

    // Alternate between primary (:3846) and fallback (:3845) on disconnect
    if (this.fallbackUrl && this.fallbackUrl !== this.primaryUrl) {
      this.activeSource =
        this.activeSource === "primary" ? "fallback" : "primary";
    }

    const delayMs =
      this.retryCount <= 2
        ? 900
        : Math.min(6000, 1800 + (this.retryCount - 2) * 800);

    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delayMs);
  }
}
