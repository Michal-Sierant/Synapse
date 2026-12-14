import type {
  AppearanceSettings,
  GraphSettings,
  NodeType,
  NotificationSettings,
  ThemePresetId,
} from "../types/synapse";

export interface ThemePalette {
  id: ThemePresetId;
  name: string;
  description: string;
  isLight: boolean;
  bgPrimary: string;
  bgSurface: string;
  bgElevated: string;
  bgHeader: string;
  bgSunken: string;
  bgHover: string;
  bgBackdrop: string;
  borderSubtle: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  linkColor: string;
  canvasBg: string;
  canvasEdge: string;
  canvasLabel: string;
  canvasHoverRim: string;
  canvasUnresolvedFill: string;
  canvasTagFill: string;
  canvasUnresolvedText: string;
  defaultAccent: string;
}

export const THEME_PRESETS: ThemePalette[] = [
  {
    id: "obsidian-dark",
    name: "Obsidian Dark",
    description: "Deep charcoal workspace with warm amber highlights.",
    isLight: false,
    bgPrimary: "#0f1117",
    bgSurface: "#161922",
    bgElevated: "#1e222d",
    bgHeader: "#141720",
    bgSunken: "#0b0d13",
    bgHover: "#252a38",
    bgBackdrop: "rgba(0, 0, 0, 0.70)",
    borderSubtle: "#2a2f3d",
    textPrimary: "#e2e8f0",
    textSecondary: "#cbd5e1",
    textMuted: "#94a3b8",
    linkColor: "#38bdf8",
    canvasBg: "#0b0d13",
    canvasEdge: "rgba(148, 163, 184, 0.24)",
    canvasLabel: "#cbd5e1",
    canvasHoverRim: "#f8fafc",
    canvasUnresolvedFill: "rgba(30, 34, 45, 0.88)",
    canvasTagFill: "#1e222d",
    canvasUnresolvedText: "#fca5a5",
    defaultAccent: "#f59e0b",
  },
  {
    id: "midnight",
    name: "Midnight Blue",
    description: "Cool slate-indigo tones tuned for long night sessions.",
    isLight: false,
    bgPrimary: "#090e1a",
    bgSurface: "#0f172a",
    bgElevated: "#182338",
    bgHeader: "#0c1324",
    bgSunken: "#070b14",
    bgHover: "#1f2d47",
    bgBackdrop: "rgba(0, 0, 0, 0.72)",
    borderSubtle: "#26354f",
    textPrimary: "#e2e8f0",
    textSecondary: "#cbd5e1",
    textMuted: "#8ea4c4",
    linkColor: "#38bdf8",
    canvasBg: "#070b14",
    canvasEdge: "rgba(142, 164, 196, 0.25)",
    canvasLabel: "#dbeafe",
    canvasHoverRim: "#f8fafc",
    canvasUnresolvedFill: "rgba(24, 35, 56, 0.90)",
    canvasTagFill: "#182338",
    canvasUnresolvedText: "#fca5a5",
    defaultAccent: "#38bdf8",
  },
  {
    id: "nord",
    name: "Nordic Frost",
    description: "Arctic slate palette inspired by Nord with crisp contrast.",
    isLight: false,
    bgPrimary: "#242933",
    bgSurface: "#2e3440",
    bgElevated: "#3b4252",
    bgHeader: "#292f3a",
    bgSunken: "#1f242d",
    bgHover: "#434c5e",
    bgBackdrop: "rgba(15, 19, 25, 0.70)",
    borderSubtle: "#434c5e",
    textPrimary: "#eceff4",
    textSecondary: "#d8dee9",
    textMuted: "#a3b1c6",
    linkColor: "#88c0d0",
    canvasBg: "#1f242d",
    canvasEdge: "rgba(216, 222, 233, 0.24)",
    canvasLabel: "#eceff4",
    canvasHoverRim: "#eceff4",
    canvasUnresolvedFill: "rgba(59, 66, 82, 0.90)",
    canvasTagFill: "#3b4252",
    canvasUnresolvedText: "#fca5a5",
    defaultAccent: "#88c0d0",
  },
  {
    id: "dracula",
    name: "Dracula Violet",
    description: "Rich dark plum surfaces with vibrant neon accents.",
    isLight: false,
    bgPrimary: "#191a24",
    bgSurface: "#21222c",
    bgElevated: "#2b2d3c",
    bgHeader: "#1c1d27",
    bgSunken: "#14151e",
    bgHover: "#34374a",
    bgBackdrop: "rgba(10, 11, 16, 0.72)",
    borderSubtle: "#3b3f54",
    textPrimary: "#f8f8f2",
    textSecondary: "#d7d9e6",
    textMuted: "#9ca3c9",
    linkColor: "#8be9fd",
    canvasBg: "#14151e",
    canvasEdge: "rgba(189, 147, 249, 0.24)",
    canvasLabel: "#f8f8f2",
    canvasHoverRim: "#f8f8f2",
    canvasUnresolvedFill: "rgba(43, 45, 60, 0.90)",
    canvasTagFill: "#2b2d3c",
    canvasUnresolvedText: "#ff79c6",
    defaultAccent: "#bd93f9",
  },
  {
    id: "light",
    name: "Daylight Light",
    description: "Clean high-contrast paper canvas for bright environments.",
    isLight: true,
    bgPrimary: "#f8fafc",
    bgSurface: "#ffffff",
    bgElevated: "#f1f5f9",
    bgHeader: "#f1f5f9",
    bgSunken: "#e9eef5",
    bgHover: "#e2e8f0",
    bgBackdrop: "rgba(15, 23, 42, 0.45)",
    borderSubtle: "#dbe3ee",
    textPrimary: "#0f172a",
    textSecondary: "#334155",
    textMuted: "#64748b",
    linkColor: "#0369a1",
    canvasBg: "#f1f5f9",
    canvasEdge: "rgba(71, 85, 105, 0.28)",
    canvasLabel: "#1e293b",
    canvasHoverRim: "#0f172a",
    canvasUnresolvedFill: "rgba(255, 255, 255, 0.94)",
    canvasTagFill: "#e2e8f0",
    canvasUnresolvedText: "#b91c1c",
    defaultAccent: "#d97706",
  },
];

export const ACCENT_PRESETS: Array<{ label: string; hex: string }> = [
  { label: "Amber", hex: "#f59e0b" },
  { label: "Sky", hex: "#38bdf8" },
  { label: "Emerald", hex: "#10b981" },
  { label: "Violet", hex: "#8b5cf6" },
  { label: "Rose", hex: "#f43f5e" },
  { label: "Orange", hex: "#f97316" },
];

export const DEFAULT_NODE_TYPE_COLORS: Record<NodeType, string> = {
  core: "#f59e0b",
  project: "#3b82f6",
  skill: "#10b981",
  instruction: "#06b6d4",
  conversation: "#8b5cf6",
  wiki: "#94a3b8",
};

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme_preset: "obsidian-dark",
  accent_color: "#f59e0b",
  editor_font_size: 14,
  ui_density: "comfortable",
  graph_node_colors: { ...DEFAULT_NODE_TYPE_COLORS },
};

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  show_ai_modified_indicators: true,
  show_mcp_sync_badge: true,
  show_inbox_pulse_ring: true,
};

export const DEFAULT_GRAPH_SETTINGS: GraphSettings = {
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
};

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, "");
  let r = 245;
  let g = 158;
  let b = 11;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16) || 0;
    g = parseInt(clean[1] + clean[1], 16) || 0;
    b = parseInt(clean[2] + clean[2], 16) || 0;
  } else if (clean.length === 6) {
    r = parseInt(clean.slice(0, 2), 16) || 0;
    g = parseInt(clean.slice(2, 4), 16) || 0;
    b = parseInt(clean.slice(4, 6), 16) || 0;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function getThemePalette(presetId?: string): ThemePalette {
  return (
    THEME_PRESETS.find((t) => t.id === presetId) ?? THEME_PRESETS[0]
  );
}

export function applyAppearanceSettings(appearance?: Partial<AppearanceSettings>) {
  const merged: AppearanceSettings = {
    ...DEFAULT_APPEARANCE,
    ...(appearance ?? {}),
    graph_node_colors: {
      ...DEFAULT_NODE_TYPE_COLORS,
      ...(appearance?.graph_node_colors ?? {}),
    },
  };

  const palette = getThemePalette(merged.theme_preset);
  const accent = /^#[0-9a-fA-F]{3,6}$/.test(merged.accent_color)
    ? merged.accent_color
    : palette.defaultAccent;
  const fontSize = Math.min(20, Math.max(12, Number(merged.editor_font_size) || 14));
  const density = merged.ui_density === "compact" ? "compact" : "comfortable";

  const root = document.documentElement;
  root.dataset.theme = palette.isLight ? "light" : "dark";
  root.dataset.preset = palette.id;
  root.dataset.density = density;

  root.style.setProperty("--bg-primary", palette.bgPrimary);
  root.style.setProperty("--bg-primary-95", hexToRgba(palette.bgPrimary, 0.95));
  root.style.setProperty("--bg-primary-80", hexToRgba(palette.bgPrimary, 0.8));
  root.style.setProperty("--bg-primary-60", hexToRgba(palette.bgPrimary, 0.6));
  root.style.setProperty("--bg-surface", palette.bgSurface);
  root.style.setProperty("--bg-surface-95", hexToRgba(palette.bgSurface, 0.95));
  root.style.setProperty("--bg-surface-90", hexToRgba(palette.bgSurface, 0.9));
  root.style.setProperty("--bg-surface-80", hexToRgba(palette.bgSurface, 0.8));
  root.style.setProperty("--bg-elevated", palette.bgElevated);
  root.style.setProperty("--bg-header", palette.bgHeader);
  root.style.setProperty("--bg-sunken", palette.bgSunken);
  root.style.setProperty("--bg-hover", palette.bgHover);
  root.style.setProperty("--bg-backdrop", palette.bgBackdrop);
  root.style.setProperty("--border-subtle", palette.borderSubtle);
  root.style.setProperty("--text-primary", palette.textPrimary);
  root.style.setProperty("--text-secondary", palette.textSecondary);
  root.style.setProperty("--text-muted", palette.textMuted);
  root.style.setProperty("--link-color", palette.linkColor);
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-soft", hexToRgba(accent, 0.15));
  root.style.setProperty("--accent-border", hexToRgba(accent, 0.4));
  root.style.setProperty("--editor-font-size", `${fontSize}px`);
  root.style.setProperty("--canvas-bg", palette.canvasBg);
  root.style.setProperty("--canvas-edge", palette.canvasEdge);
  root.style.setProperty("--canvas-label", palette.canvasLabel);
  root.style.setProperty("--canvas-hover-rim", palette.canvasHoverRim);
  root.style.setProperty("--canvas-unresolved-fill", palette.canvasUnresolvedFill);
  root.style.setProperty("--canvas-tag-fill", palette.canvasTagFill);
  root.style.setProperty("--canvas-unresolved-text", palette.canvasUnresolvedText);
}

export function getActiveCanvasTheme(): {
  isLight: boolean;
  canvasBg: string;
  canvasEdge: string;
  canvasLabel: string;
  accent: string;
  canvasHoverRim: string;
  canvasUnresolvedFill: string;
  canvasTagFill: string;
  canvasUnresolvedText: string;
} {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const isLight = root.dataset.theme === "light";
  return {
    isLight,
    canvasBg:
      styles.getPropertyValue("--canvas-bg").trim() ||
      (isLight ? "#f1f5f9" : "#0b0d13"),
    canvasEdge:
      styles.getPropertyValue("--canvas-edge").trim() ||
      (isLight ? "rgba(71, 85, 105, 0.28)" : "rgba(148, 163, 184, 0.24)"),
    canvasLabel:
      styles.getPropertyValue("--canvas-label").trim() ||
      (isLight ? "#1e293b" : "#cbd5e1"),
    accent:
      styles.getPropertyValue("--accent").trim() ||
      (isLight ? "#d97706" : "#f59e0b"),
    canvasHoverRim:
      styles.getPropertyValue("--canvas-hover-rim").trim() ||
      (isLight ? "#0f172a" : "#f8fafc"),
    canvasUnresolvedFill:
      styles.getPropertyValue("--canvas-unresolved-fill").trim() ||
      (isLight ? "rgba(255, 255, 255, 0.94)" : "rgba(30, 34, 45, 0.88)"),
    canvasTagFill:
      styles.getPropertyValue("--canvas-tag-fill").trim() ||
      (isLight ? "#e2e8f0" : "#1e222d"),
    canvasUnresolvedText:
      styles.getPropertyValue("--canvas-unresolved-text").trim() ||
      (isLight ? "#b91c1c" : "#fca5a5"),
  };
}
