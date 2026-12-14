import type {
  Simulation,
  SimulationLinkDatum,
  SimulationNodeDatum,
} from "d3-force";
import type {
  GraphEdge,
  GraphNode,
  GraphSettings,
  NodeType,
} from "../../types/synapse";
import { DEFAULT_NODE_TYPE_COLORS } from "../../lib/theme";

export interface SimNode extends SimulationNodeDatum {
  id: string;
  data: GraphNode;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx?: number | null;
  fy?: number | null;
  radius: number;
}

export interface SimLink extends SimulationLinkDatum<SimNode> {
  id: string;
  sourceId: string;
  targetId: string;
  data: GraphEdge;
  source: string | SimNode;
  target: string | SimNode;
}

export interface GraphFiltersState {
  search: string;
  types: Record<NodeType, boolean>;
  showOrphans: boolean;
  showUnresolved: boolean;
  showTags: boolean;
}

export interface GraphDisplayState {
  showArrows: boolean;
  showClusterHalos: boolean;
  textFadeThreshold: number; // zoom scale threshold (0.2 .. 2.5)
  nodeSize: number; // multiplier (0.5 .. 2.0)
  linkThickness: number; // multiplier (0.5 .. 2.5)
}

export interface GraphForcesState {
  centerForce: number; // 0 .. 1
  repelForce: number; // 50 .. 800 (applied as negative strength)
  linkForce: number; // 0.05 .. 1.5
  linkDistance: number; // 30 .. 220
  clusterForce: number; // 0 .. 1
}

export interface GraphClusterInfo {
  id: string;
  label: string;
  color: string;
  isProjectCluster: boolean;
  centroidX: number;
  centroidY: number;
  memberIds: string[];
}

export interface GraphClusteringResult {
  clusters: GraphClusterInfo[];
  clusterById: Map<string, GraphClusterInfo>;
  nodeClusterId: Map<string, string>;
  bridgeClusterIds: Map<string, string[]>;
}

export const NODE_TYPE_META: Record<
  NodeType,
  { label: string; color: string }
> = {
  core: { label: "Core", color: DEFAULT_NODE_TYPE_COLORS.core },
  project: { label: "Project", color: DEFAULT_NODE_TYPE_COLORS.project },
  skill: { label: "Skill", color: DEFAULT_NODE_TYPE_COLORS.skill },
  instruction: {
    label: "Instruction",
    color: DEFAULT_NODE_TYPE_COLORS.instruction,
  },
  conversation: {
    label: "Conversation",
    color: DEFAULT_NODE_TYPE_COLORS.conversation,
  },
  wiki: { label: "Wiki", color: DEFAULT_NODE_TYPE_COLORS.wiki },
};

export const UNRESOLVED_COLOR = "#94a3b8";
export const UNRESOLVED_STROKE = "#f87171";
export const TAG_COLOR = "#64748b";

export function getNodeColor(
  node: GraphNode,
  customColors?: Record<string, string>
): string {
  if (node.is_tag_node) return TAG_COLOR;
  if (node.is_unresolved) return UNRESOLVED_COLOR;
  return (
    customColors?.[node.node_type] ??
    NODE_TYPE_META[node.node_type]?.color ??
    "#94a3b8"
  );
}

export function computeNodeRadius(node: GraphNode, sizeScale: number): number {
  const degree = Math.max(0, node.in_degree + node.out_degree);
  if (node.is_tag_node) {
    return (4.5 + Math.sqrt(degree) * 1.4) * sizeScale;
  }
  if (node.is_unresolved) {
    return (4.5 + Math.sqrt(degree) * 1.1) * sizeScale;
  }
  const base = node.node_type === "core" ? 10 : 5.5;
  const degreeBoost = Math.sqrt(degree) * 2.1;
  return Math.min(26 * sizeScale, (base + degreeBoost) * sizeScale);
}

export function resolveSimEndpoint(endpoint: string | SimNode): SimNode | null {
  return typeof endpoint === "object" && endpoint !== null ? endpoint : null;
}

export function resolveSimEndpointId(endpoint: string | SimNode): string {
  return typeof endpoint === "object" && endpoint !== null
    ? endpoint.id
    : String(endpoint);
}

export function filterGraphNodesAndEdges(
  rawNodes: GraphNode[],
  rawEdges: GraphEdge[],
  filters: GraphFiltersState
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const query = filters.search.trim().toLowerCase();

  const visibleNodes = rawNodes.filter((n) => {
    if (n.is_tag_node) {
      if (!filters.showTags) return false;
    } else if (n.is_unresolved) {
      if (!filters.showUnresolved) return false;
    } else {
      if (!filters.types[n.node_type]) return false;
      if (!filters.showOrphans && n.is_orphan) return false;
    }

    if (query.length > 0) {
      const matchLabel = n.label.toLowerCase().includes(query);
      const matchId = n.id.toLowerCase().includes(query);
      const matchTag = n.tags.some((t) => t.toLowerCase().includes(query));
      if (!matchLabel && !matchId && !matchTag) return false;
    }

    return true;
  });

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = rawEdges.filter(
    (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
  );

  return { nodes: visibleNodes, edges: visibleEdges };
}

/**
 * Canonical topology signature invariant to node/edge metadata, labels, counts,
 * inbox status, or node colors. Changes ONLY on visible node IDs, edge endpoints/types, or mode.
 */
export function buildTopologySignature(
  nodes: GraphNode[],
  edges: GraphEdge[],
  mode: "global" | "local"
): string {
  const nodeIds = nodes.map((n) => n.id).sort();
  const edgeKeys = edges
    .map(
      (e) =>
        `${e.source}->${e.target}:${e.is_resolved ? 1 : 0}:${e.is_tag_edge ? 1 : 0}`
    )
    .sort();
  return JSON.stringify({ mode, n: nodeIds, e: edgeKeys });
}

/**
 * Continuous C0/C1 restoring radial force for unlinked orphan nodes beyond softRadius.
 * Zero inside softRadius, continuous linear onset at softRadius with zero step discontinuity.
 */
export function computeOrphanRadialForce(
  x: number,
  y: number,
  alpha: number,
  softRadius = 280
): { vx: number; vy: number } {
  const dist = Math.hypot(x, y);
  if (dist <= softRadius || dist === 0 || alpha <= 0) {
    return { vx: 0, vy: 0 };
  }
  const excess = dist - softRadius;
  const pull = Math.min(0.18, (excess / dist) * 0.08) * alpha;
  return {
    vx: -x * pull,
    vy: -y * pull,
  };
}

/**
 * Synchronously pre-settle a d3-force simulation to equilibrium and keep it stopped.
 */
export function preSettleSimulation<
  N extends SimulationNodeDatum,
  L extends SimulationLinkDatum<N>,
>(
  sim: Simulation<N, L>,
  maxTicks = 240,
  alphaStart = 1.0
): number {
  sim.stop();
  sim.alpha(alphaStart);
  let ticks = 0;
  while (sim.alpha() > sim.alphaMin() && ticks < maxTicks) {
    sim.tick();
    ticks++;
  }
  sim.alpha(0);
  sim.stop();
  return ticks;
}

/**
 * Compute deterministic project & topology clusters from visible graph nodes/edges.
 * Core nodes (brain.md, philosophy.md) are excluded from adjacency clustering so
 * high-degree core hubs never collapse unrelated projects into one random blob.
 */
export function computeGraphClusters(
  nodes: GraphNode[],
  edges: GraphEdge[],
  customColors?: Record<string, string>
): GraphClusteringResult {
  const nodeById = new Map<string, GraphNode>();
  for (const n of nodes) {
    nodeById.set(n.id, n);
  }

  const isCoreOrVirtual = (n: GraphNode) =>
    n.node_type === "core" || n.is_tag_node || n.is_unresolved;

  // Non-core undirected adjacency for topological clustering
  const adjNonCore = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (!isCoreOrVirtual(n)) {
      adjNonCore.set(n.id, new Set<string>());
    }
  }
  for (const e of edges) {
    if (e.is_tag_edge || !e.is_resolved) continue;
    const s = nodeById.get(e.source);
    const t = nodeById.get(e.target);
    if (!s || !t || isCoreOrVirtual(s) || isCoreOrVirtual(t)) continue;
    adjNonCore.get(s.id)?.add(t.id);
    adjNonCore.get(t.id)?.add(s.id);
  }

  const projectNodes = nodes
    .filter((n) => n.node_type === "project" && !n.is_tag_node && !n.is_unresolved)
    .sort((a, b) => a.id.localeCompare(b.id));

  const projectColor =
    customColors?.project ?? NODE_TYPE_META.project.color;

  const clusters: GraphClusterInfo[] = [];
  const clusterById = new Map<string, GraphClusterInfo>();
  const nodeClusterId = new Map<string, string>();
  const bridgeClusterIds = new Map<string, string[]>();

  for (const proj of projectNodes) {
    const info: GraphClusterInfo = {
      id: proj.id,
      label: proj.label,
      color: projectColor,
      isProjectCluster: true,
      centroidX: 0,
      centroidY: 0,
      memberIds: [proj.id],
    };
    clusters.push(info);
    clusterById.set(info.id, info);
    nodeClusterId.set(proj.id, info.id);
  }

  // Assign non-core, non-project nodes to project clusters by 1-hop + 2-hop link affinity
  const unassignedNonCore: GraphNode[] = [];
  for (const n of nodes) {
    if (isCoreOrVirtual(n) || n.node_type === "project") continue;
    const directNeighbors = adjNonCore.get(n.id);
    if (!directNeighbors || directNeighbors.size === 0) {
      unassignedNonCore.push(n);
      continue;
    }

    const affinity = new Map<string, number>();
    for (const nbrId of directNeighbors) {
      const nbr = nodeById.get(nbrId);
      if (!nbr) continue;
      if (nbr.node_type === "project") {
        const boost = n.node_type === "conversation" ? 6 : 4;
        affinity.set(nbr.id, (affinity.get(nbr.id) ?? 0) + boost);
      } else {
        const twoHop = adjNonCore.get(nbrId);
        if (twoHop) {
          for (const h2 of twoHop) {
            const h2Node = nodeById.get(h2);
            if (h2Node?.node_type === "project") {
              affinity.set(h2Node.id, (affinity.get(h2Node.id) ?? 0) + 1);
            }
          }
        }
      }
    }

    if (affinity.size === 0) {
      unassignedNonCore.push(n);
      continue;
    }

    let maxScore = -1;
    let bestProjects: string[] = [];
    for (const [projId, score] of affinity.entries()) {
      if (score > maxScore) {
        maxScore = score;
        bestProjects = [projId];
      } else if (score === maxScore) {
        bestProjects.push(projId);
      }
    }
    bestProjects.sort();

    if (bestProjects.length === 1) {
      const chosen = bestProjects[0];
      nodeClusterId.set(n.id, chosen);
      clusterById.get(chosen)?.memberIds.push(n.id);
    } else if (bestProjects.length > 1) {
      // Shared bridge node (e.g., skill referenced equally by multiple projects)
      bridgeClusterIds.set(n.id, bestProjects);
    }
  }

  // Group remaining connected non-core nodes (not attached to any project) by connected component
  const visited = new Set<string>();
  const unassignedIds = new Set(unassignedNonCore.map((n) => n.id));
  let communitySeq = 1;
  for (const n of unassignedNonCore) {
    if (visited.has(n.id)) continue;
    const queue = [n.id];
    const comp: string[] = [];
    visited.add(n.id);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      const nbrs = adjNonCore.get(curr);
      if (!nbrs) continue;
      for (const next of nbrs) {
        if (unassignedIds.has(next) && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    if (comp.length >= 2) {
      const cid = `__community_${communitySeq++}`;
      const lead = nodeById.get(comp[0]);
      const info: GraphClusterInfo = {
        id: cid,
        label: lead ? lead.label : `Group ${communitySeq - 1}`,
        color: lead ? getNodeColor(lead, customColors) : "#64748b",
        isProjectCluster: false,
        centroidX: 0,
        centroidY: 0,
        memberIds: comp,
      };
      clusters.push(info);
      clusterById.set(cid, info);
      for (const mid of comp) {
        nodeClusterId.set(mid, cid);
      }
    }
  }

  // Arrange cluster centroids in balanced radial constellations around (0, 0)
  const total = clusters.length;
  if (total > 0) {
    const orbitRadius =
      total === 1 ? 105 : Math.min(290, 145 + total * 24);
    clusters.forEach((c, idx) => {
      const angle = (idx / total) * Math.PI * 2 - Math.PI / 2;
      c.centroidX = Math.cos(angle) * orbitRadius;
      c.centroidY = Math.sin(angle) * orbitRadius;
    });
  }

  return {
    clusters,
    clusterById,
    nodeClusterId,
    bridgeClusterIds,
  };
}

/**
 * Relation-weighted edge distance & strength so project<->chat tightens,
 * intra-cluster notes coalesce, and core hubs (brain/philosophy) don't collapse clusters.
 */
export function computeEdgePhysics(
  edge: GraphEdge,
  srcNode: GraphNode | undefined,
  tgtNode: GraphNode | undefined,
  clustering: GraphClusteringResult,
  forces: GraphForcesState
): { distance: number; strength: number } {
  const baseDist = forces.linkDistance;
  const baseStr = forces.linkForce;
  const clampStr = (s: number) => Math.min(0.95, Math.max(0.04, s));

  if (!srcNode || !tgtNode) {
    return { distance: baseDist, strength: clampStr(baseStr * 0.7) };
  }

  if (edge.is_tag_edge || srcNode.is_tag_node || tgtNode.is_tag_node) {
    return {
      distance: baseDist * 1.1,
      strength: clampStr(Math.max(0.05, baseStr * 0.3)),
    };
  }

  if (!edge.is_resolved || srcNode.is_unresolved || tgtNode.is_unresolved) {
    return {
      distance: baseDist * 0.95,
      strength: clampStr(Math.max(0.08, baseStr * 0.45)),
    };
  }

  if (srcNode.node_type === "core" || tgtNode.node_type === "core") {
    return {
      distance: baseDist * 1.6,
      strength: clampStr(baseStr * 0.2),
    };
  }

  const isProjChat =
    (srcNode.node_type === "project" && tgtNode.node_type === "conversation") ||
    (tgtNode.node_type === "project" && srcNode.node_type === "conversation");
  if (isProjChat) {
    return {
      distance: Math.max(38, baseDist * 0.58),
      strength: Math.min(0.95, Math.max(0.04, baseStr * 1.35)),
    };
  }

  const c1 = clustering.nodeClusterId.get(srcNode.id);
  const c2 = clustering.nodeClusterId.get(tgtNode.id);
  if (c1 && c1 === c2) {
    return {
      distance: Math.max(34, baseDist * 0.78),
      strength: Math.min(0.88, Math.max(0.04, baseStr * 1.1)),
    };
  }

  return {
    distance: baseDist * 1.18,
    strength: clampStr(Math.max(0.06, baseStr * 0.55)),
  };
}

export function graphSettingsToState(gs: GraphSettings): {
  filters: GraphFiltersState;
  display: GraphDisplayState;
  forces: GraphForcesState;
  localDepth: number;
} {
  return {
    filters: {
      search: "",
      types: {
        core: gs.visible_types?.core ?? true,
        project: gs.visible_types?.project ?? true,
        skill: gs.visible_types?.skill ?? true,
        instruction: gs.visible_types?.instruction ?? true,
        conversation: gs.visible_types?.conversation ?? true,
        wiki: gs.visible_types?.wiki ?? true,
      },
      showOrphans: gs.show_orphans ?? true,
      showUnresolved: gs.show_unresolved ?? true,
      showTags: gs.show_tags ?? false,
    },
    display: {
      showArrows: gs.show_arrows ?? false,
      showClusterHalos: gs.show_cluster_halos ?? true,
      textFadeThreshold: gs.text_fade_threshold ?? 0.75,
      nodeSize: gs.node_size ?? 1.0,
      linkThickness: gs.link_thickness ?? 1.0,
    },
    forces: {
      centerForce: gs.center_force ?? 0.08,
      repelForce: gs.repel_force ?? 280,
      linkForce: gs.link_force ?? 0.55,
      linkDistance: gs.link_distance ?? 95,
      clusterForce: gs.cluster_force ?? 0.38,
    },
    localDepth: Math.min(3, Math.max(1, Math.round(gs.local_depth ?? 2))),
  };
}

export function stateToGraphSettings(
  filters: GraphFiltersState,
  display: GraphDisplayState,
  forces: GraphForcesState,
  localDepth: number
): GraphSettings {
  return {
    show_orphans: filters.showOrphans,
    show_unresolved: filters.showUnresolved,
    show_tags: filters.showTags,
    visible_types: { ...filters.types },
    show_arrows: display.showArrows,
    show_cluster_halos: display.showClusterHalos,
    text_fade_threshold: display.textFadeThreshold,
    node_size: display.nodeSize,
    link_thickness: display.linkThickness,
    center_force: forces.centerForce,
    repel_force: forces.repelForce,
    link_force: forces.linkForce,
    link_distance: forces.linkDistance,
    cluster_force: forces.clusterForce,
    local_depth: localDepth,
  };
}

export function canonicalizeGraphSettings(gs: GraphSettings): GraphSettings {
  const mapped = graphSettingsToState(gs);
  const rawTypes = gs.visible_types ?? {};
  const allKeys = Array.from(
    new Set([...Object.keys(mapped.filters.types), ...Object.keys(rawTypes)])
  ).sort();
  const sortedTypes: Record<string, boolean> = {};
  for (const k of allKeys) {
    sortedTypes[k] = rawTypes[k] ?? mapped.filters.types[k as NodeType] ?? true;
  }
  return {
    ...stateToGraphSettings(
      mapped.filters,
      mapped.display,
      mapped.forces,
      mapped.localDepth
    ),
    visible_types: sortedTypes,
  };
}
