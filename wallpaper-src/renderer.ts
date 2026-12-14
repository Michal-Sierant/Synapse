import { resolveSimEndpoint } from "../src/components/Graph/graphUtils";
import {
  getNodeColorFromPalette,
  hexToRgba,
  resolvePalette,
} from "./presets";
import type { ClusterOrbitInfo, GraphSimulationManager } from "./simulation";
import type {
  AudioMetrics,
  NodeColorPalette,
  Shockwave,
  ShootingStar,
  Star,
  SynapticPulse,
  WallpaperConfig,
  WallpaperGraphSnapshot,
  WallpaperSimLink,
  WallpaperSimNode,
} from "./types";

interface ProjectedPoint {
  sx: number;
  sy: number;
  cameraZ: number;
  scale: number;
  depthAlpha: number;
  visible: boolean;
}

export class WallpaperRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  private readonly glowSpriteCache = new Map<string, HTMLCanvasElement>();
  private stars: Star[] = [];
  private shootingStars: ShootingStar[] = [];
  private nextShootingStarAt = 3.5;

  private pulses: SynapticPulse[] = [];
  private shockwaves: Shockwave[] = [];

  private smoothMouseX = 0;
  private smoothMouseY = 0;
  private autoYaw = 0;

  // Interactive user camera controls (Zoom, Pan, 3D Manual Orbit)
  private userZoom = 1.0;
  private panX = 0;
  private panY = 0;
  private manualYaw = 0;
  private manualPitch = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
      throw new Error("Could not initialize 2D canvas context");
    }
    this.ctx = context;
    this.initStars(220);
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = Math.min(2, Math.max(1, dpr));
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  getUserZoom(): number {
    return this.userZoom;
  }

  getEffectiveZoom(config: WallpaperConfig): number {
    return this.userZoom * config.camera_zoom;
  }

  setUserZoomCentered(nextUserZoom: number): void {
    const clamped = Math.max(0.22, Math.min(4.8, nextUserZoom));
    const ratio = clamped / this.userZoom;
    this.panX *= ratio;
    this.panY *= ratio;
    this.userZoom = clamped;
  }

  zoomAtScreenPoint(
    sx: number,
    sy: number,
    factor: number,
    config: WallpaperConfig
  ): void {
    const nextZoom = Math.max(0.22, Math.min(4.8, this.userZoom * factor));
    const ratio = nextZoom / this.userZoom;
    const baseCx = this.width * (0.5 + config.offset_x / 100);
    const baseCy = this.height * (0.5 + config.offset_y / 100);
    const curCx = baseCx + this.panX;
    const curCy = baseCy + this.panY;

    // Keep screen point (sx, sy) stationary while zooming
    const nextCx = sx - (sx - curCx) * ratio;
    const nextCy = sy - (sy - curCy) * ratio;
    this.panX = nextCx - baseCx;
    this.panY = nextCy - baseCy;
    this.userZoom = nextZoom;
  }

  panBy(dx: number, dy: number): void {
    this.panX += dx;
    this.panY += dy;
  }

  rotateCameraBy(dYaw: number, dPitch: number): void {
    this.manualYaw += dYaw;
    this.manualPitch = Math.max(
      -1.25,
      Math.min(1.25, this.manualPitch + dPitch)
    );
  }

  resetCamera(): void {
    this.userZoom = 1.0;
    this.panX = 0;
    this.panY = 0;
    this.manualYaw = 0;
    this.manualPitch = 0;
  }

  triggerShockwave(
    node: WallpaperSimNode,
    color: string,
    isAi: boolean
  ): void {
    this.shockwaves.push({
      nodeId: node.id,
      x: node.wx,
      y: node.wy,
      z: node.wz,
      color,
      startedAt: performance.now() * 0.001,
      duration: isAi ? 1.85 : 1.45,
      maxRadius: isAi ? 170 : 125,
      isAi,
    });
    if (this.shockwaves.length > 24) {
      this.shockwaves.splice(0, this.shockwaves.length - 24);
    }
  }

  private getCameraBasis(config: WallpaperConfig): {
    centerX: number;
    centerY: number;
    baseZoom: number;
    parallaxX: number;
    parallaxY: number;
    yaw: number;
    pitch: number;
  } {
    const centerX = this.width * (0.5 + config.offset_x / 100) + this.panX;
    const centerY = this.height * (0.5 + config.offset_y / 100) + this.panY;
    const baseZoom =
      config.camera_zoom *
      this.userZoom *
      Math.min(this.width / 1280, this.height / 720) *
      1.08;
    const parallaxX = this.smoothMouseX * config.mouse_parallax;
    const parallaxY = this.smoothMouseY * config.mouse_parallax;

    const yaw =
      config.view_mode === "3d"
        ? this.autoYaw + this.manualYaw + parallaxX * 0.2
        : this.manualYaw * 0.35 + parallaxX * 0.11;
    const pitch =
      config.view_mode === "3d"
        ? (config.camera_tilt_x * Math.PI) / 180 +
          this.manualPitch +
          parallaxY * 0.16
        : (config.camera_tilt_x * 0.35 * Math.PI) / 180 +
          this.manualPitch * 0.35 +
          parallaxY * 0.1;

    return {
      centerX,
      centerY,
      baseZoom,
      parallaxX,
      parallaxY,
      yaw,
      pitch,
    };
  }

  projectWorldToScreen(
    wx: number,
    wy: number,
    wz: number,
    config: WallpaperConfig,
    audio: AudioMetrics
  ): ProjectedPoint {
    const {
      centerX,
      centerY,
      baseZoom,
      parallaxX,
      parallaxY,
      yaw,
      pitch,
    } = this.getCameraBasis(config);

    if (config.view_mode === "2d") {
      const sx = centerX + (wx - parallaxX * 36) * baseZoom;
      const sy = centerY + (wy - parallaxY * 36) * baseZoom;
      return {
        sx,
        sy,
        cameraZ: config.camera_fov,
        scale: baseZoom,
        depthAlpha: 1,
        visible: true,
      };
    }

    const fov = config.camera_fov;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const x1 = wx * cosY - wz * sinY;
    const z1 = wx * sinY + wz * cosY;

    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const y2 = wy * cosP - z1 * sinP;
    const z2 = wy * sinP + z1 * cosP;

    const cameraZ = z2 + fov;
    if (cameraZ < 60) {
      return {
        sx: centerX,
        sy: centerY,
        cameraZ: 60,
        scale: 0,
        depthAlpha: 0,
        visible: false,
      };
    }

    const persp = fov / cameraZ;
    const audioZoom =
      config.audio_enabled && audio.active
        ? 1 + audio.bass * config.audio_bass_pulse * 0.03
        : 1;
    const scale = persp * baseZoom * audioZoom;
    const sx = centerX + x1 * scale - parallaxX * 16;
    const sy = centerY + y2 * scale - parallaxY * 16;
    const depthAlpha = Math.max(0.28, Math.min(1.0, (persp - 0.35) / 0.65));

    return { sx, sy, cameraZ, scale, depthAlpha, visible: true };
  }

  /**
   * Exact orthogonal-transpose inverse from screen coordinates (sx, sy) to world (wx, wy, wz)
   * at the target node's camera depth plane (or z2 = 0 for cursor field).
   * Zero singularities at any 3D yaw/pitch angle!
   */
  screenToWorldAtNodeDepth(
    sx: number,
    sy: number,
    targetNode: WallpaperSimNode | null,
    config: WallpaperConfig,
    audio: AudioMetrics
  ): { x: number; y: number; z: number } {
    const {
      centerX,
      centerY,
      baseZoom,
      parallaxX,
      parallaxY,
      yaw,
      pitch,
    } = this.getCameraBasis(config);

    if (config.view_mode === "2d") {
      const inv = 1 / Math.max(0.05, baseZoom);
      return {
        x: (sx - centerX) * inv + parallaxX * 36,
        y: (sy - centerY) * inv + parallaxY * 36,
        z: 0,
      };
    }

    const fov = config.camera_fov;
    const cameraZ = targetNode ? Math.max(80, targetNode.cameraZ) : fov;
    const z2 = cameraZ - fov;
    const persp = fov / cameraZ;
    const audioZoom =
      config.audio_enabled && audio.active
        ? 1 + audio.bass * config.audio_bass_pulse * 0.03
        : 1;
    const scale = Math.max(0.05, persp * baseZoom * audioZoom);

    const x1 = (sx - centerX + parallaxX * 16) / scale;
    const y2 = (sy - centerY + parallaxY * 16) / scale;

    // Undo pitch via orthogonal transpose
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const wy = y2 * cosP + z2 * sinP;
    const z1 = -y2 * sinP + z2 * cosP;

    // Undo yaw via orthogonal transpose
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const wx = x1 * cosY + z1 * sinY;
    const wz = -x1 * sinY + z1 * cosY;

    return { x: wx, y: wy, z: wz };
  }

  findNodeAtScreen(
    sx: number,
    sy: number,
    nodes: WallpaperSimNode[]
  ): WallpaperSimNode | null {
    // Pick topmost (closest to camera / highest scale) hit node
    let best: WallpaperSimNode | null = null;
    let bestScale = -Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n.visible) continue;
      const dx = sx - n.sx;
      const dy = sy - n.sy;
      const hitR = Math.max(10, n.projectedRadius + 7);
      if (dx * dx + dy * dy <= hitR * hitR && n.scale >= bestScale) {
        best = n;
        bestScale = n.scale;
      }
    }
    return best;
  }

  renderFrame(
    timeSec: number,
    dt: number,
    sim: GraphSimulationManager,
    config: WallpaperConfig,
    snapshot: WallpaperGraphSnapshot | null,
    audio: AudioMetrics,
    mouseNorm: { x: number; y: number },
    hoveredId: string | null,
    isInteracting: boolean
  ): void {
    const ctx = this.ctx;
    const { bgColor, accentColor, nodeColors } = resolvePalette(
      config,
      snapshot
    );

    // Smooth camera & mouse parallax
    this.smoothMouseX += (mouseNorm.x - this.smoothMouseX) * Math.min(1, dt * 6);
    this.smoothMouseY += (mouseNorm.y - this.smoothMouseY) * Math.min(1, dt * 6);
    if (config.view_mode === "3d" && !isInteracting) {
      this.autoYaw += dt * config.camera_auto_rotate * 0.25;
    } else if (config.view_mode !== "3d") {
      this.autoYaw *= Math.max(0, 1 - dt * 3);
    }

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Background & Atmosphere
    this.drawBackground(
      ctx,
      timeSec,
      dt,
      config,
      bgColor,
      accentColor,
      nodeColors,
      sim.getClusterOrbits(),
      audio
    );

    // 2. Project all nodes
    const nodes = sim.getNodes();
    for (const n of nodes) {
      const p = this.projectWorldToScreen(n.wx, n.wy, n.wz, config, audio);
      n.sx = p.sx;
      n.sy = p.sy;
      n.cameraZ = p.cameraZ;
      n.scale = p.scale;
      n.projectedRadius = Math.max(1.5, n.radius * p.scale);
      n.depthAlpha = p.depthAlpha;
      n.visible = p.visible;
    }

    // 3. Draw Orbital Rings & Cluster Halos
    if (config.show_orbit_rings) {
      this.drawOrbitRings(
        ctx,
        timeSec,
        config,
        accentColor,
        sim.getClusterOrbits(),
        audio
      );
    }
    if (config.show_cluster_halos) {
      this.drawClusterHalos(
        ctx,
        config,
        nodeColors,
        sim.getClusterOrbits(),
        audio
      );
    }

    // 4. Draw Edges & Synaptic Pulses
    const links = sim.getLinks();
    const adj = sim.getAdjacency();
    const effectiveHover = config.mouse_hover_focus ? hoveredId : null;
    const hoverNeighbors = effectiveHover ? adj.get(effectiveHover) : null;

    this.drawEdges(
      ctx,
      links,
      config,
      accentColor,
      nodeColors,
      effectiveHover,
      audio
    );

    if (config.pulse_enabled) {
      this.updateAndDrawPulses(
        ctx,
        dt,
        links,
        config,
        accentColor,
        nodeColors,
        audio
      );
    } else if (this.pulses.length > 0) {
      this.pulses = [];
    }

    // 5. Draw Live Shockwaves
    if (config.live_shockwave && this.shockwaves.length > 0) {
      this.drawShockwaves(ctx, timeSec, config, audio);
    }

    // 6. Depth-sort nodes back-to-front (3D painter's algorithm) & draw glow + bodies + labels
    const sortedNodes = [...nodes].sort((a, b) => b.cameraZ - a.cameraZ);

    for (const node of sortedNodes) {
      if (!node.visible) continue;
      this.drawNode(
        ctx,
        timeSec,
        node,
        config,
        nodeColors,
        accentColor,
        effectiveHover,
        hoverNeighbors,
        audio
      );
    }

    // 7. Optional Vignette
    if (config.bg_vignette > 0.01) {
      const maxDim = Math.max(this.width, this.height);
      const vig = ctx.createRadialGradient(
        this.width * 0.5,
        this.height * 0.5,
        maxDim * 0.24,
        this.width * 0.5,
        this.height * 0.5,
        maxDim * 0.72
      );
      vig.addColorStop(0, "rgba(0,0,0,0)");
      vig.addColorStop(
        1,
        `rgba(0, 0, 0, ${(config.bg_vignette * 0.72).toFixed(3)})`
      );
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, this.width, this.height);
    }

    ctx.restore();
  }

  private initStars(count: number): void {
    const tints = ["#e2e8f0", "#bae6fd", "#fde68a", "#ddd6fe", "#cbd5e1"];
    this.stars = [];
    for (let i = 0; i < count; i++) {
      this.stars.push({
        x: Math.random(),
        y: Math.random(),
        depth: 0.25 + Math.random() * 0.95,
        size: 0.55 + Math.random() * 1.45,
        alpha: 0.25 + Math.random() * 0.65,
        twinklePhase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.6 + Math.random() * 1.8,
        tint: tints[i % tints.length],
      });
    }
  }

  private getGlowSprite(colorHex: string): HTMLCanvasElement {
    const key = colorHex.toLowerCase();
    const existing = this.glowSpriteCache.get(key);
    if (existing) return existing;

    const size = 128;
    const off = document.createElement("canvas");
    off.width = size;
    off.height = size;
    const octx = off.getContext("2d");
    if (octx) {
      const half = size / 2;
      const grad = octx.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0, hexToRgba(key, 0.95));
      grad.addColorStop(0.18, hexToRgba(key, 0.58));
      grad.addColorStop(0.45, hexToRgba(key, 0.18));
      grad.addColorStop(1, hexToRgba(key, 0));
      octx.fillStyle = grad;
      octx.fillRect(0, 0, size, size);
    }
    if (this.glowSpriteCache.size > 48) {
      const firstKey = this.glowSpriteCache.keys().next().value;
      if (firstKey) this.glowSpriteCache.delete(firstKey);
    }
    this.glowSpriteCache.set(key, off);
    return off;
  }

  private drawBackground(
    ctx: CanvasRenderingContext2D,
    timeSec: number,
    dt: number,
    config: WallpaperConfig,
    bgColor: string,
    accentColor: string,
    nodeColors: NodeColorPalette,
    orbits: ClusterOrbitInfo[],
    audio: AudioMetrics
  ): void {
    const style = config.background_style;
    ctx.fillStyle = style === "oled" ? "#000000" : bgColor;
    ctx.fillRect(0, 0, this.width, this.height);

    if (style === "oled") {
      return;
    }

    const audioGlow =
      config.audio_enabled && audio.active
        ? 1 + audio.bass * config.audio_bass_pulse * 0.25
        : 1;

    if (style === "nebula_stars") {
      const cx = this.width * (0.5 + config.offset_x / 100) + this.panX * 0.35;
      const cy = this.height * (0.5 + config.offset_y / 100) + this.panY * 0.35;
      const coreSprite = this.getGlowSprite(nodeColors.core);
      const accentSprite = this.getGlowSprite(accentColor);

      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.14 * audioGlow;
      const coreR = Math.min(this.width, this.height) * 0.48;
      ctx.drawImage(coreSprite, cx - coreR, cy - coreR, coreR * 2, coreR * 2);

      const driftX = Math.cos(timeSec * 0.08) * 60 - this.smoothMouseX * 24;
      const driftY = Math.sin(timeSec * 0.07) * 40 - this.smoothMouseY * 20;
      ctx.globalAlpha = 0.11 * audioGlow;
      ctx.drawImage(
        accentSprite,
        cx + driftX - coreR * 1.1,
        cy + driftY - coreR * 0.9,
        coreR * 2.2,
        coreR * 1.8
      );

      for (let i = 0; i < Math.min(5, orbits.length); i++) {
        const o = orbits[i];
        const p = this.projectWorldToScreen(o.cx, o.cy, o.cz, config, audio);
        if (!p.visible) continue;
        const nebR = Math.max(120, Math.min(480, o.radius * p.scale * 2.1));
        const sprite = this.getGlowSprite(nodeColors.project);
        ctx.globalAlpha = 0.08 * audioGlow;
        ctx.drawImage(sprite, p.sx - nebR, p.sy - nebR, nebR * 2, nebR * 2);
      }
      ctx.restore();
    }

    if (style === "nebula_stars" || style === "starfield") {
      const px = this.smoothMouseX * config.mouse_parallax * 22 - this.panX * 0.12;
      const py = this.smoothMouseY * config.mouse_parallax * 22 - this.panY * 0.12;
      for (const s of this.stars) {
        const sx =
          (((s.x * this.width - px * s.depth) % this.width) + this.width) %
          this.width;
        const sy =
          (((s.y * this.height - py * s.depth) % this.height) + this.height) %
          this.height;
        const twinkle =
          0.55 + 0.45 * Math.sin(timeSec * s.twinkleSpeed + s.twinklePhase);
        ctx.globalAlpha = s.alpha * twinkle;
        ctx.fillStyle = s.tint;
        ctx.beginPath();
        ctx.arc(sx, sy, s.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (timeSec >= this.nextShootingStarAt) {
        this.nextShootingStarAt = timeSec + 5 + Math.random() * 9;
        this.shootingStars.push({
          x: Math.random() * this.width * 0.85,
          y: Math.random() * this.height * 0.45,
          vx: 520 + Math.random() * 260,
          vy: 180 + Math.random() * 160,
          life: 0,
          maxLife: 0.75 + Math.random() * 0.45,
          length: 90 + Math.random() * 70,
        });
      }

      for (let i = this.shootingStars.length - 1; i >= 0; i--) {
        const st = this.shootingStars[i];
        st.life += dt;
        if (st.life >= st.maxLife) {
          this.shootingStars.splice(i, 1);
          continue;
        }
        st.x += st.vx * dt;
        st.y += st.vy * dt;
        const progress = st.life / st.maxLife;
        const alpha = Math.sin(progress * Math.PI) * 0.65;
        const norm = Math.hypot(st.vx, st.vy) || 1;
        const tx = st.x - (st.vx / norm) * st.length;
        const ty = st.y - (st.vy / norm) * st.length;
        const grad = ctx.createLinearGradient(tx, ty, st.x, st.y);
        grad.addColorStop(0, "rgba(255,255,255,0)");
        grad.addColorStop(1, hexToRgba(accentColor, alpha));
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(st.x, st.y);
        ctx.stroke();
      }
    } else if (style === "dotgrid") {
      const step = Math.max(16, Math.min(72, 36 * Math.sqrt(this.userZoom)));
      const ox = (((this.panX - this.smoothMouseX * 12) % step) + step) % step;
      const oy = (((this.panY - this.smoothMouseY * 12) % step) + step) % step;
      const mx = (this.smoothMouseX * 0.5 + 0.5) * this.width;
      const my = (this.smoothMouseY * 0.5 + 0.5) * this.height;
      for (let gx = ox; gx < this.width; gx += step) {
        for (let gy = oy; gy < this.height; gy += step) {
          const d = Math.hypot(gx - mx, gy - my);
          const near = Math.max(0, 1 - d / 240);
          ctx.fillStyle =
            near > 0.05
              ? hexToRgba(accentColor, 0.14 + near * 0.42)
              : "rgba(148, 163, 184, 0.11)";
          ctx.fillRect(gx - 0.9, gy - 0.9, 1.8, 1.8);
        }
      }
    } else if (style === "cybergrid") {
      const horizonY = this.height * 0.48 + this.smoothMouseY * -18;
      const vanishX = this.width * 0.5 - this.smoothMouseX * 45 + this.panX * 0.25;
      ctx.save();
      ctx.strokeStyle = hexToRgba(accentColor, 0.16);
      ctx.lineWidth = 1;
      for (let i = -14; i <= 14; i++) {
        ctx.beginPath();
        ctx.moveTo(vanishX + i * 28, horizonY);
        ctx.lineTo(vanishX + i * 190, this.height);
        ctx.stroke();
      }
      const scroll = (timeSec * 0.45) % 1;
      for (let j = 0; j < 14; j++) {
        const t = (j + scroll) / 14;
        const y = horizonY + Math.pow(t, 2.2) * (this.height - horizonY);
        ctx.strokeStyle = hexToRgba(accentColor, 0.06 + t * 0.22);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(this.width, y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawOrbitRings(
    ctx: CanvasRenderingContext2D,
    timeSec: number,
    config: WallpaperConfig,
    accentColor: string,
    orbits: ClusterOrbitInfo[],
    audio: AudioMetrics
  ): void {
    const uniqueRadii = new Set<number>();
    for (const o of orbits) {
      const bucket = Math.round(o.orbitRadius / 28) * 28;
      if (bucket >= 50) uniqueRadii.add(bucket);
    }
    if (uniqueRadii.size === 0) {
      uniqueRadii.add(150);
      uniqueRadii.add(260);
    }

    ctx.save();
    for (const r of uniqueRadii) {
      const steps = 64;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2 + timeSec * 0.02;
        const wx = Math.cos(a) * r;
        const wy = Math.sin(a) * r;
        const p = this.projectWorldToScreen(wx, wy, 0, config, audio);
        if (!p.visible) continue;
        if (!started) {
          ctx.moveTo(p.sx, p.sy);
          started = true;
        } else {
          ctx.lineTo(p.sx, p.sy);
        }
      }
      ctx.strokeStyle = hexToRgba(accentColor, 0.12);
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 7]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  private drawClusterHalos(
    ctx: CanvasRenderingContext2D,
    config: WallpaperConfig,
    nodeColors: NodeColorPalette,
    orbits: ClusterOrbitInfo[],
    audio: AudioMetrics
  ): void {
    ctx.save();
    for (const o of orbits) {
      const p = this.projectWorldToScreen(o.cx, o.cy, o.cz, config, audio);
      if (!p.visible) continue;
      const screenR = Math.max(20, o.radius * p.scale);
      const grad = ctx.createRadialGradient(p.sx, p.sy, 6, p.sx, p.sy, screenR);
      grad.addColorStop(0, hexToRgba(nodeColors.project, 0.11 * p.depthAlpha));
      grad.addColorStop(1, hexToRgba(nodeColors.project, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, screenR, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = hexToRgba(nodeColors.project, 0.22 * p.depthAlpha);
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, screenR, 0, Math.PI * 2);
      ctx.stroke();

      // Subtle project cluster header like Synapse Desktop
      if (p.scale >= 0.45) {
        const headerSize = Math.max(9, Math.min(13, 10 * Math.sqrt(p.scale)));
        ctx.setLineDash([]);
        ctx.font = `600 ${headerSize.toFixed(1)}px Inter, "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillStyle = hexToRgba(nodeColors.project, 0.68 * p.depthAlpha);
        ctx.fillText(o.label.toUpperCase(), p.sx, p.sy - screenR - 4);
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  private drawEdges(
    ctx: CanvasRenderingContext2D,
    links: WallpaperSimLink[],
    config: WallpaperConfig,
    accentColor: string,
    nodeColors: NodeColorPalette,
    hoveredId: string | null,
    audio: AudioMetrics
  ): void {
    const audioAlphaBoost =
      config.audio_enabled && audio.active ? audio.mid * 0.22 : 0;

    ctx.save();
    for (const link of links) {
      const s = resolveSimEndpoint(
        link.source as string | WallpaperSimNode
      ) as WallpaperSimNode | null;
      const t = resolveSimEndpoint(
        link.target as string | WallpaperSimNode
      ) as WallpaperSimNode | null;
      if (!s || !t || !s.visible || !t.visible) continue;

      const isIncident =
        hoveredId !== null && (s.id === hoveredId || t.id === hoveredId);
      const baseAlpha = hoveredId
        ? isIncident
          ? 0.92
          : Math.min(0.12, config.edge_opacity * 0.3)
        : link.data.is_tag_edge
          ? config.edge_opacity * 0.55
          : config.edge_opacity;

      const depthFactor = Math.min(s.depthAlpha, t.depthAlpha);
      const alpha = Math.min(1, (baseAlpha + audioAlphaBoost) * depthFactor);
      const lineWidth =
        config.edge_thickness *
        (isIncident ? 1.85 : 1.0) *
        Math.max(0.5, Math.min(1.45, Math.sqrt((s.scale + t.scale) * 0.5)));

      ctx.globalAlpha = alpha * Math.min(s.birthAlpha, t.birthAlpha);
      ctx.lineWidth = lineWidth;

      if (!link.data.is_resolved) {
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = "#f87171";
      } else if (link.data.is_tag_edge) {
        ctx.setLineDash([2, 4]);
        ctx.strokeStyle = "#64748b";
      } else {
        ctx.setLineDash([]);
        if (isIncident) {
          ctx.strokeStyle = accentColor;
        } else {
          const sc = getNodeColorFromPalette(
            s.data.node_type,
            s.data.is_tag_node,
            s.data.is_unresolved,
            nodeColors
          );
          const tc = getNodeColorFromPalette(
            t.data.node_type,
            t.data.is_tag_node,
            t.data.is_unresolved,
            nodeColors
          );
          const grad = ctx.createLinearGradient(s.sx, s.sy, t.sx, t.sy);
          grad.addColorStop(0, sc);
          grad.addColorStop(1, tc);
          ctx.strokeStyle = grad;
        }
      }

      ctx.beginPath();
      ctx.moveTo(s.sx, s.sy);
      if (config.edge_curved) {
        const mx = (s.sx + t.sx) * 0.5;
        const my = (s.sy + t.sy) * 0.5;
        const dx = t.sx - s.sx;
        const dy = t.sy - s.sy;
        const cpx = mx - dy * 0.09;
        const cpy = my + dx * 0.09;
        ctx.quadraticCurveTo(cpx, cpy, t.sx, t.sy);
      } else {
        ctx.lineTo(t.sx, t.sy);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  private updateAndDrawPulses(
    ctx: CanvasRenderingContext2D,
    dt: number,
    links: WallpaperSimLink[],
    config: WallpaperConfig,
    accentColor: string,
    nodeColors: NodeColorPalette,
    audio: AudioMetrics
  ): void {
    const resolvedLinks: Array<{ index: number; link: WallpaperSimLink }> = [];
    for (let i = 0; i < links.length; i++) {
      if (!links[i].data.is_tag_edge) {
        resolvedLinks.push({ index: i, link: links[i] });
      }
    }
    if (resolvedLinks.length === 0) return;

    const targetCount = Math.max(
      0,
      Math.min(140, Math.round(config.pulse_density))
    );
    while (this.pulses.length < targetCount) {
      const pick =
        resolvedLinks[Math.floor(Math.random() * resolvedLinks.length)];
      const s = resolveSimEndpoint(
        pick.link.source as string | WallpaperSimNode
      ) as WallpaperSimNode | null;
      const color = s
        ? getNodeColorFromPalette(
            s.data.node_type,
            s.data.is_tag_node,
            s.data.is_unresolved,
            nodeColors
          )
        : accentColor;
      this.pulses.push({
        linkIndex: pick.index,
        t: Math.random(),
        speed: 0.28 + Math.random() * 0.42,
        direction: Math.random() > 0.5 ? 1 : -1,
        color,
        size: 1.8 + Math.random() * 1.4,
      });
    }
    if (this.pulses.length > targetCount) {
      this.pulses.length = targetCount;
    }

    const audioSpeedMul =
      config.audio_enabled && audio.active ? 1 + audio.high * 1.2 : 1;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const p of this.pulses) {
      p.t += dt * p.speed * config.pulse_speed * audioSpeedMul * p.direction;
      if (p.t > 1 || p.t < 0 || p.linkIndex >= links.length) {
        const pick =
          resolvedLinks[Math.floor(Math.random() * resolvedLinks.length)];
        p.linkIndex = pick.index;
        p.direction = Math.random() > 0.5 ? 1 : -1;
        p.t = p.direction === 1 ? 0 : 1;
        const src = resolveSimEndpoint(
          pick.link.source as string | WallpaperSimNode
        ) as WallpaperSimNode | null;
        p.color = src
          ? getNodeColorFromPalette(
              src.data.node_type,
              src.data.is_tag_node,
              src.data.is_unresolved,
              nodeColors
            )
          : accentColor;
      }

      const link = links[p.linkIndex];
      if (!link) continue;
      const s = resolveSimEndpoint(
        link.source as string | WallpaperSimNode
      ) as WallpaperSimNode | null;
      const t = resolveSimEndpoint(
        link.target as string | WallpaperSimNode
      ) as WallpaperSimNode | null;
      if (!s || !t || !s.visible || !t.visible) continue;

      const u = p.t;
      let px: number;
      let py: number;
      if (config.edge_curved) {
        const mx = (s.sx + t.sx) * 0.5 - (t.sy - s.sy) * 0.09;
        const my = (s.sy + t.sy) * 0.5 + (t.sx - s.sx) * 0.09;
        const inv = 1 - u;
        px = inv * inv * s.sx + 2 * inv * u * mx + u * u * t.sx;
        py = inv * inv * s.sy + 2 * inv * u * my + u * u * t.sy;
      } else {
        px = s.sx + (t.sx - s.sx) * u;
        py = s.sy + (t.sy - s.sy) * u;
      }

      const sprite = this.getGlowSprite(p.color);
      const glowR =
        p.size * 4.8 * Math.max(0.65, Math.min(1.5, (s.scale + t.scale) * 0.5));
      ctx.globalAlpha = 0.72 * Math.min(s.depthAlpha, t.depthAlpha);
      ctx.drawImage(sprite, px - glowR, py - glowR, glowR * 2, glowR * 2);

      ctx.globalAlpha = 0.95 * Math.min(s.depthAlpha, t.depthAlpha);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1.1, p.size * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawShockwaves(
    ctx: CanvasRenderingContext2D,
    timeSec: number,
    config: WallpaperConfig,
    audio: AudioMetrics
  ): void {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      const age = timeSec - sw.startedAt;
      if (age >= sw.duration) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      const p = this.projectWorldToScreen(sw.x, sw.y, sw.z, config, audio);
      if (!p.visible) continue;
      const prog = Math.max(0, age / sw.duration);
      const easeOut = 1 - Math.pow(1 - prog, 3);
      const r1 = easeOut * sw.maxRadius * p.scale;
      const r2 = Math.max(0, easeOut - 0.18) * sw.maxRadius * 0.85 * p.scale;
      const alpha = (1 - prog) * 0.88 * p.depthAlpha;

      ctx.strokeStyle = hexToRgba(sw.color, alpha);
      ctx.lineWidth = sw.isAi ? 2.4 : 1.8;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, r1, 0, Math.PI * 2);
      ctx.stroke();

      if (r2 > 2) {
        ctx.strokeStyle = hexToRgba(
          sw.isAi ? "#38bdf8" : sw.color,
          alpha * 0.65
        );
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, r2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawNode(
    ctx: CanvasRenderingContext2D,
    timeSec: number,
    node: WallpaperSimNode,
    config: WallpaperConfig,
    nodeColors: NodeColorPalette,
    accentColor: string,
    hoveredId: string | null,
    hoverNeighbors: Set<string> | null | undefined,
    audio: AudioMetrics
  ): void {
    const isHovered = hoveredId === node.id;
    const isNeighbor = hoverNeighbors?.has(node.id) ?? false;
    const isHighlighted = !hoveredId || isHovered || isNeighbor;

    const audioPulse =
      config.audio_enabled && audio.active
        ? 1 +
          (node.data.node_type === "core" ? audio.bass : audio.mid) *
            config.audio_bass_pulse *
            0.35
        : 1;

    const r = node.projectedRadius * (isHovered ? 1.22 : 1) * audioPulse;
    const color = getNodeColorFromPalette(
      node.data.node_type,
      node.data.is_tag_node,
      node.data.is_unresolved,
      nodeColors
    );
    const baseAlpha =
      (isHighlighted ? 1.0 : 0.22) * node.depthAlpha * node.birthAlpha;

    // 1. Multi-layer additive Glow
    if (config.glow_intensity > 0.02) {
      const typeBoost =
        node.data.node_type === "core"
          ? 1.55
          : node.data.node_type === "project"
            ? 1.25
            : 1.0;
      const glowR =
        r *
        config.glow_radius *
        typeBoost *
        (isHovered ? 1.35 : 1.0) *
        (1 + (audioPulse - 1) * 0.8);
      const sprite = this.getGlowSprite(color);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = Math.min(
        0.95,
        0.38 * config.glow_intensity * baseAlpha * (isHovered ? 1.3 : 1)
      );
      ctx.drawImage(
        sprite,
        node.sx - glowR,
        node.sy - glowR,
        glowR * 2,
        glowR * 2
      );
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = baseAlpha;

    // 2. AI 24h modified orbiting double-ring + Pending Inbox pulse
    if (config.show_ai_indicators && node.data.modified_recently_by_agent) {
      const spin = timeSec * 1.4;
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.82)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(node.sx, node.sy, r + 4.2, spin, spin + Math.PI * 1.35);
      ctx.stroke();

      ctx.strokeStyle = "rgba(16, 185, 129, 0.65)";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(
        node.sx,
        node.sy,
        r + 7.2,
        -spin * 0.8,
        -spin * 0.8 + Math.PI * 1.2
      );
      ctx.stroke();
      ctx.restore();
    }

    if (config.show_ai_indicators && node.data.has_pending_inbox) {
      const pulse = 0.5 + 0.5 * Math.sin(timeSec * 5.2);
      ctx.save();
      ctx.strokeStyle = pulse > 0.5 ? "#fb7185" : "#f59e0b";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(node.sx, node.sy, r + 4.5 + pulse * 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Node Body (with glossy highlight core)
    if (node.data.is_unresolved) {
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.strokeStyle = "#f87171";
      ctx.lineWidth = 1.3;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(node.sx, node.sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(node.sx, node.sy, r, 0, Math.PI * 2);
      ctx.fill();

      if (r >= 4) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.34)";
        ctx.beginPath();
        ctx.arc(
          node.sx - r * 0.25,
          node.sy - r * 0.25,
          r * 0.34,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      if (isHovered || !node.data.agent_writable) {
        ctx.strokeStyle = isHovered ? "#ffffff" : accentColor;
        ctx.lineWidth = isHovered ? 2.0 : 1.2;
        ctx.beginPath();
        ctx.arc(node.sx, node.sy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 4. Crisp Label (also auto-shows more labels as you zoom in, just like Synapse!)
    let showLabel = false;
    if (config.label_mode === "all") {
      showLabel = true;
    } else if (config.label_mode === "hover") {
      showLabel = isHovered || (hoveredId !== null && isNeighbor);
    } else if (config.label_mode === "important") {
      showLabel =
        node.data.node_type === "core" ||
        node.data.node_type === "project" ||
        isHovered ||
        (hoveredId !== null && isNeighbor) ||
        node.scale >= 1.35;
    }

    if (showLabel) {
      const fontSize = Math.max(
        8,
        Math.min(
          20,
          config.label_size * Math.max(0.75, Math.min(1.22, Math.sqrt(node.scale)))
        )
      );
      ctx.font = `${node.data.node_type === "core" || isHovered ? "600 " : "500 "}${fontSize.toFixed(1)}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const textY = node.sy + r + 5;

      ctx.lineWidth = 3.2;
      ctx.strokeStyle = "rgba(4, 6, 12, 0.88)";
      ctx.strokeText(node.data.label, node.sx, textY);
      ctx.fillStyle = isHovered ? "#ffffff" : "rgba(226, 232, 240, 0.94)";
      ctx.fillText(node.data.label, node.sx, textY);
    }

    ctx.restore();
  }
}
