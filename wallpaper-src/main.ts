import "./style.css";
import { LiveSyncClient } from "./liveSync";
import { installDesktopStudio } from "./previewControls";
import { getNodeColorFromPalette, resolvePalette } from "./presets";
import { WallpaperRenderer } from "./renderer";
import { GraphSimulationManager } from "./simulation";
import type {
  DragBackgroundMode,
  HudState,
  SyncStatusKind,
  WallpaperConfig,
  WallpaperGraphSnapshot,
  WallpaperSimNode,
} from "./types";
import { WallpaperEngineBridge } from "./weBridge";

function bootstrap(): void {
  const canvas = document.getElementById(
    "wallpaper-canvas"
  ) as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error("Missing #wallpaper-canvas element");
  }

  const hudEl = document.getElementById("hud");
  const hudClockEl = document.getElementById("hud-clock");
  const hudDateEl = document.getElementById("hud-date");
  const hudDotEl = document.getElementById("hud-dot");
  const hudStatusEl = document.getElementById("hud-status");
  const hudStatsEl = document.getElementById("hud-stats");
  const hudEventEl = document.getElementById("hud-event");

  const renderer = new WallpaperRenderer(canvas);
  const sim = new GraphSimulationManager();

  let currentSnapshot: WallpaperGraphSnapshot | null = null;
  let hoveredId: string | null = null;
  let dragBgMode: DragBackgroundMode = "pan";

  // Unified pointer interaction state: supports node drag, background pan, 3D orbit, and Google-Maps double-click-drag zoom!
  let pointerMode: "none" | "node" | "pan" | "rotate" | "dblzoom" = "none";
  let draggedNode: WallpaperSimNode | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let pointerMovedDist = 0;
  let zoomAnchorX = 0;
  let zoomAnchorY = 0;
  let lastBgClickTime = 0;
  let lastBgClickX = 0;
  let lastBgClickY = 0;

  const mouseNorm = { x: 0, y: 0 };
  let mouseWorld: { x: number; y: number; active: boolean } | null = null;

  const hudState: HudState = {
    status: "demo",
    vaultName: "Synapse Vault",
    nodeCount: 0,
    edgeCount: 0,
    projectCount: 0,
    pendingInboxCount: 0,
    lastEventLabel: null,
    lastEventAt: 0,
    lastEventIsAi: false,
  };

  const formatStatusLabel = (status: SyncStatusKind): string => {
    switch (status) {
      case "desktop":
        return "Live • Synapse Desktop";
      case "mcp":
        return "Live • Synapse MCP";
      case "cached":
        return "Cached Graph";
      default:
        return "Offline Preview";
    }
  };

  const renderHud = (cfg: WallpaperConfig) => {
    if (!hudEl) return;
    hudEl.className = `pos-${cfg.hud_position}`;
    hudEl.style.opacity = String(cfg.hud_opacity);

    if (cfg.hud_position === "hidden") return;

    if (hudClockEl && hudDateEl) {
      if (cfg.hud_show_clock) {
        const now = new Date();
        hudClockEl.style.display = "block";
        hudDateEl.style.display = "block";
        hudClockEl.textContent = now.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        hudDateEl.textContent = now.toLocaleDateString("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric",
        });
      } else {
        hudClockEl.style.display = "none";
        hudDateEl.style.display = "none";
      }
    }

    if (hudDotEl && hudStatusEl) {
      hudDotEl.className = `hud-dot ${hudState.status}`;
      hudStatusEl.textContent = `${formatStatusLabel(hudState.status)} · ${hudState.vaultName}`;
    }

    if (hudStatsEl) {
      if (cfg.hud_show_stats) {
        hudStatsEl.style.display = "flex";
        const inboxHtml =
          hudState.pendingInboxCount > 0
            ? `<span><strong>${hudState.pendingInboxCount}</strong> inbox</span>`
            : "";
        hudStatsEl.innerHTML = `<span><strong>${hudState.nodeCount}</strong> nodes</span><span><strong>${hudState.edgeCount}</strong> links</span><span><strong>${hudState.projectCount}</strong> projects</span>${inboxHtml}`;
      } else {
        hudStatsEl.style.display = "none";
      }
    }

    if (hudEventEl) {
      const ageMs = Date.now() - hudState.lastEventAt;
      if (hudState.lastEventLabel && ageMs < 9000) {
        hudEventEl.textContent = hudState.lastEventLabel;
        hudEventEl.className = `hud-event visible ${
          hudState.lastEventIsAi ? "" : "human"
        }`;
      } else {
        hudEventEl.className = "hud-event";
      }
    }
  };

  let liveSync: LiveSyncClient | null = null;
  let configSaveTimer: number | null = null;
  let pendingConfigSave = false;
  let pendingSaveForReconnect = false;
  let userEditedSinceBoot = false;
  let hydratedDiskVaultPath: string | null = null;
  let isHydratingFromDisk = false;

  const scheduleConfigSave = () => {
    pendingConfigSave = true;
    pendingSaveForReconnect = false;
    if (configSaveTimer !== null) {
      window.clearTimeout(configSaveTimer);
    }
    configSaveTimer = window.setTimeout(async () => {
      configSaveTimer = null;
      const ok = liveSync
        ? await liveSync.saveWallpaperConfig(bridge.getConfig())
        : false;
      if (configSaveTimer === null) {
        pendingConfigSave = false;
        if (!ok) {
          pendingSaveForReconnect = true;
        }
      }
    }, 350);
  };

  const bridge = new WallpaperEngineBridge(
    (nextCfg, changedKeys, source) => {
      if (
        !isHydratingFromDisk &&
        currentSnapshot &&
        changedKeys.some((k) =>
          [
            "sync_synapse_filters",
            "show_orphans",
            "show_tags",
            "show_unresolved",
            "graph_spread",
            "node_size",
            "repel_force",
            "link_distance",
            "cluster_force",
          ].includes(k)
        )
      ) {
        sim.applySnapshot(currentSnapshot, nextCfg, false);
      }
      if (
        liveSync &&
        (changedKeys.includes("bridge_url") ||
          changedKeys.includes("fallback_url"))
      ) {
        liveSync.updateEndpoints(nextCfg.bridge_url, nextCfg.fallback_url);
      }
      if (source === "ui" || source === "we") {
        userEditedSinceBoot = true;
        scheduleConfigSave();
      }
      renderHud(nextCfg);
    },
    () => {
      // Target FPS updated automatically via bridge.getTargetFps()
    }
  );

  const fireShockwavesForIds = (
    ids: string[],
    reason: string,
    cfg: WallpaperConfig
  ) => {
    if (!cfg.live_shockwave || ids.length === 0) return;
    const { nodeColors } = resolvePalette(cfg, currentSnapshot);
    const isAi =
      reason.includes("ai") ||
      reason.includes("mcp") ||
      reason === "filesystem";
    let firstLabel: string | null = null;

    for (const id of ids) {
      const simNode = sim.getNodeById(id);
      if (!simNode) continue;
      if (!firstLabel) firstLabel = simNode.data.label;
      const color = isAi
        ? "#38bdf8"
        : getNodeColorFromPalette(
            simNode.data.node_type,
            simNode.data.is_tag_node,
            simNode.data.is_unresolved,
            nodeColors
          );
      renderer.triggerShockwave(simNode, color, isAi);
    }

    if (firstLabel) {
      hudState.lastEventLabel = `${isAi ? "⚡ Synced" : "✎ Updated"}: ${firstLabel}`;
      hudState.lastEventAt = Date.now();
      hudState.lastEventIsAi = isAi;
      renderHud(cfg);
    }
  };

  // Install On-Screen Desktop Toolbar + Tabbed Customization Studio (works inside Wallpaper Engine AND browser!)
  const studio = installDesktopStudio(bridge, renderer, {
    onResetView: () => {
      renderer.resetCamera();
      sim.unpinAllNodes();
    },
    onReheatPhysics: () => {
      sim.unpinAllNodes();
      sim.reheat(0.65);
    },
    onTriggerDemoShockwave: () => {
      const nodes = sim.getNodes();
      if (nodes.length === 0) return;
      const pick =
        nodes.find((n) => n.data.node_type === "core") ??
        nodes[Math.floor(Math.random() * nodes.length)];
      fireShockwavesForIds([pick.id], "ai_tool_write", bridge.getConfig());
    },
    onDragModeChange: (mode) => {
      dragBgMode = mode;
    },
    getDragMode: () => dragBgMode,
  });

  const initialCfg = bridge.getConfig();
  liveSync = new LiveSyncClient(
    initialCfg.bridge_url,
    initialCfg.fallback_url,
    {
      onSnapshot: (snapshot, status, changedIds, isLiveDelta) => {
        if (status === "desktop" || status === "mcp") {
          if (hydratedDiskVaultPath !== snapshot.vault_path) {
            hydratedDiskVaultPath = snapshot.vault_path;
            if (
              snapshot.wallpaper_config &&
              typeof snapshot.wallpaper_config === "object" &&
              Object.keys(snapshot.wallpaper_config).length > 0
            ) {
              if (!pendingConfigSave && !userEditedSinceBoot) {
                isHydratingFromDisk = true;
                try {
                  bridge.applyPersistedConfig(snapshot.wallpaper_config);
                } finally {
                  isHydratingFromDisk = false;
                }
              } else if (pendingSaveForReconnect) {
                scheduleConfigSave();
              }
            } else if (userEditedSinceBoot || bridge.hasLocalUserConfig()) {
              scheduleConfigSave();
            }
          } else if (pendingSaveForReconnect) {
            scheduleConfigSave();
          }
        }

        currentSnapshot = snapshot;
        const cfg = bridge.getConfig();
        sim.applySnapshot(snapshot, cfg, isLiveDelta);

        hudState.status = status;
        hudState.vaultName = snapshot.vault_name || "Synapse Vault";
        hudState.nodeCount = snapshot.graph.nodes.filter(
          (n) => !n.is_tag_node && !n.is_unresolved
        ).length;
        hudState.edgeCount = snapshot.graph.edges.length;
        hudState.projectCount = snapshot.graph.nodes.filter(
          (n) => n.node_type === "project" && !n.is_tag_node && !n.is_unresolved
        ).length;
        hudState.pendingInboxCount = snapshot.pending_inbox_count ?? 0;

        if (isLiveDelta) {
          fireShockwavesForIds(changedIds, snapshot.reason, cfg);
        } else {
          renderHud(cfg);
        }
      },
      onStatusChange: (status) => {
        hudState.status = status;
        renderHud(bridge.getConfig());
      },
    }
  );
  liveSync.start();

  // Resize handler
  const handleResize = () => {
    renderer.resize(
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio || 1
    );
  };
  handleResize();
  window.addEventListener("resize", handleResize);

  // 1. Native Wheel Zoom (works in Wallpaper Editor preview & any web browser)
  canvas.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      e.preventDefault();
      const cfg = bridge.getConfig();
      const factor = Math.exp(-e.deltaY * 0.0014);
      renderer.zoomAtScreenPoint(e.clientX, e.clientY, factor, cfg);
      studio.syncZoomReadout();
    },
    { passive: false }
  );

  // 2. Pointer Down: Node Drag, Background Pan / 3D Rotate, or Double-Click-Drag Desktop Zoom!
  canvas.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    const cfg = bridge.getConfig();
    const audio = bridge.getAudio();

    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors in embedded webviews
    }

    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    pointerMovedDist = 0;

    // Middle mouse button or Alt+LeftClick always rotates in 2.5D/3D (or pans in 2D)
    if (e.button === 1 || e.altKey) {
      pointerMode = cfg.view_mode === "2d" ? "pan" : "rotate";
      canvas.style.cursor = "grabbing";
      return;
    }

    const hit = cfg.mouse_drag_enabled
      ? renderer.findNodeAtScreen(e.clientX, e.clientY, sim.getNodes())
      : null;

    if (hit) {
      pointerMode = "node";
      draggedNode = hit;
      const world = renderer.screenToWorldAtNodeDepth(
        e.clientX,
        e.clientY,
        hit,
        cfg,
        audio
      );
      sim.setDragWorldPosition(hit, world.x, world.y, cfg);
      canvas.style.cursor = "grabbing";
      return;
    }

    // Check for Double-Click on empty space -> Google-Maps-style Double-Click & Drag Up/Down Zoom!
    const now = performance.now();
    const dtClick = now - lastBgClickTime;
    const distClick = Math.hypot(
      e.clientX - lastBgClickX,
      e.clientY - lastBgClickY
    );
    if (dtClick < 340 && distClick < 26) {
      pointerMode = "dblzoom";
      zoomAnchorX = e.clientX;
      zoomAnchorY = e.clientY;
      lastBgClickTime = 0;
      canvas.style.cursor = "ns-resize";
      return;
    }

    lastBgClickTime = now;
    lastBgClickX = e.clientX;
    lastBgClickY = e.clientY;

    pointerMode =
      cfg.view_mode !== "2d" && dragBgMode === "rotate" ? "rotate" : "pan";
    canvas.style.cursor = "grabbing";
  });

  // 3. Pointer Move: Smooth Drag / Pan / 3D Orbit / Double-Click Zoom / Hover
  window.addEventListener("pointermove", (e: PointerEvent) => {
    const cfg = bridge.getConfig();
    const audio = bridge.getAudio();
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    mouseNorm.x = (e.clientX / w - 0.5) * 2;
    mouseNorm.y = (e.clientY / h - 0.5) * 2;

    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    pointerMovedDist += Math.hypot(dx, dy);

    if (pointerMode === "node" && draggedNode) {
      const world = renderer.screenToWorldAtNodeDepth(
        e.clientX,
        e.clientY,
        draggedNode,
        cfg,
        audio
      );
      sim.setDragWorldPosition(draggedNode, world.x, world.y, cfg);
      canvas.style.cursor = "grabbing";
      return;
    }

    if (pointerMode === "pan") {
      renderer.panBy(dx, dy);
      canvas.style.cursor = "grabbing";
      return;
    }

    if (pointerMode === "rotate") {
      renderer.rotateCameraBy(dx * 0.0065, dy * 0.0065);
      canvas.style.cursor = "grabbing";
      return;
    }

    if (pointerMode === "dblzoom") {
      // Drag down = zoom in, drag up = zoom out (around initial double-click anchor)
      const factor = Math.exp(dy * 0.0085);
      renderer.zoomAtScreenPoint(zoomAnchorX, zoomAnchorY, factor, cfg);
      studio.syncZoomReadout();
      canvas.style.cursor = "ns-resize";
      return;
    }

    // Idle cursor movement: update elastic force field & hover highlight
    const worldCursor = renderer.screenToWorldAtNodeDepth(
      e.clientX,
      e.clientY,
      null,
      cfg,
      audio
    );
    mouseWorld = { x: worldCursor.x, y: worldCursor.y, active: true };

    if (cfg.mouse_hover_focus || cfg.mouse_drag_enabled) {
      const hit = renderer.findNodeAtScreen(
        e.clientX,
        e.clientY,
        sim.getNodes()
      );
      hoveredId = hit ? hit.id : null;
      canvas.style.cursor = hit ? "pointer" : "grab";
    } else {
      hoveredId = null;
      canvas.style.cursor = "grab";
    }
  });

  // 4. Pointer Up / Cancel
  const endPointer = (e?: PointerEvent) => {
    if (pointerMode === "dblzoom" && pointerMovedDist < 6 && e) {
      // Quick double-click without dragging -> step zoom in toward cursor!
      renderer.zoomAtScreenPoint(e.clientX, e.clientY, 1.35, bridge.getConfig());
      studio.syncZoomReadout();
    }
    if (draggedNode) {
      sim.releaseDrag(draggedNode);
      draggedNode = null;
    }
    pointerMode = "none";
    canvas.style.cursor = hoveredId ? "pointer" : "grab";
  };

  window.addEventListener("pointerup", (e) => endPointer(e));
  window.addEventListener("pointercancel", () => endPointer());
  window.addEventListener("pointerleave", () => {
    mouseWorld = null;
    if (pointerMode === "none") {
      hoveredId = null;
    }
  });

  // Keyboard shortcuts (+ / - / 0) when focused in browser or editor
  window.addEventListener("keydown", (e) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement
    ) {
      return;
    }
    if (e.key === "+" || e.key === "=") {
      renderer.setUserZoomCentered(renderer.getUserZoom() * 1.18);
      studio.syncZoomReadout();
    } else if (e.key === "-" || e.key === "_") {
      renderer.setUserZoomCentered(renderer.getUserZoom() / 1.18);
      studio.syncZoomReadout();
    } else if (e.key === "0") {
      renderer.resetCamera();
      sim.unpinAllNodes();
      studio.syncZoomReadout();
    }
  });

  // Clock + toast auto-fade refresh every second
  window.setInterval(() => {
    renderHud(bridge.getConfig());
  }, 1000);

  // Main FPS-capped animation loop
  let lastFrameMs = performance.now();
  let lastRenderMs = lastFrameMs;

  const tick = (nowMs: number) => {
    const targetFps = bridge.getTargetFps();
    const minInterval = targetFps >= 120 ? 0 : 1000 / Math.max(10, targetFps);
    const elapsedSinceRender = nowMs - lastRenderMs;

    if (elapsedSinceRender >= minInterval * 0.92) {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) * 0.001));
      lastFrameMs = nowMs;
      lastRenderMs = nowMs;

      const cfg = bridge.getConfig();
      const audio = bridge.getAudio();
      const timeSec = nowMs * 0.001;

      sim.updateKinematics(
        timeSec,
        dt,
        cfg,
        audio,
        mouseWorld,
        draggedNode ? draggedNode.id : null
      );

      renderer.renderFrame(
        timeSec,
        dt,
        sim,
        cfg,
        currentSnapshot,
        audio,
        mouseNorm,
        hoveredId,
        pointerMode !== "none"
      );
    }

    requestAnimationFrame(tick);
  };

  requestAnimationFrame(tick);
}

bootstrap();
