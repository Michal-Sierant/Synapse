import type { WallpaperRenderer } from "./renderer";
import type {
  BackgroundStyle,
  DragBackgroundMode,
  HudPosition,
  LabelMode,
  MouseForceMode,
  PresetId,
  ViewMode,
  WallpaperConfig,
} from "./types";
import type { WallpaperEngineBridge } from "./weBridge";

export interface DesktopStudioCallbacks {
  onResetView: () => void;
  onReheatPhysics: () => void;
  onTriggerDemoShockwave: () => void;
  onDragModeChange: (mode: DragBackgroundMode) => void;
  getDragMode: () => DragBackgroundMode;
}

type StudioTab = "theme" | "view" | "physics" | "fx" | "more";

const QUICK_SWATCHES = [
  "#f59e0b",
  "#38bdf8",
  "#3b82f6",
  "#10b981",
  "#06b6d4",
  "#8b5cf6",
  "#ec4899",
  "#f43f5e",
  "#eab308",
  "#94a3b8",
  "#060913",
  "#000000",
];

export interface DesktopStudioController {
  syncZoomReadout: () => void;
  syncVisibility: (cfg: WallpaperConfig) => void;
}

export function installDesktopStudio(
  bridge: WallpaperEngineBridge,
  renderer: WallpaperRenderer,
  callbacks: DesktopStudioCallbacks
): DesktopStudioController {
  let activeTab: StudioTab = "physics";
  let holdZoomTimer: number | null = null;

  // 1. Floating Mini-Toolbar (Zoom -, Slider, Zoom +, Reset, Pan/3D-Orbit, 2D/2.5D/3D, Settings)
  const toolbar = document.createElement("div");
  toolbar.id = "desktop-toolbar";

  toolbar.innerHTML = `
    <div class="dtb-group">
      <button type="button" class="dtb-btn" id="dtb-zoom-out" title="Zoom out (hold)">−</button>
      <input type="range" id="dtb-zoom-slider" min="0.25" max="3.5" step="0.02" value="1" title="Graph zoom" />
      <button type="button" class="dtb-btn" id="dtb-zoom-in" title="Zoom in (hold)">+</button>
      <button type="button" class="dtb-btn dtb-readout" id="dtb-reset-view" title="Reset view and zoom (100%)">100%</button>
    </div>
    <div class="dtb-sep"></div>
    <div class="dtb-group">
      <button type="button" class="dtb-btn dtb-mode" data-view="2d" title="2D Flat Graph">2D</button>
      <button type="button" class="dtb-btn dtb-mode" data-view="2.5d" title="2.5D Parallax">2.5D</button>
      <button type="button" class="dtb-btn dtb-mode" data-view="3d" title="3D Galaxy">3D</button>
    </div>
    <div class="dtb-sep"></div>
    <div class="dtb-group">
      <button type="button" class="dtb-btn" id="dtb-drag-mode" title="Background drag mode: Pan or 3D Camera Orbit">✥ Pan</button>
      <button type="button" class="dtb-btn dtb-accent" id="dtb-open-studio" title="Open full wallpaper customization">⚙ Edit</button>
    </div>
  `;

  // 2. Full Tabbed On-Screen Customization Studio
  const drawer = document.createElement("aside");
  drawer.id = "studio-drawer";
  drawer.className = "hidden";

  drawer.innerHTML = `
    <div class="sd-header">
      <div class="sd-title">
        <span class="sd-badge">SYNAPSE</span>
        <span>Wallpaper Customization</span>
      </div>
      <button type="button" class="sd-close" id="sd-close-btn" title="Close">×</button>
    </div>

    <div class="sd-tabs">
      <button type="button" class="sd-tab" data-tab="theme">Theme</button>
      <button type="button" class="sd-tab" data-tab="view">Camera</button>
      <button type="button" class="sd-tab active" data-tab="physics">Physics</button>
      <button type="button" class="sd-tab" data-tab="fx">Glow & FX</button>
      <button type="button" class="sd-tab" data-tab="more">More</button>
    </div>

    <div class="sd-body">
      <!-- TAB: THEME -->
      <div class="sd-pane hidden" data-pane="theme">
        <label class="sd-row">
          <div class="sd-lbl"><span>Color Preset</span></div>
          <select data-str="preset">
            <option value="synapse_sync">Synapse Live Sync (from app)</option>
            <option value="deep_space">Deep Space Nebula</option>
            <option value="cyber_neon">Cyber Neon</option>
            <option value="oled_minimal">OLED Pure Black</option>
            <option value="solar_core">Solar Core</option>
            <option value="aurora_frost">Aurora Frost</option>
            <option value="dracula_violet">Dracula Violet</option>
            <option value="custom">Custom Colors</option>
          </select>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Background Style</span></div>
          <select data-str="background_style">
            <option value="nebula_stars">Nebula + Stars</option>
            <option value="starfield">Deep Starfield</option>
            <option value="dotgrid">Synapse Dot Grid</option>
            <option value="cybergrid">Cyber Horizon</option>
            <option value="oled">Pure OLED Black</option>
          </select>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Edge Vignette</span><span class="sd-val" data-val="bg_vignette"></span></div>
          <input type="range" min="0" max="1" step="0.05" data-num="bg_vignette" />
        </label>

        <div class="sd-custom-colors" id="sd-custom-colors-box">
          <div class="sd-section-lbl">Custom Colors (Custom mode)</div>
          <div class="sd-color-grid">
            <label class="sd-color-item"><span>Background</span><input type="color" data-color="bg_color" /></label>
            <label class="sd-color-item"><span>Accent</span><input type="color" data-color="accent_color" /></label>
            <label class="sd-color-item"><span>Core</span><input type="color" data-color="color_core" /></label>
            <label class="sd-color-item"><span>Project</span><input type="color" data-color="color_project" /></label>
            <label class="sd-color-item"><span>Skill</span><input type="color" data-color="color_skill" /></label>
            <label class="sd-color-item"><span>Instruct.</span><input type="color" data-color="color_instruction" /></label>
            <label class="sd-color-item"><span>Chat</span><input type="color" data-color="color_conversation" /></label>
            <label class="sd-color-item"><span>Wiki</span><input type="color" data-color="color_wiki" /></label>
          </div>
          <div class="sd-swatches" id="sd-accent-swatches" title="Quick accent color picker"></div>
        </div>
      </div>

      <!-- TAB: VIEW & CAMERA -->
      <div class="sd-pane hidden" data-pane="view">
        <label class="sd-row">
          <div class="sd-lbl"><span>Projection Mode</span></div>
          <select data-str="view_mode">
            <option value="2d">2D Constellation (like Synapse)</option>
            <option value="2.5d">2.5D Parallax with Depth</option>
            <option value="3d">3D Galaxy (full orbit)</option>
          </select>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Base Camera Zoom</span><span class="sd-val" data-val="camera_zoom"></span></div>
          <input type="range" min="0.35" max="2.5" step="0.05" data-num="camera_zoom" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>3D Perspective Depth (FOV)</span><span class="sd-val" data-val="camera_fov"></span></div>
          <input type="range" min="450" max="1600" step="25" data-num="camera_fov" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>3D Camera Pitch Tilt</span><span class="sd-val" data-val="camera_tilt_x"></span></div>
          <input type="range" min="-55" max="55" step="1" data-num="camera_tilt_x" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>3D Camera Auto-Rotate</span><span class="sd-val" data-val="camera_auto_rotate"></span></div>
          <input type="range" min="-1.5" max="1.5" step="0.05" data-num="camera_auto_rotate" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Frame Offset X (%)</span><span class="sd-val" data-val="offset_x"></span></div>
          <input type="range" min="-40" max="40" step="1" data-num="offset_x" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Frame Offset Y (%)</span><span class="sd-val" data-val="offset_y"></span></div>
          <input type="range" min="-40" max="40" step="1" data-num="offset_y" />
        </label>

        <div class="sd-hint">
          💡 <strong>Desktop tip:</strong> Drag the background to pan the view (or orbit in 3D after switching to <em>↻ 3D Orbit</em>). Double-click and drag up/down or use the toolbar slider to zoom smoothly!
        </div>
      </div>

      <!-- TAB: PHYSICS & ORBIT -->
      <div class="sd-pane" data-pane="physics">
        <label class="sd-row">
          <div class="sd-lbl"><span>Node Repel Force</span><span class="sd-val" data-val="repel_force"></span></div>
          <input type="range" min="60" max="750" step="10" data-num="repel_force" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Link Distance</span><span class="sd-val" data-val="link_distance"></span></div>
          <input type="range" min="40" max="200" step="2" data-num="link_distance" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Project Cluster Gravity</span><span class="sd-val" data-val="cluster_force"></span></div>
          <input type="range" min="0" max="1" step="0.02" data-num="cluster_force" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Constellation Spread</span><span class="sd-val" data-val="graph_spread"></span></div>
          <input type="range" min="0.5" max="2.0" step="0.05" data-num="graph_spread" />
        </label>

        <div class="sd-divider"></div>

        <label class="sd-row">
          <div class="sd-lbl"><span>Cluster Orbit Speed (around core)</span><span class="sd-val" data-val="orbit_global_speed"></span></div>
          <input type="range" min="-1.5" max="1.5" step="0.02" data-num="orbit_global_speed" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Note Orbit Speed (around project)</span><span class="sd-val" data-val="orbit_local_speed"></span></div>
          <input type="range" min="-2.0" max="2.0" step="0.05" data-num="orbit_local_speed" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Breathing Amplitude (Float)</span><span class="sd-val" data-val="breathing_amplitude"></span></div>
          <input type="range" min="0" max="18" step="0.5" data-num="breathing_amplitude" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Breathing Speed</span><span class="sd-val" data-val="breathing_speed"></span></div>
          <input type="range" min="0" max="2.5" step="0.05" data-num="breathing_speed" />
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="show_orbit_rings" />
          <span>Show orbit rings</span>
        </label>

        <button type="button" class="sd-action" id="sd-reheat-btn">
          ↻ Reheat & layout graph physics
        </button>
      </div>

      <!-- TAB: GLOW & FX -->
      <div class="sd-pane hidden" data-pane="fx">
        <label class="sd-row">
          <div class="sd-lbl"><span>Neon Glow Intensity</span><span class="sd-val" data-val="glow_intensity"></span></div>
          <input type="range" min="0" max="2.5" step="0.05" data-num="glow_intensity" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Glow Radius</span><span class="sd-val" data-val="glow_radius"></span></div>
          <input type="range" min="1.0" max="4.5" step="0.1" data-num="glow_radius" />
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="pulse_enabled" />
          <span>Synaptic pulses along edges</span>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Pulse Count</span><span class="sd-val" data-val="pulse_density"></span></div>
          <input type="range" min="0" max="120" step="2" data-num="pulse_density" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Pulse Speed</span><span class="sd-val" data-val="pulse_speed"></span></div>
          <input type="range" min="0.2" max="3.0" step="0.05" data-num="pulse_speed" />
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="live_shockwave" />
          <span>Shockwave on edit / AI</span>
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="show_cluster_halos" />
          <span>Project constellation halos</span>
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="show_ai_indicators" />
          <span>AI activity (24h) & Inbox rings</span>
        </label>

        <button type="button" class="sd-action" id="sd-shockwave-btn">
          ⚡ Simulate Live AI Shockwave
        </button>
      </div>

      <!-- TAB: MORE (NODES, MOUSE, AUDIO, HUD) -->
      <div class="sd-pane hidden" data-pane="more">
        <label class="sd-row">
          <div class="sd-lbl"><span>Node Size</span><span class="sd-val" data-val="node_size"></span></div>
          <input type="range" min="0.5" max="2.2" step="0.05" data-num="node_size" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Edge Opacity</span><span class="sd-val" data-val="edge_opacity"></span></div>
          <input type="range" min="0.05" max="0.9" step="0.02" data-num="edge_opacity" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Edge Thickness</span><span class="sd-val" data-val="edge_thickness"></span></div>
          <input type="range" min="0.4" max="3.0" step="0.05" data-num="edge_thickness" />
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="edge_curved" />
          <span>Curved connection lines</span>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Node Labels</span></div>
          <select data-str="label_mode">
            <option value="important">Core & Projects (+ zoom/hover)</option>
            <option value="hover">Hover only</option>
            <option value="all">Always all</option>
            <option value="none">Hidden</option>
          </select>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Label Font Size</span><span class="sd-val" data-val="label_size"></span></div>
          <input type="range" min="8" max="18" step="1" data-num="label_size" />
        </label>

        <div class="sd-divider"></div>

        <label class="sd-row">
          <div class="sd-lbl"><span>Cursor Force Field</span></div>
          <select data-str="mouse_force_mode">
            <option value="off">Off (stable graph)</option>
            <option value="repel">Spring Repel</option>
            <option value="attract">Spring Attract</option>
          </select>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Mouse Parallax</span><span class="sd-val" data-val="mouse_parallax"></span></div>
          <input type="range" min="0" max="1.8" step="0.05" data-num="mouse_parallax" />
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="mouse_hover_focus" />
          <span>Highlight neighbors on hover</span>
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="mouse_drag_enabled" />
          <span>Allow dragging nodes with mouse</span>
        </label>

        <div class="sd-divider"></div>

        <label class="sd-check">
          <input type="checkbox" data-bool="sync_synapse_filters" />
          <span>Sync filters with Synapse</span>
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="show_orphans" />
          <span>Show orphan nodes</span>
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="show_tags" />
          <span>Show tag nodes (#tags)</span>
        </label>

        <div class="sd-divider"></div>

        <label class="sd-check">
          <input type="checkbox" data-bool="audio_enabled" />
          <span>Audio / music reactivity</span>
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Audio Sensitivity</span><span class="sd-val" data-val="audio_sensitivity"></span></div>
          <input type="range" min="0.2" max="3.0" step="0.05" data-num="audio_sensitivity" />
        </label>

        <label class="sd-row">
          <div class="sd-lbl"><span>Clock & Stats Position (HUD)</span></div>
          <select data-str="hud_position">
            <option value="bottom-right">Bottom Right</option>
            <option value="bottom-left">Bottom Left</option>
            <option value="top-right">Top Right</option>
            <option value="top-left">Top Left</option>
            <option value="hidden">Hidden</option>
          </select>
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="hud_show_clock" />
          <span>Show clock & date in HUD</span>
        </label>

        <label class="sd-check">
          <input type="checkbox" data-bool="hud_show_stats" />
          <span>Show node counts & Live Sync</span>
        </label>

        <button type="button" class="sd-action sd-danger" id="sd-reset-defaults">
          Restore Default Settings
        </button>
      </div>
    </div>
  `;

  // Prevent pointer/wheel events on UI controls from reaching canvas pan/drag/zoom
  const stopCanvasEvents = (el: HTMLElement) => {
    for (const evt of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "mousedown",
      " click",
      "dblclick",
      "wheel",
    ]) {
      el.addEventListener(evt.trim(), (e) => e.stopPropagation());
    }
  };
  stopCanvasEvents(toolbar);
  stopCanvasEvents(drawer);

  document.body.appendChild(toolbar);
  document.body.appendChild(drawer);

  // Quick color swatches for accent/custom theme
  const swatchContainer = drawer.querySelector("#sd-accent-swatches");
  if (swatchContainer) {
    for (const hex of QUICK_SWATCHES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sd-swatch";
      btn.style.background = hex;
      btn.title = `Set accent color: ${hex}`;
      btn.addEventListener("click", () => {
        bridge.updateConfigPartial({
          preset: "custom",
          accent_color: hex,
        });
      });
      swatchContainer.appendChild(btn);
    }
  }

  // Tab switching
  const setTab = (next: StudioTab) => {
    activeTab = next;
    drawer.querySelectorAll<HTMLButtonElement>(".sd-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === activeTab);
    });
    drawer.querySelectorAll<HTMLElement>(".sd-pane").forEach((pane) => {
      pane.classList.toggle("hidden", pane.dataset.pane !== activeTab);
    });
  };

  drawer.querySelectorAll<HTMLButtonElement>(".sd-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const t = btn.dataset.tab as StudioTab | undefined;
      if (t) setTab(t);
    });
  });

  // Open / close drawer
  const toggleDrawer = () => {
    drawer.classList.toggle("hidden");
    toolbar.classList.toggle("studio-open", !drawer.classList.contains("hidden"));
  };

  toolbar
    .querySelector("#dtb-open-studio")
    ?.addEventListener("click", toggleDrawer);
  drawer
    .querySelector("#sd-close-btn")
    ?.addEventListener("click", toggleDrawer);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      toggleDrawer();
    }
  });

  // Toolbar Zoom -, Slider, Zoom +, Reset
  const zoomSlider = toolbar.querySelector<HTMLInputElement>("#dtb-zoom-slider")!;
  const zoomReadout = toolbar.querySelector<HTMLButtonElement>("#dtb-reset-view")!;
  const dragModeBtn = toolbar.querySelector<HTMLButtonElement>("#dtb-drag-mode")!;

  const syncZoomReadout = () => {
    const z = renderer.getUserZoom();
    zoomSlider.value = String(Math.max(0.25, Math.min(3.5, z)));
    zoomReadout.textContent = `${Math.round(
      renderer.getEffectiveZoom(bridge.getConfig()) * 100
    )}%`;
  };

  const stopHoldZoom = () => {
    if (holdZoomTimer !== null) {
      window.clearInterval(holdZoomTimer);
      holdZoomTimer = null;
    }
  };

  const bindZoomButton = (selector: string, factorStep: number) => {
    const btn = toolbar.querySelector<HTMLButtonElement>(selector);
    if (!btn) return;
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      renderer.setUserZoomCentered(renderer.getUserZoom() * factorStep);
      syncZoomReadout();
      stopHoldZoom();
      holdZoomTimer = window.setInterval(() => {
        renderer.setUserZoomCentered(
          renderer.getUserZoom() * (factorStep > 1 ? 1.045 : 0.957)
        );
        syncZoomReadout();
      }, 32);
    });
    btn.addEventListener("pointerup", stopHoldZoom);
    btn.addEventListener("pointerleave", stopHoldZoom);
    btn.addEventListener("pointercancel", stopHoldZoom);
  };

  bindZoomButton("#dtb-zoom-in", 1.16);
  bindZoomButton("#dtb-zoom-out", 1 / 1.16);

  zoomSlider.addEventListener("input", () => {
    renderer.setUserZoomCentered(Number(zoomSlider.value));
    syncZoomReadout();
  });

  zoomReadout.addEventListener("click", () => {
    callbacks.onResetView();
    syncZoomReadout();
  });

  // Toolbar quick view modes (2D / 2.5D / 3D)
  toolbar.querySelectorAll<HTMLButtonElement>(".dtb-mode").forEach((btn) => {
    btn.addEventListener("click", () => {
      const vm = btn.dataset.view as ViewMode;
      bridge.updateConfigPartial({ view_mode: vm });
      if (vm === "2d" && callbacks.getDragMode() === "rotate") {
        callbacks.onDragModeChange("pan");
      }
      syncDragModeBtn();
    });
  });

  const syncDragModeBtn = () => {
    const mode = callbacks.getDragMode();
    const vm = bridge.getConfig().view_mode;
    if (vm === "2d") {
      dragModeBtn.textContent = "✥ Pan";
      dragModeBtn.style.opacity = "0.55";
    } else {
      dragModeBtn.style.opacity = "1";
      dragModeBtn.textContent = mode === "rotate" ? "↻ 3D Orbit" : "✥ Pan";
      dragModeBtn.classList.toggle("active", mode === "rotate");
    }
  };

  dragModeBtn.addEventListener("click", () => {
    if (bridge.getConfig().view_mode === "2d") {
      bridge.updateConfigPartial({ view_mode: "3d" });
      callbacks.onDragModeChange("rotate");
    } else {
      callbacks.onDragModeChange(
        callbacks.getDragMode() === "pan" ? "rotate" : "pan"
      );
    }
    syncDragModeBtn();
  });

  // Bind all Studio inputs to WallpaperEngineBridge
  drawer.querySelectorAll<HTMLSelectElement>("select[data-str]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const key = sel.dataset.str as keyof WallpaperConfig;
      const val = sel.value;
      if (key === "preset") {
        bridge.updateConfigPartial({ preset: val as PresetId });
      } else if (key === "view_mode") {
        bridge.updateConfigPartial({ view_mode: val as ViewMode });
      } else if (key === "background_style") {
        bridge.updateConfigPartial({
          background_style: val as BackgroundStyle,
        });
      } else if (key === "label_mode") {
        bridge.updateConfigPartial({ label_mode: val as LabelMode });
      } else if (key === "mouse_force_mode") {
        bridge.updateConfigPartial({ mouse_force_mode: val as MouseForceMode });
      } else if (key === "hud_position") {
        bridge.updateConfigPartial({ hud_position: val as HudPosition });
      }
    });
  });

  drawer.querySelectorAll<HTMLInputElement>("input[data-num]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const key = inp.dataset.num as keyof WallpaperConfig;
      bridge.updateConfigPartial({
        [key]: Number(inp.value),
      } as Partial<WallpaperConfig>);
    });
  });

  drawer.querySelectorAll<HTMLInputElement>("input[data-bool]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const key = inp.dataset.bool as keyof WallpaperConfig;
      bridge.updateConfigPartial({
        [key]: inp.checked,
      } as Partial<WallpaperConfig>);
    });
  });

  drawer
    .querySelectorAll<HTMLInputElement>("input[data-color]")
    .forEach((inp) => {
      inp.addEventListener("input", () => {
        const key = inp.dataset.color as keyof WallpaperConfig;
        bridge.updateConfigPartial({
          preset: "custom",
          [key]: inp.value,
        } as Partial<WallpaperConfig>);
      });
    });

  drawer
    .querySelector("#sd-reheat-btn")
    ?.addEventListener("click", callbacks.onReheatPhysics);
  drawer
    .querySelector("#sd-shockwave-btn")
    ?.addEventListener("click", callbacks.onTriggerDemoShockwave);
  drawer.querySelector("#sd-reset-defaults")?.addEventListener("click", () => {
    bridge.resetToDefaults();
    callbacks.onResetView();
    syncZoomReadout();
  });

  // Sync UI state whenever config changes (from either UI or Wallpaper Engine sidebar!)
  const syncAllUi = (cfg: WallpaperConfig) => {
    toolbar.classList.toggle("hidden", !cfg.show_onscreen_controls);
    if (!cfg.show_onscreen_controls) {
      drawer.classList.add("hidden");
    }

    // Move toolbar out of the way if HUD is placed at bottom-left
    const placeTopLeft = cfg.hud_position === "bottom-left";
    toolbar.classList.toggle("pos-top-left", placeTopLeft);
    drawer.classList.toggle("pos-top-left", placeTopLeft);

    toolbar.querySelectorAll<HTMLButtonElement>(".dtb-mode").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === cfg.view_mode);
    });
    syncDragModeBtn();
    syncZoomReadout();

    drawer
      .querySelectorAll<HTMLSelectElement>("select[data-str]")
      .forEach((sel) => {
        const key = sel.dataset.str as keyof WallpaperConfig;
        sel.value = String(cfg[key]);
      });

    drawer
      .querySelectorAll<HTMLInputElement>("input[data-num]")
      .forEach((inp) => {
        const key = inp.dataset.num as keyof WallpaperConfig;
        const val = Number(cfg[key]);
        inp.value = String(val);
        const badge = drawer.querySelector<HTMLElement>(
          `[data-val='${key as string}']`
        );
        if (badge) {
          badge.textContent = Number.isInteger(val)
            ? String(val)
            : val.toFixed(2);
        }
      });

    drawer
      .querySelectorAll<HTMLInputElement>("input[data-bool]")
      .forEach((inp) => {
        const key = inp.dataset.bool as keyof WallpaperConfig;
        inp.checked = Boolean(cfg[key]);
      });

    drawer
      .querySelectorAll<HTMLInputElement>("input[data-color]")
      .forEach((inp) => {
        const key = inp.dataset.color as keyof WallpaperConfig;
        const val = String(cfg[key]);
        if (/^#[0-9a-fA-F]{6}$/.test(val)) {
          inp.value = val;
        }
      });
  };

  bridge.subscribeUi(syncAllUi);
  syncAllUi(bridge.getConfig());

  return {
    syncZoomReadout,
    syncVisibility: syncAllUi,
  };
}
