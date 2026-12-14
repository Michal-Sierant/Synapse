import type { NodeType } from "../src/types/synapse";
import type {
  NodeColorPalette,
  PresetId,
  WallpaperConfig,
  WallpaperGraphSnapshot,
} from "./types";

export const DEFAULT_CONFIG: WallpaperConfig = {
  preset: "synapse_sync",
  background_style: "nebula_stars",
  bg_color: "#060913",
  accent_color: "#38bdf8",
  bg_vignette: 0.42,

  view_mode: "2.5d",
  camera_zoom: 1.0,
  camera_fov: 980,
  camera_tilt_x: 14,
  camera_auto_rotate: 0.14,
  offset_x: 0,
  offset_y: 0,

  repel_force: 290,
  link_distance: 96,
  cluster_force: 0.42,
  orbit_global_speed: 0.14,
  orbit_local_speed: 0.2,
  breathing_amplitude: 2.5,
  breathing_speed: 0.75,
  show_orbit_rings: true,

  glow_intensity: 1.15,
  glow_radius: 2.4,
  pulse_enabled: true,
  pulse_density: 28,
  pulse_speed: 0.85,
  live_shockwave: true,
  show_cluster_halos: true,
  show_ai_indicators: true,

  node_size: 1.05,
  edge_opacity: 0.38,
  edge_thickness: 1.1,
  edge_curved: false,
  label_mode: "important",
  label_size: 11,

  color_core: "#f59e0b",
  color_project: "#3b82f6",
  color_skill: "#10b981",
  color_instruction: "#06b6d4",
  color_conversation: "#8b5cf6",
  color_wiki: "#94a3b8",

  sync_synapse_filters: true,
  show_orphans: true,
  show_tags: false,
  show_unresolved: true,
  graph_spread: 1.0,

  mouse_parallax: 0.45,
  mouse_force_mode: "off",
  mouse_hover_focus: true,
  mouse_drag_enabled: true,
  show_onscreen_controls: true,

  audio_enabled: false,
  audio_sensitivity: 1.2,
  audio_bass_pulse: 0.85,

  hud_position: "bottom-right",
  hud_show_clock: true,
  hud_show_stats: true,
  hud_opacity: 0.82,
  bridge_url: "http://127.0.0.1:3846",
  fallback_url: "http://127.0.0.1:3845",
};

export interface PresetStyleOverride {
  bg_color: string;
  accent_color: string;
  background_style?: WallpaperConfig["background_style"];
  nodeColors: NodeColorPalette;
  edgeOpacityMul?: number;
  glowMul?: number;
}

export const PRESET_PALETTES: Record<Exclude<PresetId, "synapse_sync" | "custom">, PresetStyleOverride> = {
  deep_space: {
    bg_color: "#040711",
    accent_color: "#38bdf8",
    background_style: "nebula_stars",
    nodeColors: {
      core: "#fbbf24",
      project: "#38bdf8",
      skill: "#34d399",
      instruction: "#22d3ee",
      conversation: "#a78bfa",
      wiki: "#94a3b8",
    },
  },
  cyber_neon: {
    bg_color: "#05030d",
    accent_color: "#00f5d4",
    background_style: "cybergrid",
    nodeColors: {
      core: "#ff2a85",
      project: "#00f5d4",
      skill: "#39ff14",
      instruction: "#00bbf9",
      conversation: "#9b5de5",
      wiki: "#f15bb5",
    },
    glowMul: 1.25,
  },
  oled_minimal: {
    bg_color: "#000000",
    accent_color: "#f59e0b",
    background_style: "oled",
    nodeColors: {
      core: "#f59e0b",
      project: "#60a5fa",
      skill: "#10b981",
      instruction: "#22d3ee",
      conversation: "#a78bfa",
      wiki: "#64748b",
    },
    edgeOpacityMul: 0.8,
  },
  solar_core: {
    bg_color: "#0f0805",
    accent_color: "#fb923c",
    background_style: "nebula_stars",
    nodeColors: {
      core: "#fef08a",
      project: "#f97316",
      skill: "#f59e0b",
      instruction: "#fb7185",
      conversation: "#c084fc",
      wiki: "#cbd5e1",
    },
  },
  aurora_frost: {
    bg_color: "#0a111a",
    accent_color: "#5eead4",
    background_style: "starfield",
    nodeColors: {
      core: "#fde68a",
      project: "#38bdf8",
      skill: "#2dd4bf",
      instruction: "#818cf8",
      conversation: "#c084fc",
      wiki: "#cbd5e1",
    },
  },
  dracula_violet: {
    bg_color: "#11101b",
    accent_color: "#bd93f9",
    background_style: "nebula_stars",
    nodeColors: {
      core: "#ffb86c",
      project: "#8be9fd",
      skill: "#50fa7b",
      instruction: "#bd93f9",
      conversation: "#ff79c6",
      wiki: "#9ca3c9",
    },
  },
};

export const SYNAPSE_THEME_BACKGROUNDS: Record<string, { bg: string; accent: string }> = {
  "obsidian-dark": { bg: "#080b12", accent: "#f59e0b" },
  midnight: { bg: "#050914", accent: "#38bdf8" },
  nord: { bg: "#171c24", accent: "#88c0d0" },
  dracula: { bg: "#12121b", accent: "#bd93f9" },
  light: { bg: "#0b1120", accent: "#38bdf8" },
};

export function parseWeColor(raw: unknown, fallback = "#38bdf8"): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed) || /^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return trimmed;
  }
  const parts = trimmed.split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
    const r = Math.max(0, Math.min(255, Math.round(parts[0] * 255)));
    const g = Math.max(0, Math.min(255, Math.round(parts[1] * 255)));
    const b = Math.max(0, Math.min(255, Math.round(parts[2] * 255)));
    return (
      "#" +
      [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")
    );
  }
  return fallback;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    return {
      r: parseInt(clean[0] + clean[0], 16) || 0,
      g: parseInt(clean[1] + clean[1], 16) || 0,
      b: parseInt(clean[2] + clean[2], 16) || 0,
    };
  }
  if (clean.length >= 6) {
    return {
      r: parseInt(clean.slice(0, 2), 16) || 0,
      g: parseInt(clean.slice(2, 4), 16) || 0,
      b: parseInt(clean.slice(4, 6), 16) || 0,
    };
  }
  return { r: 56, g: 189, b: 248 };
}

export function hexToRgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

export function resolvePalette(
  config: WallpaperConfig,
  snapshot: WallpaperGraphSnapshot | null
): {
  bgColor: string;
  accentColor: string;
  nodeColors: NodeColorPalette;
} {
  if (config.preset === "custom") {
    return {
      bgColor: config.bg_color,
      accentColor: config.accent_color,
      nodeColors: {
        core: config.color_core,
        project: config.color_project,
        skill: config.color_skill,
        instruction: config.color_instruction,
        conversation: config.color_conversation,
        wiki: config.color_wiki,
      },
    };
  }

  if (config.preset === "synapse_sync") {
    const app = snapshot?.appearance;
    const themeDef =
      SYNAPSE_THEME_BACKGROUNDS[app?.theme_preset ?? "obsidian-dark"] ??
      SYNAPSE_THEME_BACKGROUNDS["obsidian-dark"];
    const custom = app?.graph_node_colors ?? {};
    return {
      bgColor: themeDef.bg,
      accentColor: app?.accent_color || themeDef.accent,
      nodeColors: {
        core: custom.core ?? "#f59e0b",
        project: custom.project ?? "#3b82f6",
        skill: custom.skill ?? "#10b981",
        instruction: custom.instruction ?? "#06b6d4",
        conversation: custom.conversation ?? "#8b5cf6",
        wiki: custom.wiki ?? "#94a3b8",
      },
    };
  }

  const preset = PRESET_PALETTES[config.preset];
  return {
    bgColor: preset.bg_color,
    accentColor: preset.accent_color,
    nodeColors: { ...preset.nodeColors },
  };
}

export function getNodeColorFromPalette(
  nodeType: NodeType,
  isTag: boolean,
  isUnresolved: boolean,
  palette: NodeColorPalette
): string {
  if (isTag) return "#64748b";
  if (isUnresolved) return "#f87171";
  return palette[nodeType] ?? "#94a3b8";
}

export const DEMO_GRAPH_SNAPSHOT: WallpaperGraphSnapshot = {
  vault_name: "Synapse Vault",
  vault_path: "d:\\synapse\\vault",
  generated_at: new Date().toISOString(),
  source: "demo",
  reason: "offline_demo",
  changed_node_ids: [],
  pending_inbox_count: 0,
  appearance: {
    theme_preset: "obsidian-dark",
    accent_color: "#f59e0b",
    editor_font_size: 14,
    ui_density: "comfortable",
    graph_node_colors: {
      core: "#f59e0b",
      project: "#3b82f6",
      skill: "#10b981",
      instruction: "#06b6d4",
      conversation: "#8b5cf6",
      wiki: "#94a3b8",
    },
  },
  graph_settings: {
    show_orphans: true,
    show_unresolved: true,
    show_tags: false,
    visible_types: {
      core: true,
      project: true,
      skill: true,
      instruction: true,
      conversation: true,
      wiki: true,
    },
    show_arrows: false,
    show_cluster_halos: true,
    text_fade_threshold: 0.75,
    node_size: 1.0,
    link_thickness: 1.0,
    center_force: 0.08,
    repel_force: 280,
    link_force: 0.55,
    link_distance: 95,
    cluster_force: 0.38,
    local_depth: 2,
  },
  graph: {
    nodes: [
      {
        id: "brain",
        label: "Brain — Core Knowledge Map",
        node_type: "core",
        relative_path: "brain.md",
        tags: ["core", "boot"],
        status: "active",
        priority: "high",
        agent_writable: true,
        in_degree: 6,
        out_degree: 6,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: true,
      },
      {
        id: "philosophy",
        label: "Philosophy — Agent Constitution",
        node_type: "core",
        relative_path: "philosophy.md",
        tags: ["core"],
        status: "active",
        priority: "high",
        agent_writable: false,
        in_degree: 3,
        out_degree: 2,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
      {
        id: "synapse-knowledge-engine",
        label: "Synapse Knowledge Engine",
        node_type: "project",
        relative_path: "projects/synapse-knowledge-engine.md",
        tags: ["rust", "tauri"],
        status: "active",
        priority: "high",
        agent_writable: true,
        in_degree: 3,
        out_degree: 3,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: true,
      },
      {
        id: "pokeblox",
        label: "Pokeblox",
        node_type: "project",
        relative_path: "projects/pokeblox.md",
        tags: ["roblox"],
        status: "active",
        priority: "high",
        agent_writable: true,
        in_degree: 2,
        out_degree: 2,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
      {
        id: "huawei-techarena-2026",
        label: "Huawei TechArena 2026",
        node_type: "project",
        relative_path: "projects/huawei-techarena-2026.md",
        tags: ["ml", "vision"],
        status: "active",
        priority: "high",
        agent_writable: true,
        in_degree: 2,
        out_degree: 2,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
      {
        id: "vault-operating-manual",
        label: "Vault Operating Manual",
        node_type: "skill",
        relative_path: "skills/vault-operating-manual.md",
        tags: ["skill"],
        status: "active",
        priority: "medium",
        agent_writable: true,
        in_degree: 2,
        out_degree: 1,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
      {
        id: "coding-standards",
        label: "Engineering & Coding Standards",
        node_type: "instruction",
        relative_path: "instructions/coding-standards.md",
        tags: ["standards"],
        status: "active",
        priority: "high",
        agent_writable: true,
        in_degree: 2,
        out_degree: 1,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
      {
        id: "model-context-protocol",
        label: "Model Context Protocol (MCP)",
        node_type: "wiki",
        relative_path: "wiki/model-context-protocol.md",
        tags: ["mcp"],
        status: "active",
        priority: "medium",
        agent_writable: true,
        in_degree: 2,
        out_degree: 1,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
      {
        id: "conv-synapse-wallpaper",
        label: "Live Graph Wallpaper Design",
        node_type: "conversation",
        relative_path: "conversations/live-graph.md",
        tags: ["chat"],
        status: "active",
        priority: "medium",
        agent_writable: true,
        in_degree: 1,
        out_degree: 1,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: true,
      },
      {
        id: "conv-pokeblox-combat",
        label: "Pokeblox Combat Loop",
        node_type: "conversation",
        relative_path: "conversations/pokeblox-combat.md",
        tags: ["chat"],
        status: "active",
        priority: "medium",
        agent_writable: true,
        in_degree: 1,
        out_degree: 1,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
      {
        id: "conv-huawei-v4",
        label: "TechArena v4 Pipeline",
        node_type: "conversation",
        relative_path: "conversations/huawei-v4.md",
        tags: ["chat"],
        status: "active",
        priority: "medium",
        agent_writable: true,
        in_degree: 1,
        out_degree: 1,
        is_orphan: false,
        is_unresolved: false,
        is_tag_node: false,
        has_pending_inbox: false,
        modified_recently_by_agent: false,
      },
    ],
    edges: [
      { source: "brain", target: "philosophy", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "brain", target: "synapse-knowledge-engine", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "brain", target: "pokeblox", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "brain", target: "huawei-techarena-2026", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "brain", target: "vault-operating-manual", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "brain", target: "coding-standards", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "synapse-knowledge-engine", target: "model-context-protocol", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "synapse-knowledge-engine", target: "coding-standards", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "conv-synapse-wallpaper", target: "synapse-knowledge-engine", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "conv-pokeblox-combat", target: "pokeblox", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "conv-huawei-v4", target: "huawei-techarena-2026", alias: null, is_resolved: true, is_tag_edge: false },
      { source: "philosophy", target: "vault-operating-manual", alias: null, is_resolved: true, is_tag_edge: false },
    ],
  },
};
