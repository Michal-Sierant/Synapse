import { DEFAULT_CONFIG, parseWeColor } from "./presets";
import type { AudioMetrics, WallpaperConfig } from "./types";

const CONFIG_STORAGE_KEY = "synapse_wallpaper_user_config_v2";

interface EarlyWeQueue {
  userProps: Array<Record<string, { value?: unknown }>>;
  generalProps: Array<{ fps?: number }>;
}

declare global {
  interface Window {
    __synapseWeQueue?: EarlyWeQueue;
    wallpaperPropertyListener?: {
      applyUserProperties?: (
        properties: Record<string, { value?: unknown }>
      ) => void;
      applyGeneralProperties?: (properties: { fps?: number }) => void;
    };
    wallpaperRegisterAudioListener?: (cb: (audioArray: number[]) => void) => void;
  }
}

export function isRunningInsideWallpaperEngine(): boolean {
  return typeof window.wallpaperRegisterAudioListener === "function";
}

function loadSavedConfig(): Partial<WallpaperConfig> {
  try {
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as Partial<WallpaperConfig>;
    }
  } catch {
    // Ignore storage read issues
  }
  return {};
}

function saveConfigToStorage(cfg: WallpaperConfig): void {
  try {
    window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota issues
  }
}

export type ConfigChangeSource = "we" | "ui" | "disk";

export class WallpaperEngineBridge {
  private config: WallpaperConfig;
  private hasUserSavedConfig: boolean;
  private weInitialDumpReceived = false;
  private lastWeValues: Partial<Record<keyof WallpaperConfig, unknown>> = {};
  private targetFps = 60;
  private readonly audio: AudioMetrics = {
    bass: 0,
    mid: 0,
    high: 0,
    overall: 0,
    active: false,
  };
  private lastAudioTimestamp = 0;

  private readonly onConfigChange: (
    next: WallpaperConfig,
    changedKeys: string[],
    source: ConfigChangeSource
  ) => void;
  private readonly onFpsChange: (fps: number) => void;
  private readonly uiListeners = new Set<(cfg: WallpaperConfig) => void>();

  constructor(
    onConfigChange: (
      next: WallpaperConfig,
      changedKeys: string[],
      source: ConfigChangeSource
    ) => void,
    onFpsChange: (fps: number) => void
  ) {
    const saved = loadSavedConfig();
    this.hasUserSavedConfig = Object.keys(saved).length > 0;
    this.config = { ...DEFAULT_CONFIG, ...saved };
    this.onConfigChange = onConfigChange;
    this.onFpsChange = onFpsChange;
    this.installListeners();
  }

  hasLocalUserConfig(): boolean {
    return this.hasUserSavedConfig;
  }

  getConfig(): WallpaperConfig {
    return this.config;
  }

  getTargetFps(): number {
    return this.targetFps;
  }

  subscribeUi(cb: (cfg: WallpaperConfig) => void): () => void {
    this.uiListeners.add(cb);
    return () => this.uiListeners.delete(cb);
  }

  resetToDefaults(): void {
    this.config = { ...DEFAULT_CONFIG };
    this.hasUserSavedConfig = true;
    saveConfigToStorage(this.config);
    const allKeys = Object.keys(DEFAULT_CONFIG);
    this.onConfigChange(this.config, allKeys, "ui");
    for (const cb of this.uiListeners) {
      cb(this.config);
    }
  }

  applyPersistedConfig(persisted: Partial<WallpaperConfig>): void {
    this.config = { ...DEFAULT_CONFIG, ...persisted };
    this.hasUserSavedConfig = true;
    saveConfigToStorage(this.config);
    const allKeys = Object.keys(DEFAULT_CONFIG);
    this.onConfigChange(this.config, allKeys, "disk");
    for (const cb of this.uiListeners) {
      cb(this.config);
    }
  }

  getAudio(): AudioMetrics {
    if (!this.config.audio_enabled) {
      return { bass: 0, mid: 0, high: 0, overall: 0, active: false };
    }
    const stale = performance.now() - this.lastAudioTimestamp > 2000;
    if (stale) {
      this.audio.bass *= 0.9;
      this.audio.mid *= 0.9;
      this.audio.high *= 0.9;
      this.audio.overall *= 0.9;
      this.audio.active = false;
    }
    return this.audio;
  }

  updateConfigPartial(
    partial: Partial<WallpaperConfig>,
    source: ConfigChangeSource = "ui"
  ): void {
    const changedKeys = Object.keys(partial);
    if (changedKeys.length === 0) return;
    if (source === "ui" || source === "we") {
      this.hasUserSavedConfig = true;
    }
    this.config = { ...this.config, ...partial };
    saveConfigToStorage(this.config);
    this.onConfigChange(this.config, changedKeys, source);
    for (const cb of this.uiListeners) {
      cb(this.config);
    }
  }

  private applyWePropertiesObject(
    properties: Record<string, { value?: unknown }>,
    isInitialBatch = false
  ): boolean {
    if (!properties || typeof properties !== "object") return false;
    const next: Partial<WallpaperConfig> = {};

    const readBool = (k: keyof WallpaperConfig) => {
      const prop = properties[k as string];
      if (!prop || prop.value === undefined) return;
      if (typeof prop.value === "boolean") {
        (next as Record<string, unknown>)[k] = prop.value;
      } else if (prop.value === 1 || prop.value === "true") {
        (next as Record<string, unknown>)[k] = true;
      } else if (prop.value === 0 || prop.value === "false") {
        (next as Record<string, unknown>)[k] = false;
      }
    };

    const readNum = (k: keyof WallpaperConfig, min: number, max: number) => {
      const prop = properties[k as string];
      if (!prop || prop.value === undefined) return;
      const numVal =
        typeof prop.value === "number" ? prop.value : Number(prop.value);
      if (Number.isFinite(numVal)) {
        (next as Record<string, unknown>)[k] = Math.max(
          min,
          Math.min(max, numVal)
        );
      }
    };

    const readStr = (k: keyof WallpaperConfig) => {
      const prop = properties[k as string];
      if (prop && prop.value !== undefined && prop.value !== null) {
        (next as Record<string, unknown>)[k] = String(prop.value).trim();
      }
    };

    const readColor = (k: keyof WallpaperConfig) => {
      const prop = properties[k as string];
      if (prop && prop.value !== undefined) {
        (next as Record<string, unknown>)[k] = parseWeColor(
          prop.value,
          String(this.config[k])
        );
      }
    };

    readStr("preset");
    readStr("background_style");
    readColor("bg_color");
    readColor("accent_color");
    readNum("bg_vignette", 0, 1);

    readStr("view_mode");
    readNum("camera_zoom", 0.2, 4.5);
    readNum("camera_fov", 420, 1800);
    readNum("camera_tilt_x", -65, 65);
    readNum("camera_auto_rotate", -2.5, 2.5);
    readNum("offset_x", -45, 45);
    readNum("offset_y", -45, 45);

    readNum("repel_force", 40, 900);
    readNum("link_distance", 30, 240);
    readNum("cluster_force", 0, 1);
    readNum("orbit_global_speed", -2.5, 2.5);
    readNum("orbit_local_speed", -3.5, 3.5);
    readNum("breathing_amplitude", 0, 30);
    readNum("breathing_speed", 0, 3.5);
    readBool("show_orbit_rings");

    readNum("glow_intensity", 0, 3);
    readNum("glow_radius", 1, 5);
    readBool("pulse_enabled");
    readNum("pulse_density", 0, 140);
    readNum("pulse_speed", 0.1, 4);
    readBool("live_shockwave");
    readBool("show_cluster_halos");
    readBool("show_ai_indicators");

    readNum("node_size", 0.4, 2.5);
    readNum("edge_opacity", 0.02, 1);
    readNum("edge_thickness", 0.3, 3.5);
    readBool("edge_curved");
    readStr("label_mode");
    readNum("label_size", 8, 22);

    readColor("color_core");
    readColor("color_project");
    readColor("color_skill");
    readColor("color_instruction");
    readColor("color_conversation");
    readColor("color_wiki");

    readBool("sync_synapse_filters");
    readBool("show_orphans");
    readBool("show_tags");
    readBool("show_unresolved");
    readNum("graph_spread", 0.4, 2.4);

    readNum("mouse_parallax", 0, 2.5);
    readStr("mouse_force_mode");
    readBool("mouse_hover_focus");
    readBool("mouse_drag_enabled");
    readBool("show_onscreen_controls");

    readBool("audio_enabled");
    readNum("audio_sensitivity", 0.2, 3.5);
    readNum("audio_bass_pulse", 0, 2.5);

    readStr("hud_position");
    readBool("hud_show_clock");
    readBool("hud_show_stats");
    readNum("hud_opacity", 0.1, 1);
    readStr("bridge_url");
    readStr("fallback_url");

    const parsedKeys = Object.keys(next) as Array<keyof WallpaperConfig>;

    if (isInitialBatch || !this.weInitialDumpReceived) {
      for (const k of parsedKeys) {
        this.lastWeValues[k] = next[k];
      }
      if (parsedKeys.length > 0) {
        if (!this.hasUserSavedConfig) {
          this.config = { ...this.config, ...next };
          saveConfigToStorage(this.config);
          this.onConfigChange(this.config, parsedKeys as string[], "disk");
          for (const cb of this.uiListeners) {
            cb(this.config);
          }
        }
        if (!isInitialBatch) {
          this.weInitialDumpReceived = true;
        }
      }
      return parsedKeys.length > 0;
    }

    const delta: Partial<WallpaperConfig> = {};
    for (const k of parsedKeys) {
      const val = next[k];
      if (k in this.lastWeValues) {
        if (val !== this.lastWeValues[k]) {
          (delta as Record<string, unknown>)[k] = val;
        }
      } else if (!this.hasUserSavedConfig || val !== DEFAULT_CONFIG[k]) {
        (delta as Record<string, unknown>)[k] = val;
      }
      this.lastWeValues[k] = val;
    }

    if (Object.keys(delta).length > 0) {
      this.updateConfigPartial(delta, "we");
    }
    return parsedKeys.length > 0;
  }

  private applyWeGeneralObject(props: { fps?: number }): void {
    if (props && typeof props.fps === "number" && props.fps > 0) {
      this.targetFps = Math.max(10, Math.min(240, props.fps));
      this.onFpsChange(this.targetFps);
    }
  }

  private installListeners(): void {
    // Drain any early calls captured by the synchronous <head> bootstrap in index.html
    const early = window.__synapseWeQueue;
    if (early) {
      for (const gp of early.generalProps) {
        this.applyWeGeneralObject(gp);
      }
      let parsedAnyEarlyConfig = false;
      for (const up of early.userProps) {
        if (this.applyWePropertiesObject(up, true)) {
          parsedAnyEarlyConfig = true;
        }
      }
      if (parsedAnyEarlyConfig) {
        this.weInitialDumpReceived = true;
      }
      early.generalProps.length = 0;
      early.userProps.length = 0;
    }

    window.wallpaperPropertyListener = {
      applyGeneralProperties: (props) => {
        this.applyWeGeneralObject(props);
      },
      applyUserProperties: (properties) => {
        this.applyWePropertiesObject(properties);
      },
    };

    if (typeof window.wallpaperRegisterAudioListener === "function") {
      window.wallpaperRegisterAudioListener((audioArray: number[]) => {
        if (
          !this.config.audio_enabled ||
          !Array.isArray(audioArray) ||
          audioArray.length === 0
        ) {
          return;
        }
        const half = Math.floor(audioArray.length / 2);
        const len = Math.max(1, half);
        let bassSum = 0;
        let bassCount = 0;
        let midSum = 0;
        let midCount = 0;
        let highSum = 0;
        let highCount = 0;

        for (let i = 0; i < len; i++) {
          const left = Math.min(1.5, Math.max(0, Number(audioArray[i]) || 0));
          const right = Math.min(
            1.5,
            Math.max(0, Number(audioArray[i + half] ?? left) || 0)
          );
          const v = (left + right) * 0.5;
          if (i < 10) {
            bassSum += v;
            bassCount++;
          } else if (i < 35) {
            midSum += v;
            midCount++;
          } else {
            highSum += v;
            highCount++;
          }
        }

        const sens = this.config.audio_sensitivity;
        const targetBass = Math.min(
          1.4,
          (bassSum / Math.max(1, bassCount)) * sens * 1.45
        );
        const targetMid = Math.min(
          1.4,
          (midSum / Math.max(1, midCount)) * sens * 1.6
        );
        const targetHigh = Math.min(
          1.4,
          (highSum / Math.max(1, highCount)) * sens * 1.8
        );

        const smooth = (curr: number, target: number) =>
          target > curr
            ? curr + (target - curr) * 0.45
            : curr + (target - curr) * 0.16;

        this.audio.bass = smooth(this.audio.bass, targetBass);
        this.audio.mid = smooth(this.audio.mid, targetMid);
        this.audio.high = smooth(this.audio.high, targetHigh);
        this.audio.overall =
          this.audio.bass * 0.5 +
          this.audio.mid * 0.32 +
          this.audio.high * 0.18;
        this.audio.active = true;
        this.lastAudioTimestamp = performance.now();
      });
    }
  }
}
