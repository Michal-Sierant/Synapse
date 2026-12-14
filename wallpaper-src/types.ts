import type {
  AppearanceSettings,
  GraphData,
  GraphEdge,
  GraphNode,
  GraphSettings,
  NodeType,
} from "../src/types/synapse";

export type PresetId =
  | "synapse_sync"
  | "deep_space"
  | "cyber_neon"
  | "oled_minimal"
  | "solar_core"
  | "aurora_frost"
  | "dracula_violet"
  | "custom";

export type BackgroundStyle =
  | "nebula_stars"
  | "starfield"
  | "dotgrid"
  | "cybergrid"
  | "oled";

export type ViewMode = "3d" | "2.5d" | "2d";

export type LabelMode = "important" | "hover" | "all" | "none";

export type MouseForceMode = "off" | "repel" | "attract";

export type DragBackgroundMode = "pan" | "rotate";

export type HudPosition =
  | "bottom-right"
  | "bottom-left"
  | "top-right"
  | "top-left"
  | "hidden";

export interface WallpaperGraphSnapshot {
  vault_name: string;
  vault_path: string;
  generated_at: string;
  source: string;
  reason: string;
  changed_node_ids: string[];
  pending_inbox_count: number;
  graph: GraphData;
  appearance: AppearanceSettings;
  graph_settings: GraphSettings;
  wallpaper_config?: Partial<WallpaperConfig> | null;
}

export interface WallpaperConfig {
  preset: PresetId;
  background_style: BackgroundStyle;
  bg_color: string;
  accent_color: string;
  bg_vignette: number;

  view_mode: ViewMode;
  camera_zoom: number;
  camera_fov: number;
  camera_tilt_x: number;
  camera_auto_rotate: number;
  offset_x: number;
  offset_y: number;

  repel_force: number;
  link_distance: number;
  cluster_force: number;
  orbit_global_speed: number;
  orbit_local_speed: number;
  breathing_amplitude: number;
  breathing_speed: number;
  show_orbit_rings: boolean;

  glow_intensity: number;
  glow_radius: number;
  pulse_enabled: boolean;
  pulse_density: number;
  pulse_speed: number;
  live_shockwave: boolean;
  show_cluster_halos: boolean;
  show_ai_indicators: boolean;

  node_size: number;
  edge_opacity: number;
  edge_thickness: number;
  edge_curved: boolean;
  label_mode: LabelMode;
  label_size: number;

  color_core: string;
  color_project: string;
  color_skill: string;
  color_instruction: string;
  color_conversation: string;
  color_wiki: string;

  sync_synapse_filters: boolean;
  show_orphans: boolean;
  show_tags: boolean;
  show_unresolved: boolean;
  graph_spread: number;

  mouse_parallax: number;
  mouse_force_mode: MouseForceMode;
  mouse_hover_focus: boolean;
  mouse_drag_enabled: boolean;
  show_onscreen_controls: boolean;

  audio_enabled: boolean;
  audio_sensitivity: number;
  audio_bass_pulse: number;

  hud_position: HudPosition;
  hud_show_clock: boolean;
  hud_show_stats: boolean;
  hud_opacity: number;
  bridge_url: string;
  fallback_url: string;
}

export interface AudioMetrics {
  bass: number;
  mid: number;
  high: number;
  overall: number;
  active: boolean;
}

export interface Shockwave {
  nodeId: string;
  x: number;
  y: number;
  z: number;
  color: string;
  startedAt: number;
  duration: number;
  maxRadius: number;
  isAi: boolean;
}

export interface SynapticPulse {
  linkIndex: number;
  t: number;
  speed: number;
  direction: 1 | -1;
  color: string;
  size: number;
}

export interface Star {
  x: number;
  y: number;
  depth: number;
  size: number;
  alpha: number;
  twinklePhase: number;
  twinkleSpeed: number;
  tint: string;
}

export interface ShootingStar {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  length: number;
}

export type SyncStatusKind = "desktop" | "mcp" | "cached" | "demo";

export interface HudState {
  status: SyncStatusKind;
  vaultName: string;
  nodeCount: number;
  edgeCount: number;
  projectCount: number;
  pendingInboxCount: number;
  lastEventLabel: string | null;
  lastEventAt: number;
  lastEventIsAi: boolean;
}

export interface WallpaperSimNode {
  id: string;
  data: GraphNode;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx?: number | null;
  fy?: number | null;
  radius: number;

  // Elastic cursor force displacement (springs smoothly back to 0,0!)
  dispX: number;
  dispY: number;
  dispVx: number;
  dispVy: number;

  // Cohesive 3D & orbital kinematics
  baseZ: number;
  clusterId: string | null;
  parentProjectId: string | null;
  orbitPhase: number;
  localOrbitSpeedMul: number;
  breathPhase: number;
  breathFreq: number;
  birthAlpha: number;

  // Current animated world-space coordinates
  wx: number;
  wy: number;
  wz: number;

  // Screen-space projected coordinates
  sx: number;
  sy: number;
  cameraZ: number;
  scale: number;
  projectedRadius: number;
  depthAlpha: number;
  visible: boolean;
}

export interface WallpaperSimLink {
  id: string;
  sourceId: string;
  targetId: string;
  data: GraphEdge;
  source: string | WallpaperSimNode;
  target: string | WallpaperSimNode;
}

export type NodeColorPalette = Record<NodeType, string>;
