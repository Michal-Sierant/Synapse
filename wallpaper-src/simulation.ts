import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import {
  computeEdgePhysics,
  computeGraphClusters,
  computeNodeRadius,
  computeOrphanRadialForce,
  preSettleSimulation,
  type GraphClusteringResult,
  type GraphForcesState,
} from "../src/components/Graph/graphUtils";
import type { GraphEdge, GraphNode, GraphSettings } from "../src/types/synapse";
import type {
  AudioMetrics,
  WallpaperConfig,
  WallpaperGraphSnapshot,
  WallpaperSimLink,
  WallpaperSimNode,
} from "./types";

function hashFloat(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function createClusterForce(
  getClustering: () => GraphClusteringResult,
  initialStrength: number
) {
  let simNodes: WallpaperSimNode[] = [];
  let strength = initialStrength;

  const force = (alpha: number) => {
    if (strength <= 0.001) return;
    const clustering = getClustering();
    const scale = strength * alpha * 0.34;
    for (const n of simNodes) {
      if (n.fx != null || n.fy != null) continue;
      if (n.data.node_type === "core") {
        n.vx += -n.x * scale;
        n.vy += -n.y * scale;
        continue;
      }
      const cid = clustering.nodeClusterId.get(n.id);
      if (cid) {
        const c = clustering.clusterById.get(cid);
        if (c) {
          n.vx += (c.centroidX - n.x) * scale;
          n.vy += (c.centroidY - n.y) * scale;
          continue;
        }
      }
      const bridges = clustering.bridgeClusterIds.get(n.id);
      if (bridges && bridges.length > 0) {
        let sx = 0;
        let sy = 0;
        let cnt = 0;
        for (const bid of bridges) {
          const c = clustering.clusterById.get(bid);
          if (c) {
            sx += c.centroidX;
            sy += c.centroidY;
            cnt++;
          }
        }
        if (cnt > 0) {
          n.vx += (sx / cnt - n.x) * scale;
          n.vy += (sy / cnt - n.y) * scale;
        }
      } else if (n.data.is_orphan) {
        const delta = computeOrphanRadialForce(n.x, n.y, alpha, 300);
        n.vx += delta.vx;
        n.vy += delta.vy;
      }
    }
  };

  force.initialize = (nodes: WallpaperSimNode[]) => {
    simNodes = nodes;
  };
  force.setStrength = (next: number) => {
    strength = next;
  };
  return force;
}

export interface ClusterOrbitInfo {
  id: string;
  label: string;
  color: string;
  isProjectCluster: boolean;
  cx: number;
  cy: number;
  cz: number;
  radius: number;
  orbitRadius: number;
}

export class GraphSimulationManager {
  private sim: Simulation<
    WallpaperSimNode & SimulationNodeDatum,
    WallpaperSimLink &
      SimulationLinkDatum<WallpaperSimNode & SimulationNodeDatum>
  > | null = null;
  private clusterForceRef: ReturnType<typeof createClusterForce> | null = null;
  private rawById = new Map<string, GraphNode>();

  private nodes: WallpaperSimNode[] = [];
  private links: WallpaperSimLink[] = [];
  private nodeById = new Map<string, WallpaperSimNode>();
  private adjacency = new Map<string, Set<string>>();
  private clustering: GraphClusteringResult = {
    clusters: [],
    clusterById: new Map(),
    nodeClusterId: new Map(),
    bridgeClusterIds: new Map(),
  };

  private posCache = new Map<string, { x: number; y: number }>();
  private lastTopologySig = "";
  private lastForcesSig = "";
  private lastNodeSize = 1.05;

  private globalOrbitAngle = 0;
  private lastTimeSec = 0;
  private clusterOrbits: ClusterOrbitInfo[] = [];

  getNodes(): WallpaperSimNode[] {
    return this.nodes;
  }

  getLinks(): WallpaperSimLink[] {
    return this.links;
  }

  getNodeById(id: string): WallpaperSimNode | undefined {
    return this.nodeById.get(id);
  }

  getAdjacency(): Map<string, Set<string>> {
    return this.adjacency;
  }

  getClusterOrbits(): ClusterOrbitInfo[] {
    return this.clusterOrbits;
  }

  private buildForcesState(
    gs: GraphSettings | undefined,
    config: WallpaperConfig
  ): GraphForcesState {
    const spread = config.graph_spread;
    return {
      centerForce: gs?.center_force ?? 0.08,
      repelForce: config.repel_force * spread,
      linkForce: gs?.link_force ?? 0.55,
      linkDistance: config.link_distance * (0.75 + spread * 0.25),
      clusterForce: config.cluster_force,
    };
  }

  applySnapshot(
    snapshot: WallpaperGraphSnapshot,
    config: WallpaperConfig,
    isLiveDelta: boolean
  ): void {
    const gs: GraphSettings = snapshot.graph_settings;
    const showOrphans = config.sync_synapse_filters
      ? gs.show_orphans ?? true
      : config.show_orphans;
    const showTags = config.sync_synapse_filters
      ? gs.show_tags ?? false
      : config.show_tags;
    const showUnresolved = config.sync_synapse_filters
      ? gs.show_unresolved ?? true
      : config.show_unresolved;
    const visibleTypes = gs.visible_types ?? {};

    const filteredNodes = snapshot.graph.nodes.filter((n) => {
      if (n.is_tag_node) return showTags;
      if (n.is_unresolved) return showUnresolved;
      if (config.sync_synapse_filters && visibleTypes[n.node_type] === false) {
        return false;
      }
      if (!showOrphans && n.is_orphan) return false;
      return true;
    });

    const visibleIds = new Set(filteredNodes.map((n) => n.id));
    const filteredEdges = snapshot.graph.edges.filter(
      (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
    );

    this.clustering = computeGraphClusters(filteredNodes, filteredEdges);
    this.rawById = new Map(filteredNodes.map((n) => [n.id, n]));

    // Assign cohesive 3D cluster Z-planes so connected nodes stay grouped in 3D!
    const clusterPlaneZ = new Map<string, number>();
    const totalClusters = Math.max(1, this.clustering.clusters.length);
    this.clustering.clusters.forEach((c, idx) => {
      const norm = totalClusters === 1 ? 0 : idx / (totalClusters - 1) - 0.5;
      clusterPlaneZ.set(c.id, norm * 110);
    });

    const topoSig = JSON.stringify({
      n: filteredNodes.map((n) => n.id).sort(),
      e: filteredEdges
        .map(
          (e) =>
            `${e.source}->${e.target}:${e.is_resolved ? 1 : 0}:${e.is_tag_edge ? 1 : 0}`
        )
        .sort(),
    });

    const forces = this.buildForcesState(gs, config);
    const forcesSig = JSON.stringify(forces);
    const nodeSizeChanged = Math.abs(config.node_size - this.lastNodeSize) > 0.005;

    // Fast path: same visible topology — update metadata, radii, or live forces without resetting positions!
    if (topoSig === this.lastTopologySig && this.sim) {
      for (const sn of this.nodes) {
        const fresh = this.rawById.get(sn.id);
        if (fresh) {
          sn.data = { ...fresh, tags: [...fresh.tags] };
          if (nodeSizeChanged) {
            sn.radius = computeNodeRadius(fresh, config.node_size);
          }
        }
      }

      if (nodeSizeChanged) {
        this.lastNodeSize = config.node_size;
        this.sim.force(
          "collide",
          forceCollide<WallpaperSimNode>((d) => d.radius + 7)
            .strength(0.75)
            .iterations(2)
        );
        this.sim.alpha(0.2).restart();
      }

      if (forcesSig !== this.lastForcesSig) {
        this.lastForcesSig = forcesSig;
        this.updateLiveForces(forces);
      }
      return;
    }

    const hadExisting = this.nodes.length > 0;
    this.lastTopologySig = topoSig;
    this.lastForcesSig = forcesSig;
    this.lastNodeSize = config.node_size;

    const neighborIdsById = new Map<string, string[]>();
    for (const e of filteredEdges) {
      if (!neighborIdsById.has(e.source)) neighborIdsById.set(e.source, []);
      if (!neighborIdsById.has(e.target)) neighborIdsById.set(e.target, []);
      neighborIdsById.get(e.source)!.push(e.target);
      neighborIdsById.get(e.target)!.push(e.source);
    }

    let cachedCount = 0;
    const simNodes: WallpaperSimNode[] = filteredNodes.map((node, idx) => {
      const prev = this.posCache.get(node.id);
      const angle = (idx / Math.max(1, filteredNodes.length)) * Math.PI * 2;
      const h1 = hashFloat(node.id);
      const h2 = hashFloat(node.id + "_z");

      const clusterId = this.clustering.nodeClusterId.get(node.id) ?? null;
      const cluster = clusterId
        ? this.clustering.clusterById.get(clusterId)
        : undefined;
      const parentProjectId =
        cluster && cluster.isProjectCluster && node.id !== cluster.id
          ? cluster.id
          : null;

      let x: number;
      let y: number;

      if (prev) {
        cachedCount++;
        x = prev.x;
        y = prev.y;
      } else if (node.node_type === "core") {
        x = Math.cos(angle) * 24;
        y = Math.sin(angle) * 24;
      } else {
        const nbrs = neighborIdsById.get(node.id) ?? [];
        let nbx = 0;
        let nby = 0;
        let nbCount = 0;
        for (const nid of nbrs) {
          const np = this.posCache.get(nid);
          if (np) {
            nbx += np.x;
            nby += np.y;
            nbCount++;
          }
        }

        if (nbCount > 0) {
          x = nbx / nbCount + Math.cos(angle) * 22;
          y = nby / nbCount + Math.sin(angle) * 22;
        } else if (cluster) {
          const jitter = node.node_type === "project" ? 8 : 34 + (idx % 4) * 10;
          x = cluster.centroidX + Math.cos(angle) * jitter;
          y = cluster.centroidY + Math.sin(angle) * jitter;
        } else {
          const bridges = this.clustering.bridgeClusterIds.get(node.id);
          if (bridges && bridges.length > 0) {
            let sx = 0;
            let sy = 0;
            let cnt = 0;
            for (const bid of bridges) {
              const bc = this.clustering.clusterById.get(bid);
              if (bc) {
                sx += bc.centroidX;
                sy += bc.centroidY;
                cnt++;
              }
            }
            x = (cnt > 0 ? sx / cnt : 0) + Math.cos(angle) * 22;
            y = (cnt > 0 ? sy / cnt : 0) + Math.sin(angle) * 22;
          } else {
            const spread = 185 + (idx % 5) * 26;
            x = Math.cos(angle) * spread;
            y = Math.sin(angle) * spread;
          }
        }
      }

      // Cohesive 3D Z elevation: core near 0, project clusters on distinct Z-planes, members tightly grouped near their project plane
      let baseZ = 0;
      if (node.node_type === "core") {
        baseZ = (h2 - 0.5) * 18;
      } else if (clusterId && clusterPlaneZ.has(clusterId)) {
        const cZ = clusterPlaneZ.get(clusterId)!;
        baseZ =
          node.node_type === "project"
            ? cZ
            : cZ + (h2 - 0.5) * 34;
      } else {
        baseZ = (h2 - 0.5) * 85;
      }

      return {
        id: node.id,
        data: { ...node, tags: [...node.tags] },
        x,
        y,
        vx: 0,
        vy: 0,
        radius: computeNodeRadius(node, config.node_size),
        dispX: 0,
        dispY: 0,
        dispVx: 0,
        dispVy: 0,
        baseZ,
        clusterId,
        parentProjectId,
        orbitPhase: h1 * Math.PI * 2,
        localOrbitSpeedMul: 0.7 + h1 * 0.65,
        breathPhase: h2 * Math.PI * 2,
        breathFreq: 0.65 + h1 * 0.7,
        birthAlpha: hadExisting && isLiveDelta && !prev ? 0.05 : 1.0,
        wx: x,
        wy: y,
        wz: baseZ,
        sx: 0,
        sy: 0,
        cameraZ: 980,
        scale: 1,
        projectedRadius: 6,
        depthAlpha: 1,
        visible: true,
      };
    });

    const nodeMap = new Map(simNodes.map((n) => [n.id, n]));
    const simLinks: WallpaperSimLink[] = [];
    const adj = new Map<string, Set<string>>();
    for (const n of simNodes) {
      adj.set(n.id, new Set<string>());
    }

    filteredEdges.forEach((edge: GraphEdge, idx: number) => {
      if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) return;
      simLinks.push({
        id: `${edge.source}->${edge.target}:${idx}`,
        sourceId: edge.source,
        targetId: edge.target,
        data: { ...edge },
        source: edge.source,
        target: edge.target,
      });
      adj.get(edge.source)?.add(edge.target);
      adj.get(edge.target)?.add(edge.source);
    });

    this.nodes = simNodes;
    this.links = simLinks;
    this.nodeById = nodeMap;
    this.adjacency = adj;

    if (this.sim) {
      this.sim.stop();
    }

    const clusterForce = createClusterForce(
      () => this.clustering,
      forces.clusterForce
    );
    this.clusterForceRef = clusterForce;

    const simulation = forceSimulation<
      WallpaperSimNode & SimulationNodeDatum,
      WallpaperSimLink &
        SimulationLinkDatum<WallpaperSimNode & SimulationNodeDatum>
    >(simNodes)
      .force(
        "link",
        forceLink<
          WallpaperSimNode & SimulationNodeDatum,
          WallpaperSimLink &
            SimulationLinkDatum<WallpaperSimNode & SimulationNodeDatum>
        >(simLinks)
          .id((d) => d.id)
          .distance(
            (link) =>
              computeEdgePhysics(
                link.data,
                this.rawById.get(link.sourceId),
                this.rawById.get(link.targetId),
                this.clustering,
                forces
              ).distance
          )
          .strength(
            (link) =>
              computeEdgePhysics(
                link.data,
                this.rawById.get(link.sourceId),
                this.rawById.get(link.targetId),
                this.clustering,
                forces
              ).strength
          )
      )
      .force(
        "charge",
        forceManyBody<WallpaperSimNode>().strength(-forces.repelForce)
      )
      .force("x", forceX<WallpaperSimNode>(0).strength(forces.centerForce * 0.55))
      .force("y", forceY<WallpaperSimNode>(0).strength(forces.centerForce * 0.55))
      .force("cluster", clusterForce)
      .force(
        "collide",
        forceCollide<WallpaperSimNode>((d) => d.radius + 7)
          .strength(0.75)
          .iterations(2)
      )
      .alphaDecay(0.042)
      .alphaMin(0.002)
      .velocityDecay(0.55);

    if (forces.clusterForce <= 0.001) {
      simulation.force("center", forceCenter<WallpaperSimNode>(0, 0).strength(0.05));
    }

    const cachedRatio =
      simNodes.length > 0 ? cachedCount / simNodes.length : 0;
    const maxTicks = cachedRatio > 0.5 ? 120 : 230;
    const alphaStart = cachedRatio > 0.5 ? 0.25 : 1.0;
    preSettleSimulation(simulation, maxTicks, alphaStart);

    for (const n of simNodes) {
      this.posCache.set(n.id, { x: n.x, y: n.y });
    }

    simulation.on("tick", () => {
      for (const n of simNodes) {
        this.posCache.set(n.id, { x: n.x, y: n.y });
      }
    });

    this.sim = simulation;
  }

  private updateLiveForces(forces: GraphForcesState): void {
    const sim = this.sim;
    if (!sim) return;

    const linkF = sim.force("link") as
      | ReturnType<
          typeof forceLink<
            WallpaperSimNode & SimulationNodeDatum,
            WallpaperSimLink &
              SimulationLinkDatum<WallpaperSimNode & SimulationNodeDatum>
          >
        >
      | undefined;
    if (linkF) {
      linkF
        .distance(
          (link) =>
            computeEdgePhysics(
              link.data,
              this.rawById.get(link.sourceId),
              this.rawById.get(link.targetId),
              this.clustering,
              forces
            ).distance
        )
        .strength(
          (link) =>
            computeEdgePhysics(
              link.data,
              this.rawById.get(link.sourceId),
              this.rawById.get(link.targetId),
              this.clustering,
              forces
            ).strength
        );
    }

    const chargeF = sim.force("charge") as
      | ReturnType<typeof forceManyBody<WallpaperSimNode>>
      | undefined;
    if (chargeF) {
      chargeF.strength(-forces.repelForce);
    }

    if (forces.clusterForce <= 0.001) {
      sim.force("center", forceCenter<WallpaperSimNode>(0, 0).strength(0.05));
    } else {
      sim.force("center", null);
    }

    if (this.clusterForceRef) {
      this.clusterForceRef.setStrength(forces.clusterForce);
    }

    sim.alpha(0.32).restart();
  }

  reheat(alpha = 0.28): void {
    if (this.sim) {
      this.sim.alpha(alpha).restart();
    }
  }

  unpinAllNodes(): void {
    let hadPinned = false;
    for (const n of this.nodes) {
      if (n.fx != null || n.fy != null) {
        n.fx = null;
        n.fy = null;
        hadPinned = true;
      }
      n.dispX = 0;
      n.dispY = 0;
      n.dispVx = 0;
      n.dispVy = 0;
    }
    if (hadPinned && this.sim) {
      this.sim.alpha(0.25).restart();
    }
  }

  /**
   * Exact inverse from animated world-space (wx, wy) back to d3-force base coordinates (x, y)
   * so grabbing and dragging any node—even while orbiting in 2D/3D—has zero jump!
   */
  worldToSimBase(
    wx: number,
    wy: number,
    node: WallpaperSimNode,
    config: WallpaperConfig
  ): { x: number; y: number } {
    // Subtract breathing + elastic displacement
    const audiolessBreathPhase =
      this.lastTimeSec * config.breathing_speed * node.breathFreq +
      node.breathPhase;
    const bAmp = config.breathing_amplitude;
    const bx = Math.cos(audiolessBreathPhase) * bAmp;
    const by = Math.sin(audiolessBreathPhase * 0.87 + 1.1) * bAmp;

    const cleanWx = wx - bx - node.dispX;
    const cleanWy = wy - by - node.dispY;

    // Undo global orbit rotation around (0, 0)
    let rx = cleanWx;
    let ry = cleanWy;
    if (node.data.node_type !== "core") {
      const cosG = Math.cos(-this.globalOrbitAngle);
      const sinG = Math.sin(-this.globalOrbitAngle);
      rx = cleanWx * cosG - cleanWy * sinG;
      ry = cleanWx * sinG + cleanWy * cosG;
    }

    // Undo local moon orbit around parent project node
    if (
      node.parentProjectId &&
      Math.abs(config.orbit_local_speed) > 0.001
    ) {
      const proj = this.nodeById.get(node.parentProjectId);
      if (proj) {
        const localTheta =
          this.lastTimeSec *
          config.orbit_local_speed *
          node.localOrbitSpeedMul *
          0.22;
        const cosL = Math.cos(-localTheta);
        const sinL = Math.sin(-localTheta);
        const dx = rx - proj.x;
        const dy = ry - proj.y;
        rx = proj.x + dx * cosL - dy * sinL;
        ry = proj.y + dx * sinL + dy * cosL;
      }
    }

    return { x: rx, y: ry };
  }

  setDragWorldPosition(
    node: WallpaperSimNode,
    wx: number,
    wy: number,
    config: WallpaperConfig
  ): void {
    node.dispX = 0;
    node.dispY = 0;
    node.dispVx = 0;
    node.dispVy = 0;
    const base = this.worldToSimBase(wx, wy, node, config);
    node.x = base.x;
    node.y = base.y;
    node.fx = base.x;
    node.fy = base.y;
    this.posCache.set(node.id, { x: base.x, y: base.y });
    if (this.sim) {
      this.sim.alphaTarget(0.18).restart();
    }
  }

  releaseDrag(node: WallpaperSimNode): void {
    node.fx = null;
    node.fy = null;
    if (this.sim) {
      this.sim.alphaTarget(0);
      this.sim.alpha(0.22).restart();
    }
  }

  updateKinematics(
    timeSec: number,
    dt: number,
    config: WallpaperConfig,
    audio: AudioMetrics,
    mouseWorld: { x: number; y: number; active: boolean } | null,
    draggedNodeId: string | null
  ): void {
    this.lastTimeSec = timeSec;

    const audioBoost =
      config.audio_enabled && audio.active
        ? 1 + audio.bass * config.audio_bass_pulse * 0.45
        : 1;

    // Pause global rotation while user drags a node so it stays locked smoothly under cursor
    if (!draggedNodeId && Math.abs(config.orbit_global_speed) > 0.001) {
      this.globalOrbitAngle += dt * config.orbit_global_speed * 0.16;
    }
    const cosG = Math.cos(this.globalOrbitAngle);
    const sinG = Math.sin(this.globalOrbitAngle);

    for (const n of this.nodes) {
      if (n.birthAlpha < 1) {
        n.birthAlpha = Math.min(1, n.birthAlpha + dt * 1.4);
      }

      // 1. True Moon Orbit around Parent Project (preserves link distance!)
      let sx = n.x;
      let sy = n.y;
      if (
        n.parentProjectId &&
        Math.abs(config.orbit_local_speed) > 0.001
      ) {
        const proj = this.nodeById.get(n.parentProjectId);
        if (proj) {
          const localTheta =
            timeSec * config.orbit_local_speed * n.localOrbitSpeedMul * 0.22;
          const cosL = Math.cos(localTheta);
          const sinL = Math.sin(localTheta);
          const dx = n.x - proj.x;
          const dy = n.y - proj.y;
          sx = proj.x + dx * cosL - dy * sinL;
          sy = proj.y + dx * sinL + dy * cosL;
        }
      }

      // 2. Global constellation rotation around Core (0, 0)
      let rx = sx;
      let ry = sy;
      if (n.data.node_type !== "core") {
        rx = sx * cosG - sy * sinG;
        ry = sx * sinG + sy * cosG;
      }

      // 3. Organic sinusoidal breathing
      const bAmp = config.breathing_amplitude * audioBoost;
      const bPhase =
        timeSec * config.breathing_speed * n.breathFreq + n.breathPhase;
      const bx = Math.cos(bPhase) * bAmp;
      const by = Math.sin(bPhase * 0.87 + 1.1) * bAmp;
      const bz = Math.sin(bPhase * 0.63 + 2.3) * bAmp * 1.2;

      // 4. Elastic cursor force (springs smoothly back to 0,0 when cursor leaves — never permanently deforms!)
      if (draggedNodeId === n.id) {
        n.dispX = 0;
        n.dispY = 0;
        n.dispVx = 0;
        n.dispVy = 0;
      } else {
        if (
          mouseWorld &&
          mouseWorld.active &&
          config.mouse_force_mode !== "off"
        ) {
          const curWx = rx + bx + n.dispX;
          const curWy = ry + by + n.dispY;
          const dx = curWx - mouseWorld.x;
          const dy = curWy - mouseWorld.y;
          const dist = Math.hypot(dx, dy);
          const radius = 175;
          if (dist > 3 && dist < radius) {
            const falloff = (radius - dist) / radius;
            const impulse = falloff * falloff * 680 * dt;
            const dir = config.mouse_force_mode === "repel" ? 1 : -1;
            n.dispVx += (dx / dist) * impulse * dir;
            n.dispVy += (dy / dist) * impulse * dir;
          }
        }

        // Critically-damped spring restoring displacement back to (0, 0)
        n.dispVx += (-n.dispX * 16 - n.dispVx * 7.2) * dt;
        n.dispVy += (-n.dispY * 16 - n.dispVy * 7.2) * dt;
        n.dispX = Math.max(-75, Math.min(75, n.dispX + n.dispVx * dt));
        n.dispY = Math.max(-75, Math.min(75, n.dispY + n.dispVy * dt));
      }

      n.wx = rx + bx + n.dispX;
      n.wy = ry + by + n.dispY;
      n.wz = config.view_mode === "2d" ? 0 : n.baseZ + bz;
    }

    // 5. Recompute animated cluster centroids & radii for halos / orbit rings
    const orbits: ClusterOrbitInfo[] = [];
    for (const c of this.clustering.clusters) {
      if (!c.isProjectCluster) continue;
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let count = 0;
      const members: WallpaperSimNode[] = [];
      for (const mid of c.memberIds) {
        const m = this.nodeById.get(mid);
        if (m) {
          sumX += m.wx;
          sumY += m.wy;
          sumZ += m.wz;
          count++;
          members.push(m);
        }
      }
      if (count < 2) continue;
      const cx = sumX / count;
      const cy = sumY / count;
      const cz = sumZ / count;
      let maxR = 46;
      for (const m of members) {
        const d = Math.hypot(m.wx - cx, m.wy - cy) + m.radius + 24;
        if (d > maxR) maxR = d;
      }
      orbits.push({
        id: c.id,
        label: c.label,
        color: c.color,
        isProjectCluster: true,
        cx,
        cy,
        cz,
        radius: maxR,
        orbitRadius: Math.hypot(cx, cy),
      });
    }
    this.clusterOrbits = orbits;
  }
}
