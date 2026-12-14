import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
} from "d3-force";
import {
  Compass,
  Filter,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import {
  buildTopologySignature,
  canonicalizeGraphSettings,
  computeEdgePhysics,
  computeGraphClusters,
  computeNodeRadius,
  computeOrphanRadialForce,
  filterGraphNodesAndEdges,
  getNodeColor,
  graphSettingsToState,
  NODE_TYPE_META,
  preSettleSimulation,
  resolveSimEndpoint,
  stateToGraphSettings,
  TAG_COLOR,
  UNRESOLVED_STROKE,
  type GraphClusteringResult,
  type GraphDisplayState,
  type GraphFiltersState,
  type GraphForcesState,
  type SimLink,
  type SimNode,
} from "./graphUtils";
import {
  DEFAULT_APPEARANCE,
  DEFAULT_GRAPH_SETTINGS,
  DEFAULT_NODE_TYPE_COLORS,
  DEFAULT_NOTIFICATIONS,
  getActiveCanvasTheme,
  hexToRgba,
} from "../../lib/theme";
import type {
  AppearanceSettings,
  GraphData,
  GraphNode,
  GraphSettings,
  NodeType,
  NotificationSettings,
} from "../../types/synapse";

export interface ForceGraphCanvasProps {
  mode: "global" | "local";
  activeNodeId: string | null;
  onSelectNode: (nodeId: string, openInSplit: boolean) => void;
  refreshKey: number;
  graphSettings?: GraphSettings;
  appearance?: AppearanceSettings;
  notifications?: NotificationSettings;
  onPersistGraphSettings?: (next: GraphSettings) => void;
}

type OverlayTab = "filters" | "display" | "forces";

const DEFAULT_STATE = graphSettingsToState(DEFAULT_GRAPH_SETTINGS);
const DEFAULT_FORCES = DEFAULT_STATE.forces;

import { getGraphData } from "../../lib/tauri";

interface ViewTransform {
  x: number;
  y: number;
  k: number;
}

function resolveAnchorTarget(
  node: SimNode,
  clustering: GraphClusteringResult
): { x: number; y: number } | null {
  if (node.data.node_type === "core") {
    return { x: 0, y: 0 };
  }
  const cid = clustering.nodeClusterId.get(node.id);
  if (cid) {
    const cluster = clustering.clusterById.get(cid);
    if (cluster) {
      return { x: cluster.centroidX, y: cluster.centroidY };
    }
  }
  const bridges = clustering.bridgeClusterIds.get(node.id);
  if (bridges && bridges.length > 0) {
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const bid of bridges) {
      const c = clustering.clusterById.get(bid);
      if (c) {
        sx += c.centroidX;
        sy += c.centroidY;
        count++;
      }
    }
    if (count > 0) {
      return { x: sx / count, y: sy / count };
    }
  }
  return null;
}

function createClusterForce(
  clustering: GraphClusteringResult,
  clusterForceStrength: number,
  mode: "global" | "local"
) {
  let simNodes: SimNode[] = [];
  let strength = clusterForceStrength;

  const force = (alpha: number) => {
    if (strength <= 0.001) return;
    const scale = strength * alpha * (mode === "global" ? 0.34 : 0.12);
    for (const n of simNodes) {
      if (n.fx != null || n.fy != null) continue;
      const target = resolveAnchorTarget(n, clustering);
      if (target) {
        n.vx += (target.x - n.x) * scale;
        n.vy += (target.y - n.y) * scale;
      } else if (n.data.is_orphan) {
        // Continuous C0/C1 restoring radial force for unlinked orphans
        const delta = computeOrphanRadialForce(n.x, n.y, alpha);
        n.vx += delta.vx;
        n.vy += delta.vy;
      }
    }
  };

  force.initialize = (nodes: SimNode[]) => {
    simNodes = nodes;
  };
  force.setStrength = (next: number) => {
    strength = next;
  };
  return force;
}

export const ForceGraphCanvas: React.FC<ForceGraphCanvasProps> = ({
  mode,
  activeNodeId,
  onSelectNode,
  refreshKey,
  graphSettings = DEFAULT_GRAPH_SETTINGS,
  appearance = DEFAULT_APPEARANCE,
  notifications = DEFAULT_NOTIFICATIONS,
  onPersistGraphSettings,
}) => {
  const initialMapped = useMemo(
    () => graphSettingsToState(graphSettings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [rawData, setRawData] = useState<GraphData>({ nodes: [], edges: [] });
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [localDepth, setLocalDepth] = useState<number>(initialMapped.localDepth);
  const [overlayOpen, setOverlayOpen] = useState<boolean>(mode === "global");
  const [activeTab, setActiveTab] = useState<OverlayTab>("filters");

  const [filters, setFilters] = useState<GraphFiltersState>(
    initialMapped.filters
  );
  const [display, setDisplay] = useState<GraphDisplayState>(
    initialMapped.display
  );
  const [forces, setForces] = useState<GraphForcesState>(initialMapped.forces);

  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [highlightedTagId, setHighlightedTagId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Sync external GraphSettings changes (e.g., from SettingsView or Vault Switcher)
  const lastAppliedSigRef = useRef<string>(
    JSON.stringify(canonicalizeGraphSettings(graphSettings))
  );
  const suppressPersistRef = useRef<boolean>(false);
  const persistTimerRef = useRef<number | null>(null);
  const filtersRef = useRef<GraphFiltersState>(filters);
  const displayRef = useRef<GraphDisplayState>(display);
  const forcesRef = useRef<GraphForcesState>(forces);
  const localDepthRef = useRef<number>(localDepth);

  filtersRef.current = filters;
  displayRef.current = display;
  forcesRef.current = forces;
  localDepthRef.current = localDepth;

  useEffect(() => {
    const incomingSig = JSON.stringify(canonicalizeGraphSettings(graphSettings));
    if (incomingSig === lastAppliedSigRef.current) return;
    lastAppliedSigRef.current = incomingSig;

    const mapped = graphSettingsToState(graphSettings);
    const currentFiltersNoSearch = { ...filtersRef.current, search: "" };
    const filtersChanged =
      JSON.stringify(currentFiltersNoSearch) !== JSON.stringify(mapped.filters);
    const displayChanged =
      JSON.stringify(displayRef.current) !== JSON.stringify(mapped.display);
    const forcesChanged =
      JSON.stringify(forcesRef.current) !== JSON.stringify(mapped.forces);
    const localDepthChanged = localDepthRef.current !== mapped.localDepth;

    if (filtersChanged || displayChanged || forcesChanged || localDepthChanged) {
      suppressPersistRef.current = true;
      if (filtersChanged) {
        setFilters((prev) => ({
          ...mapped.filters,
          search: prev.search,
        }));
      }
      if (displayChanged) {
        setDisplay(mapped.display);
      }
      if (forcesChanged) {
        setForces(mapped.forces);
      }
      if (localDepthChanged) {
        setLocalDepth(mapped.localDepth);
      }
    }
  }, [graphSettings]);

  // Debounce-persist user graph setting changes back to .synapse/settings.json
  useEffect(() => {
    if (!onPersistGraphSettings) return;
    if (suppressPersistRef.current) {
      suppressPersistRef.current = false;
      return;
    }
    const nextSettings = canonicalizeGraphSettings(
      stateToGraphSettings(filters, display, forces, localDepth)
    );
    const nextSig = JSON.stringify(nextSettings);
    if (nextSig === lastAppliedSigRef.current) return;

    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      lastAppliedSigRef.current = nextSig;
      onPersistGraphSettings(nextSettings);
    }, 400);

    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
    };
  }, [
    filters.showOrphans,
    filters.showUnresolved,
    filters.showTags,
    filters.types,
    display,
    forces,
    localDepth,
    onPersistGraphSettings,
  ]);

  // Simulation and mutable canvas refs for 60 FPS loop
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const simLinksRef = useRef<SimLink[]>([]);
  const nodePositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const nodeDataByIdRef = useRef<Map<string, GraphNode>>(new Map());
  const adjacencyRef = useRef<Map<string, Set<string>>>(new Map());
  const clusteringRef = useRef<GraphClusteringResult>({
    clusters: [],
    clusterById: new Map(),
    nodeClusterId: new Map(),
    bridgeClusterIds: new Map(),
  });
  const lastTopologySigRef = useRef<string>("");
  const lastBuiltForcesRef = useRef<string>("");
  const lastNodeSizeRef = useRef<number>(display.nodeSize);

  const transformRef = useRef<ViewTransform>({ x: 0, y: 0, k: 1 });
  const viewportRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 600,
    height: 400,
    dpr: 1,
  });

  const hoveredIdRef = useRef<string | null>(null);
  const highlightedTagIdRef = useRef<string | null>(null);
  const activeNodeIdRef = useRef<string | null>(activeNodeId);
  const nodeColorsRef = useRef<Record<string, string>>(
    appearance.graph_node_colors ?? DEFAULT_NODE_TYPE_COLORS
  );
  const notificationsRef = useRef<NotificationSettings>(notifications);
  const modeRef = useRef<"global" | "local">(mode);
  const canvasThemeRef = useRef(getActiveCanvasTheme());

  hoveredIdRef.current = hoveredId;
  highlightedTagIdRef.current = highlightedTagId;
  activeNodeIdRef.current = activeNodeId;
  nodeColorsRef.current =
    appearance.graph_node_colors ?? DEFAULT_NODE_TYPE_COLORS;
  notificationsRef.current = notifications;
  modeRef.current = mode;

  useEffect(() => {
    canvasThemeRef.current = getActiveCanvasTheme();
    const observer = new MutationObserver(() => {
      canvasThemeRef.current = getActiveCanvasTheme();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "data-theme", "data-preset"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      simRef.current?.stop();
      simRef.current = null;
    };
  }, []);

  // Pointer interaction refs
  const pointerStateRef = useRef<{
    mode: "none" | "pan" | "drag";
    dragNode: SimNode | null;
    dragActivated: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    movedDistance: number;
  }>({
    mode: "none",
    dragNode: null,
    dragActivated: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    movedDistance: 0,
  });

  // Fetch graph data from Tauri backend
  useEffect(() => {
    let cancelled = false;

    if (mode === "local" && !activeNodeId) {
      setRawData({ nodes: [], edges: [] });
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    getGraphData(
      mode === "local" ? activeNodeId : null,
      localDepth,
      filters.showTags,
      filters.showUnresolved
    )
      .then((data) => {
        if (!cancelled) {
          setRawData(data);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    mode,
    activeNodeId,
    localDepth,
    filters.showTags,
    filters.showUnresolved,
    refreshKey,
  ]);

  // Clear tag highlight if tag filter is disabled or tag disappeared
  useEffect(() => {
    if (!filters.showTags && highlightedTagId) {
      setHighlightedTagId(null);
    }
  }, [filters.showTags, highlightedTagId]);

  const filteredData = useMemo(
    () => filterGraphNodesAndEdges(rawData.nodes, rawData.edges, filters),
    [rawData.nodes, rawData.edges, filters]
  );

  const clustering = useMemo(
    () => computeGraphClusters(filteredData.nodes, filteredData.edges),
    [filteredData.nodes, filteredData.edges]
  );
  clusteringRef.current = clustering;

  // Build cloned simulation nodes & links only when topology or mode changes; sync metadata in place
  useEffect(() => {
    const existingPositions = nodePositionsRef.current;
    const nodeDataById = new Map(filteredData.nodes.map((n) => [n.id, n]));
    nodeDataByIdRef.current = nodeDataById;

    const topologySig = buildTopologySignature(
      filteredData.nodes,
      filteredData.edges,
      mode
    );

    if (topologySig === lastTopologySigRef.current && simRef.current) {
      for (const simNode of simNodesRef.current) {
        const fresh = nodeDataById.get(simNode.id);
        if (fresh) {
          simNode.data = { ...fresh, tags: [...fresh.tags] };
        }
      }

      const edgeBuckets = new Map<string, typeof filteredData.edges>();
      for (const e of filteredData.edges) {
        const key = `${e.source}->${e.target}:${e.is_resolved ? 1 : 0}:${e.is_tag_edge ? 1 : 0}`;
        const bucket = edgeBuckets.get(key);
        if (bucket) bucket.push(e);
        else edgeBuckets.set(key, [e]);
      }
      for (const simLink of simLinksRef.current) {
        const key = `${simLink.sourceId}->${simLink.targetId}:${simLink.data.is_resolved ? 1 : 0}:${simLink.data.is_tag_edge ? 1 : 0}`;
        const freshEdge = edgeBuckets.get(key)?.shift();
        if (freshEdge) {
          simLink.data = { ...freshEdge };
        }
      }
      return;
    }

    lastTopologySigRef.current = topologySig;

    const neighborIdsById = new Map<string, string[]>();
    for (const e of filteredData.edges) {
      if (!neighborIdsById.has(e.source)) neighborIdsById.set(e.source, []);
      if (!neighborIdsById.has(e.target)) neighborIdsById.set(e.target, []);
      neighborIdsById.get(e.source)!.push(e.target);
      neighborIdsById.get(e.target)!.push(e.source);
    }

    let cachedCount = 0;
    const clonedNodes: SimNode[] = filteredData.nodes.map((node, idx) => {
      const prev = existingPositions.get(node.id);
      const angle = (idx / Math.max(1, filteredData.nodes.length)) * Math.PI * 2;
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
          const np = existingPositions.get(nid);
          if (np) {
            nbx += np.x;
            nby += np.y;
            nbCount++;
          }
        }

        if (nbCount > 0) {
          x = nbx / nbCount + Math.cos(angle) * 20;
          y = nby / nbCount + Math.sin(angle) * 20;
        } else {
          const cid = clustering.nodeClusterId.get(node.id);
          const cluster = cid ? clustering.clusterById.get(cid) : undefined;
          if (cluster) {
            const jitter = node.node_type === "project" ? 8 : 34 + (idx % 4) * 10;
            x = cluster.centroidX + Math.cos(angle) * jitter;
            y = cluster.centroidY + Math.sin(angle) * jitter;
          } else {
            const bridges = clustering.bridgeClusterIds.get(node.id);
            if (bridges && bridges.length > 0) {
              let sx = 0;
              let sy = 0;
              let cnt = 0;
              for (const bid of bridges) {
                const bc = clustering.clusterById.get(bid);
                if (bc) {
                  sx += bc.centroidX;
                  sy += bc.centroidY;
                  cnt++;
                }
              }
              x = (cnt > 0 ? sx / cnt : 0) + Math.cos(angle) * 22;
              y = (cnt > 0 ? sy / cnt : 0) + Math.sin(angle) * 22;
            } else {
              const spread = 180 + (idx % 5) * 28;
              x = Math.cos(angle) * spread;
              y = Math.sin(angle) * spread;
            }
          }
        }
      }

      return {
        id: node.id,
        data: { ...node, tags: [...node.tags] },
        x,
        y,
        vx: 0,
        vy: 0,
        radius: computeNodeRadius(node, displayRef.current.nodeSize),
      };
    });

    const nodeById = new Set(clonedNodes.map((n) => n.id));
    const clonedLinks: SimLink[] = [];
    const adj = new Map<string, Set<string>>();

    for (const n of clonedNodes) {
      adj.set(n.id, new Set<string>());
    }

    filteredData.edges.forEach((edge, idx) => {
      if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) return;
      clonedLinks.push({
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

    simNodesRef.current = clonedNodes;
    simLinksRef.current = clonedLinks;
    adjacencyRef.current = adj;

    if (simRef.current) {
      simRef.current.stop();
    }

    const currentForces = forcesRef.current;
    const axisStrength =
      currentForces.centerForce * (mode === "global" ? 0.55 : 1.0);

    const simulation = forceSimulation<SimNode, SimLink>(clonedNodes)
      .force(
        "link",
        forceLink<SimNode, SimLink>(clonedLinks)
          .id((d) => d.id)
          .distance(
            (link) =>
              computeEdgePhysics(
                link.data,
                nodeDataByIdRef.current.get(link.sourceId),
                nodeDataByIdRef.current.get(link.targetId),
                clusteringRef.current,
                forcesRef.current
              ).distance
          )
          .strength(
            (link) =>
              computeEdgePhysics(
                link.data,
                nodeDataByIdRef.current.get(link.sourceId),
                nodeDataByIdRef.current.get(link.targetId),
                clusteringRef.current,
                forcesRef.current
              ).strength
          )
      )
      .force("charge", forceManyBody<SimNode>().strength(-currentForces.repelForce))
      .force("x", forceX<SimNode>(0).strength(axisStrength))
      .force("y", forceY<SimNode>(0).strength(axisStrength))
      .force(
        "cluster",
        createClusterForce(clustering, currentForces.clusterForce, mode)
      )
      .force(
        "collide",
        forceCollide<SimNode>((d) => d.radius + 6)
          .strength(0.7)
          .iterations(2)
      )
      .alphaDecay(0.045)
      .alphaMin(0.002)
      .velocityDecay(0.55);

    if (currentForces.clusterForce <= 0.001) {
      simulation.force("center", forceCenter<SimNode>(0, 0).strength(0.05));
    }

    lastBuiltForcesRef.current = JSON.stringify(currentForces);
    lastNodeSizeRef.current = displayRef.current.nodeSize;

    const cachedRatio =
      clonedNodes.length > 0 ? cachedCount / clonedNodes.length : 0;
    const maxTicks = cachedRatio > 0.5 ? 150 : 240;
    const alphaStart = cachedRatio > 0.5 ? 0.25 : 1.0;
    preSettleSimulation(simulation, maxTicks, alphaStart);

    for (const n of clonedNodes) {
      nodePositionsRef.current.set(n.id, { x: n.x, y: n.y });
    }

    simulation.on("tick", () => {
      for (const n of clonedNodes) {
        nodePositionsRef.current.set(n.id, { x: n.x, y: n.y });
      }
    });

    simRef.current = simulation;
    // Forces are updated dynamically in the effect below without rebuilding the simulation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredData, clustering, mode]);

  // Update node radii when nodeSize slider actually changes
  useEffect(() => {
    if (display.nodeSize === lastNodeSizeRef.current) return;
    lastNodeSizeRef.current = display.nodeSize;
    for (const n of simNodesRef.current) {
      n.radius = computeNodeRadius(n.data, display.nodeSize);
    }
    const sim = simRef.current;
    if (sim) {
      sim.force(
        "collide",
        forceCollide<SimNode>((d) => d.radius + 6)
          .strength(0.7)
          .iterations(2)
      );
      sim.alpha(0.18).restart();
    }
  }, [display.nodeSize]);

  // Live-update d3-force parameters only when Forces sliders actually move
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;

    const forcesSig = JSON.stringify(forces);
    if (forcesSig === lastBuiltForcesRef.current) return;
    lastBuiltForcesRef.current = forcesSig;

    const nodeDataById = nodeDataByIdRef.current;
    const currentClustering = clusteringRef.current;
    const axisStrength = forces.centerForce * (mode === "global" ? 0.55 : 1.0);

    const linkF = sim.force("link") as
      | ReturnType<typeof forceLink<SimNode, SimLink>>
      | undefined;
    if (linkF) {
      linkF
        .distance(
          (link) =>
            computeEdgePhysics(
              link.data,
              nodeDataById.get(link.sourceId),
              nodeDataById.get(link.targetId),
              currentClustering,
              forces
            ).distance
        )
        .strength(
          (link) =>
            computeEdgePhysics(
              link.data,
              nodeDataById.get(link.sourceId),
              nodeDataById.get(link.targetId),
              currentClustering,
              forces
            ).strength
        );
    }

    const chargeF = sim.force("charge") as
      | ReturnType<typeof forceManyBody<SimNode>>
      | undefined;
    if (chargeF) {
      chargeF.strength(-forces.repelForce);
    }

    if (forces.clusterForce <= 0.001) {
      sim.force("center", forceCenter<SimNode>(0, 0).strength(0.05));
    } else {
      sim.force("center", null);
    }

    const xF = sim.force("x") as ReturnType<typeof forceX<SimNode>> | undefined;
    const yF = sim.force("y") as ReturnType<typeof forceY<SimNode>> | undefined;
    if (xF) xF.strength(axisStrength);
    if (yF) yF.strength(axisStrength);

    const clusterF = sim.force("cluster") as
      | ReturnType<typeof createClusterForce>
      | undefined;
    if (clusterF && typeof clusterF.setStrength === "function") {
      clusterF.setStrength(forces.clusterForce);
    }

    sim.alpha(0.3).restart();
  }, [forces, mode]);

  // Center viewport initially & resize canvas to match container with HiDPI
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

      const prevWidth = viewportRef.current.width;
      const prevHeight = viewportRef.current.height;
      const isFirstInit = transformRef.current.x === 0 && transformRef.current.y === 0;

      viewportRef.current = { width, height, dpr };
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      if (isFirstInit) {
        transformRef.current = {
          x: width / 2,
          y: height / 2,
          k: mode === "local" ? 1.15 : 0.95,
        };
      } else if (prevWidth > 0 && prevHeight > 0) {
        transformRef.current.x += (width - prevWidth) / 2;
        transformRef.current.y += (height - prevHeight) / 2;
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [mode]);

  const handleResetView = useCallback(() => {
    const { width, height } = viewportRef.current;
    transformRef.current = {
      x: width / 2,
      y: height / 2,
      k: mode === "local" ? 1.15 : 0.95,
    };
    setHighlightedTagId(null);
    setStatusNotice(null);
    if (simRef.current) {
      let hadPinned = false;
      for (const n of simNodesRef.current) {
        if (n.fx != null || n.fy != null) {
          hadPinned = true;
          n.fx = null;
          n.fy = null;
        }
      }
      if (hadPinned) {
        simRef.current.alpha(0.2).restart();
      }
    }
  }, [mode]);

  // Convert screen coordinates (relative to canvas) into world coordinates
  const screenToWorld = useCallback((sx: number, sy: number) => {
    const t = transformRef.current;
    return {
      x: (sx - t.x) / t.k,
      y: (sy - t.y) / t.k,
    };
  }, []);

  // Hit-test topmost node under world cursor
  const findNodeAt = useCallback((wx: number, wy: number): SimNode | null => {
    const nodes = simNodesRef.current;
    const hitPad = 4 / Math.max(0.4, transformRef.current.k);
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const dx = wx - n.x;
      const dy = wy - n.y;
      const r = n.radius + hitPad;
      if (dx * dx + dy * dy <= r * r) {
        return n;
      }
    }
    return null;
  }, []);

  // 60 FPS Canvas Rendering Loop
  useEffect(() => {
    let rafId = 0;

    const render = (now: number) => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const { width, height, dpr } = viewportRef.current;
          const t = transformRef.current;
          const nodes = simNodesRef.current;
          const links = simLinksRef.current;
          const adj = adjacencyRef.current;
          const hovered = hoveredIdRef.current;
          const tagFilter = highlightedTagIdRef.current;
          const activeId = activeNodeIdRef.current;
          const disp = displayRef.current;
          const nodeColors = nodeColorsRef.current;
          const notif = notificationsRef.current;
          const currentClustering = clusteringRef.current;
          const themeColors = canvasThemeRef.current;

          ctx.save();
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

          // Theme-aware background fill
          ctx.fillStyle = themeColors.canvasBg;
          ctx.fillRect(0, 0, width, height);

          // Subtle background dot grid
          const gridStep = 40 * t.k;
          if (gridStep >= 14) {
            ctx.fillStyle = themeColors.isLight
              ? "rgba(100, 116, 139, 0.14)"
              : "rgba(148, 163, 184, 0.08)";
            const offsetX = ((t.x % gridStep) + gridStep) % gridStep;
            const offsetY = ((t.y % gridStep) + gridStep) % gridStep;
            for (let gx = offsetX; gx < width; gx += gridStep) {
              for (let gy = offsetY; gy < height; gy += gridStep) {
                ctx.fillRect(gx - 0.75, gy - 0.75, 1.5, 1.5);
              }
            }
          }

          ctx.translate(t.x, t.y);
          ctx.scale(t.k, t.k);

          const focusId = hovered ?? tagFilter;
          const focusNeighbors = focusId ? adj.get(focusId) : null;
          const pulse = 0.5 + 0.5 * Math.sin(now * 0.0055);

          // 0. Draw Project Constellation Halos (behind edges & nodes)
          if (disp.showClusterHalos && modeRef.current === "global") {
            const simNodeById = new Map(nodes.map((n) => [n.id, n]));
            for (const cluster of currentClustering.clusters) {
              if (!cluster.isProjectCluster) continue;
              const members = cluster.memberIds
                .map((id) => simNodeById.get(id))
                .filter((n): n is SimNode => Boolean(n));
              if (members.length < 2) continue;

              let cx = 0;
              let cy = 0;
              for (const m of members) {
                cx += m.x;
                cy += m.y;
              }
              cx /= members.length;
              cy /= members.length;

              let maxR = 44;
              for (const m of members) {
                const d = Math.hypot(m.x - cx, m.y - cy) + m.radius + 22;
                if (d > maxR) maxR = d;
              }

              const clusterColor = cluster.isProjectCluster
                ? (nodeColors.project ?? cluster.color)
                : cluster.color;

              ctx.save();
              const haloAlpha = focusId ? 0.35 : 0.9;
              ctx.globalAlpha = haloAlpha;

              const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy, maxR);
              grad.addColorStop(0, hexToRgba(clusterColor, themeColors.isLight ? 0.11 : 0.09));
              grad.addColorStop(1, hexToRgba(clusterColor, 0));
              ctx.fillStyle = grad;
              ctx.beginPath();
              ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
              ctx.fill();

              ctx.strokeStyle = hexToRgba(clusterColor, themeColors.isLight ? 0.28 : 0.22);
              ctx.lineWidth = 1.0 / Math.max(0.75, Math.sqrt(t.k));
              ctx.setLineDash([4 / t.k, 4 / t.k]);
              ctx.beginPath();
              ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
              ctx.stroke();
              ctx.setLineDash([]);

              // Faint project constellation header
              const headerSize = Math.max(9, Math.min(12, 10.5 / Math.sqrt(Math.max(0.55, t.k))));
              ctx.font = `600 ${headerSize.toFixed(1)}px Inter, ui-sans-serif, system-ui, sans-serif`;
              ctx.textAlign = "center";
              ctx.textBaseline = "bottom";
              ctx.fillStyle = hexToRgba(clusterColor, themeColors.isLight ? 0.85 : 0.72);
              ctx.fillText(cluster.label.toUpperCase(), cx, cy - maxR - 4 / t.k);

              ctx.restore();
            }
          }

          // 1. Draw Edges
          const baseLineWidth = (1.1 * disp.linkThickness) / Math.max(0.65, Math.sqrt(t.k));

          for (const link of links) {
            const s = resolveSimEndpoint(link.source);
            const target = resolveSimEndpoint(link.target);
            if (!s || !target) continue;

            const sid = s.id;
            const tid = target.id;
            const isIncident =
              focusId !== null && (sid === focusId || tid === focusId);

            const edgeAlpha = focusId
              ? isIncident
                ? 0.92
                : 0.15
              : link.data.is_tag_edge
                ? 0.25
                : link.data.is_resolved
                  ? 0.42
                  : 0.35;

            ctx.save();
            ctx.globalAlpha = edgeAlpha;
            ctx.lineWidth = isIncident ? baseLineWidth * 1.65 : baseLineWidth;

            if (!link.data.is_resolved) {
              ctx.setLineDash([4 / t.k, 4 / t.k]);
              ctx.strokeStyle = isIncident
                ? themeColors.canvasUnresolvedText
                : themeColors.canvasUnresolvedText.startsWith("#")
                  ? hexToRgba(themeColors.canvasUnresolvedText, 0.55)
                  : themeColors.canvasUnresolvedText;
            } else if (link.data.is_tag_edge) {
              ctx.setLineDash([2 / t.k, 3 / t.k]);
              ctx.strokeStyle = isIncident
                ? themeColors.canvasLabel
                : themeColors.canvasEdge;
            } else if (isIncident) {
              ctx.strokeStyle = themeColors.accent;
            } else {
              ctx.strokeStyle = themeColors.canvasEdge;
            }

            ctx.beginPath();
            ctx.moveTo(s.x, s.y);
            ctx.lineTo(target.x, target.y);
            ctx.stroke();

            // Optional Directional Arrowhead
            if (disp.showArrows && !link.data.is_tag_edge) {
              const dx = target.x - s.x;
              const dy = target.y - s.y;
              const dist = Math.hypot(dx, dy);
              if (dist > target.radius + s.radius + 6) {
                const ux = dx / dist;
                const uy = dy / dist;
                const arrowTipX = target.x - ux * (target.radius + 2.5);
                const arrowTipY = target.y - uy * (target.radius + 2.5);
                const arrowLen = 6.5 / Math.max(0.7, Math.sqrt(t.k));
                const arrowWidth = 3.2 / Math.max(0.7, Math.sqrt(t.k));
                ctx.setLineDash([]);
                ctx.fillStyle = ctx.strokeStyle;
                ctx.beginPath();
                ctx.moveTo(arrowTipX, arrowTipY);
                ctx.lineTo(
                  arrowTipX - ux * arrowLen - uy * arrowWidth,
                  arrowTipY - uy * arrowLen + ux * arrowWidth
                );
                ctx.lineTo(
                  arrowTipX - ux * arrowLen + uy * arrowWidth,
                  arrowTipY - uy * arrowLen - ux * arrowWidth
                );
                ctx.closePath();
                ctx.fill();
              }
            }
            ctx.restore();
          }

          // 2. Draw Nodes + AI Activity Rings + Labels
          for (const node of nodes) {
            const isHovered = hovered === node.id;
            const isFocus = focusId === node.id;
            const isNeighbor = focusNeighbors?.has(node.id) ?? false;
            const isHighlighted = !focusId || isFocus || isNeighbor;
            const isActive = activeId !== null && node.id === activeId;
            const nodeAlpha = isHighlighted ? 1.0 : 0.15;
            const color = getNodeColor(node.data, nodeColors);

            ctx.save();
            ctx.globalAlpha = nodeAlpha;

            // Core node soft radial glow
            if (node.data.node_type === "core" && !node.data.is_unresolved && !node.data.is_tag_node) {
              const glowRadius = node.radius * 2.5;
              const grad = ctx.createRadialGradient(
                node.x,
                node.y,
                node.radius * 0.4,
                node.x,
                node.y,
                glowRadius
              );
              grad.addColorStop(0, hexToRgba(color, 0.36));
              grad.addColorStop(1, hexToRgba(color, 0));
              ctx.fillStyle = grad;
              ctx.beginPath();
              ctx.arc(node.x, node.y, glowRadius, 0, Math.PI * 2);
              ctx.fill();
            }

            // 24h AI-modified luminous double-border halo (respects NotificationSettings)
            if (notif.show_ai_modified_indicators && node.data.modified_recently_by_agent) {
              ctx.save();
              ctx.strokeStyle = "rgba(56, 189, 248, 0.72)";
              ctx.lineWidth = 1.4 / Math.max(0.75, Math.sqrt(t.k));
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.radius + 4.2, 0, Math.PI * 2);
              ctx.stroke();

              ctx.strokeStyle = "rgba(16, 185, 129, 0.55)";
              ctx.lineWidth = 1.0 / Math.max(0.75, Math.sqrt(t.k));
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.radius + 7.0, 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
            }

            // Pending Agent Inbox pulsing ring (respects NotificationSettings)
            if (notif.show_inbox_pulse_ring && node.data.has_pending_inbox) {
              ctx.save();
              const ringRadius = node.radius + 4.5 + pulse * 5.5;
              ctx.strokeStyle = pulse > 0.5 ? "#fb7185" : "#f59e0b";
              ctx.globalAlpha = nodeAlpha * (0.45 + 0.55 * (1 - pulse * 0.5));
              ctx.lineWidth = 2.0 / Math.max(0.75, Math.sqrt(t.k));
              ctx.beginPath();
              ctx.arc(node.x, node.y, ringRadius, 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
            }

            // Active node selection ring
            if (isActive) {
              ctx.save();
              ctx.strokeStyle = themeColors.canvasHoverRim;
              ctx.lineWidth = 1.8 / Math.max(0.75, Math.sqrt(t.k));
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.radius + 2.8, 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
            }

            // Node body
            if (node.data.is_unresolved) {
              ctx.fillStyle = themeColors.canvasUnresolvedFill;
              ctx.strokeStyle = UNRESOLVED_STROKE;
              ctx.lineWidth = 1.3 / Math.max(0.75, Math.sqrt(t.k));
              ctx.setLineDash([3 / t.k, 2.5 / t.k]);
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
              ctx.setLineDash([]);
            } else if (node.data.is_tag_node) {
              ctx.fillStyle =
                tagFilter === node.id ? TAG_COLOR : themeColors.canvasTagFill;
              ctx.strokeStyle = TAG_COLOR;
              ctx.lineWidth = 1.4 / Math.max(0.75, Math.sqrt(t.k));
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            } else {
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
              ctx.fill();

              // Crisp outer rim on hover or locked node
              if (isHovered || !node.data.agent_writable) {
                ctx.strokeStyle = isHovered
                  ? themeColors.canvasHoverRim
                  : "rgba(245, 158, 11, 0.85)";
                ctx.lineWidth = (isHovered ? 2.0 : 1.2) / Math.max(0.75, Math.sqrt(t.k));
                ctx.stroke();
              }
            }

            // Dynamic Text Fade
            const alwaysShowLabel =
              isHovered ||
              isFocus ||
              isActive ||
              node.data.node_type === "core" ||
              (focusId !== null && isNeighbor);

            let labelAlpha = 0;
            if (alwaysShowLabel) {
              labelAlpha = 1;
            } else if (t.k >= disp.textFadeThreshold) {
              const ramp = Math.min(1, (t.k - disp.textFadeThreshold) / 0.45 + 0.35);
              labelAlpha = ramp;
            }

            if (labelAlpha > 0.04) {
              const fontSize = Math.max(9, Math.min(13, 11 / Math.sqrt(Math.max(0.5, t.k))));
              ctx.font = `${node.data.node_type === "core" || isHovered ? "600 " : "500 "}${fontSize.toFixed(1)}px Inter, ui-sans-serif, system-ui, sans-serif`;
              ctx.textAlign = "center";
              ctx.textBaseline = "top";

              const labelText = node.data.label;
              const textY = node.y + node.radius + 4 / Math.max(0.75, Math.sqrt(t.k));

              ctx.globalAlpha = nodeAlpha * labelAlpha;
              // Soft halo behind label for crisp readability
              ctx.lineWidth = 3 / Math.max(0.75, Math.sqrt(t.k));
              ctx.strokeStyle = themeColors.canvasBg.startsWith("#")
                ? hexToRgba(themeColors.canvasBg, 0.92)
                : themeColors.isLight
                  ? "rgba(241, 245, 249, 0.92)"
                  : "rgba(11, 13, 19, 0.92)";
              ctx.strokeText(labelText, node.x, textY);

              ctx.fillStyle = node.data.is_unresolved
                ? themeColors.canvasUnresolvedText
                : node.data.is_tag_node
                  ? TAG_COLOR
                  : isHovered || isActive
                    ? themeColors.canvasHoverRim
                    : themeColors.canvasLabel;
              ctx.fillText(labelText, node.x, textY);
            }

            ctx.restore();
          }

          ctx.restore();
        }
      }
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Mouse & Wheel handlers
  const handleWheel = useCallback((e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const t = transformRef.current;
    const zoomFactor = Math.exp(-e.deltaY * 0.0014);
    const nextK = Math.min(4.5, Math.max(0.18, t.k * zoomFactor));
    const scaleRatio = nextK / t.k;

    transformRef.current = {
      x: sx - (sx - t.x) * scaleRatio,
      y: sy - (sy - t.y) * scaleRatio,
      k: nextK,
    };
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.setPointerCapture(e.pointerId);

      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = screenToWorld(sx, sy);
      const hit = findNodeAt(world.x, world.y);

      if (hit) {
        pointerStateRef.current = {
          mode: "drag",
          dragNode: hit,
          dragActivated: false,
          startX: sx,
          startY: sy,
          lastX: sx,
          lastY: sy,
          movedDistance: 0,
        };
      } else {
        pointerStateRef.current = {
          mode: "pan",
          dragNode: null,
          dragActivated: false,
          startX: sx,
          startY: sy,
          lastX: sx,
          lastY: sy,
          movedDistance: 0,
        };
      }
    },
    [findNodeAt, screenToWorld]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const p = pointerStateRef.current;

      if (p.mode === "drag" && p.dragNode) {
        const dx = sx - p.lastX;
        const dy = sy - p.lastY;
        p.movedDistance += Math.hypot(dx, dy);
        p.lastX = sx;
        p.lastY = sy;

        const world = screenToWorld(sx, sy);
        if (!p.dragActivated && p.movedDistance >= 4) {
          p.dragActivated = true;
          p.dragNode.fx = world.x;
          p.dragNode.fy = world.y;
          simRef.current?.alphaTarget(0.15).restart();
        } else if (p.dragActivated) {
          p.dragNode.fx = world.x;
          p.dragNode.fy = world.y;
        }
        return;
      }

      if (p.mode === "pan") {
        const dx = sx - p.lastX;
        const dy = sy - p.lastY;
        p.movedDistance += Math.hypot(dx, dy);
        p.lastX = sx;
        p.lastY = sy;
        transformRef.current.x += dx;
        transformRef.current.y += dy;
        return;
      }

      // Hover hit-testing
      const world = screenToWorld(sx, sy);
      const hit = findNodeAt(world.x, world.y);
      const nextHover = hit ? hit.id : null;
      if (nextHover !== hoveredIdRef.current) {
        setHoveredId(nextHover);
      }
    },
    [findNodeAt, screenToWorld]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (canvas && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }

      const p = pointerStateRef.current;
      const wasPanClick = p.movedDistance < 5;

      if (p.mode === "drag" && p.dragNode) {
        const clickedNode = p.dragNode;
        if (p.dragActivated) {
          clickedNode.fx = null;
          clickedNode.fy = null;
          const sim = simRef.current;
          if (sim) {
            sim.alphaTarget(0);
            if (sim.alpha() > 0.12) {
              sim.alpha(0.12);
            }
          }
        } else {
          if (clickedNode.data.is_tag_node) {
            // Virtual tag node guard: toggle tag highlight filter, NEVER open as file
            setHighlightedTagId((prev) =>
              prev === clickedNode.id ? null : clickedNode.id
            );
            setStatusNotice(`Filtered by tag ${clickedNode.data.label}`);
          } else if (clickedNode.data.is_unresolved) {
            // Unresolved ghost node guard: highlight connected neighbors without opening non-existent file
            setHighlightedTagId((prev) =>
              prev === clickedNode.id ? null : clickedNode.id
            );
            setStatusNotice(
              `Unresolved link "${clickedNode.data.label}" — create it from Backlinks`
            );
          } else {
            setStatusNotice(null);
            onSelectNode(clickedNode.id, e.shiftKey);
          }
        }
      } else if (p.mode === "pan" && wasPanClick) {
        // Clicking empty space clears tag highlight
        if (highlightedTagIdRef.current) {
          setHighlightedTagId(null);
          setStatusNotice(null);
        }
      }

      pointerStateRef.current = {
        mode: "none",
        dragNode: null,
        dragActivated: false,
        startX: 0,
        startY: 0,
        lastX: 0,
        lastY: 0,
        movedDistance: 0,
      };
    },
    [onSelectNode]
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (canvas && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }

      const p = pointerStateRef.current;
      if (p.mode === "drag" && p.dragNode && p.dragActivated) {
        p.dragNode.fx = null;
        p.dragNode.fy = null;
        const sim = simRef.current;
        if (sim) {
          sim.alphaTarget(0);
          if (sim.alpha() > 0.12) {
            sim.alpha(0.12);
          }
        }
      }

      pointerStateRef.current = {
        mode: "none",
        dragNode: null,
        dragActivated: false,
        startX: 0,
        startY: 0,
        lastX: 0,
        lastY: 0,
        movedDistance: 0,
      };
    },
    []
  );

  const handlePointerLeave = useCallback(() => {
    if (pointerStateRef.current.mode === "none") {
      setHoveredId(null);
    }
  }, []);

  const hoveredNodeData = useMemo(() => {
    if (!hoveredId) return null;
    return filteredData.nodes.find((n) => n.id === hoveredId) ?? null;
  }, [filteredData.nodes, hoveredId]);

  const toggleNodeType = (type: NodeType) => {
    setFilters((prev) => ({
      ...prev,
      types: { ...prev.types, [type]: !prev.types[type] },
    }));
  };

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-hidden bg-[var(--bg-primary)] select-none"
    >
      <canvas
        ref={canvasRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        className={`block h-full w-full touch-none ${
          hoveredId
            ? "cursor-pointer"
            : pointerStateRef.current.mode === "pan"
              ? "cursor-grabbing"
              : "cursor-grab"
        }`}
      />

      {/* Empty local mode prompt */}
      {mode === "local" && !activeNodeId && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center">
          <div className="rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface-90)] px-4 py-3 text-xs text-[color:var(--text-muted)]">
            Select a note to inspect its local graph neighborhood.
          </div>
        </div>
      )}

      {/* Top-Left Status & Local Depth Pill */}
      <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface-90)] px-2.5 py-1.5 text-xs text-[color:var(--text-secondary)] backdrop-blur">
          <span className="font-medium text-[color:var(--text-primary)]">
            {mode === "global" ? "Global Graph" : "Local Graph"}
          </span>
          <span className="text-[color:var(--text-muted)]">•</span>
          <span className="text-[color:var(--text-muted)]">
            {filteredData.nodes.length} nodes, {filteredData.edges.length} links
          </span>
          {mode === "local" && (
            <>
              <span className="text-[color:var(--text-muted)]">•</span>
              <label className="flex items-center gap-1.5 text-[color:var(--text-secondary)]">
                <span className="text-[11px] text-[color:var(--text-muted)]">Depth: {localDepth}</span>
                <input
                  type="range"
                  min={1}
                  max={3}
                  step={1}
                  value={localDepth}
                  onChange={(e) => setLocalDepth(Number(e.target.value))}
                  className="h-1 w-14 accent-amber-500"
                />
              </label>
            </>
          )}
          {loading && (
            <span className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-amber-400" />
          )}
        </div>

        {highlightedTagId && statusNotice && (
          <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-amber-500/40 bg-[var(--bg-surface-95)] px-2.5 py-1 text-xs text-amber-300 shadow">
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => {
                setHighlightedTagId(null);
                setStatusNotice(null);
              }}
              className="rounded p-0.5 text-[color:var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
              title="Clear highlight"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {error && (
          <div className="pointer-events-auto rounded-lg border border-rose-500/50 bg-[var(--bg-surface-95)] px-2.5 py-1.5 text-xs text-rose-300">
            Failed to load graph: {error}
          </div>
        )}
      </div>

      {/* Bottom-Left Hover Inspector & Interaction Hint */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-col gap-1.5">
        {hoveredNodeData && (
          <div className="rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface-95)] px-3 py-2 text-xs shadow-lg backdrop-blur">
            <div className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{
                  backgroundColor: getNodeColor(
                    hoveredNodeData,
                    appearance.graph_node_colors
                  ),
                }}
              />
              <span className="font-semibold text-[color:var(--text-primary)]">
                {hoveredNodeData.label}
              </span>
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-[color:var(--text-muted)]">
                {hoveredNodeData.is_tag_node
                  ? "tag"
                  : hoveredNodeData.is_unresolved
                    ? "unresolved"
                    : hoveredNodeData.node_type}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[color:var(--text-muted)]">
              <span>
                Links: {hoveredNodeData.in_degree + hoveredNodeData.out_degree}
              </span>
              {hoveredNodeData.has_pending_inbox && (
                <span className="text-amber-400">Pending Inbox Proposal</span>
              )}
              {notifications.show_ai_modified_indicators &&
                hoveredNodeData.modified_recently_by_agent && (
                  <span className="text-cyan-400">AI edited (24h)</span>
                )}
              {!hoveredNodeData.agent_writable && !hoveredNodeData.is_tag_node && (
                <span className="text-amber-300">Protected</span>
              )}
            </div>
          </div>
        )}
        <div className="rounded border border-[color:var(--border-subtle)] bg-[var(--bg-surface-90)] px-2 py-1 text-[10px] text-[color:var(--text-muted)]">
          Click: Open · Shift+Click: Split Pane · Scroll: Zoom · Drag: Move
        </div>
      </div>

      {/* Top-Right Collapsible Graph Control Overlay */}
      <div className="absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleResetView}
            title="Reset View"
            className="flex items-center gap-1 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--bg-surface-90)] px-2.5 py-1.5 text-xs font-medium text-[color:var(--text-secondary)] backdrop-blur transition hover:border-[color:var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset View</span>
          </button>
          <button
            type="button"
            onClick={() => setOverlayOpen((v) => !v)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium backdrop-blur transition ${
              overlayOpen
                ? "border-amber-500/60 bg-[var(--bg-elevated)] text-amber-300"
                : "border-[color:var(--border-subtle)] bg-[var(--bg-surface-90)] text-[color:var(--text-secondary)] hover:border-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Graph Controls</span>
          </button>
        </div>

        {overlayOpen && (
          <div className="w-72 rounded-xl border border-[color:var(--border-subtle)] bg-[var(--bg-surface-95)] p-3 text-xs text-[color:var(--text-primary)] shadow-2xl backdrop-blur-md">
            {/* Tabs */}
            <div className="mb-3 grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-primary)] p-1">
              <button
                type="button"
                onClick={() => setActiveTab("filters")}
                className={`flex items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium transition ${
                  activeTab === "filters"
                    ? "bg-[var(--bg-elevated)] text-amber-400"
                    : "text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                }`}
              >
                <Filter className="h-3 w-3" />
                <span>Filters</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("display")}
                className={`flex items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium transition ${
                  activeTab === "display"
                    ? "bg-[var(--bg-elevated)] text-amber-400"
                    : "text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                }`}
              >
                <Sparkles className="h-3 w-3" />
                <span>Display</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("forces")}
                className={`flex items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium transition ${
                  activeTab === "forces"
                    ? "bg-[var(--bg-elevated)] text-amber-400"
                    : "text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                }`}
              >
                <Zap className="h-3 w-3" />
                <span>Forces</span>
              </button>
            </div>

            {activeTab === "filters" && (
              <div className="space-y-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[color:var(--text-muted)]" />
                  <input
                    type="text"
                    value={filters.search}
                    onChange={(e) =>
                      setFilters((prev) => ({ ...prev, search: e.target.value }))
                    }
                    placeholder="Filter nodes or #tags..."
                    className="w-full rounded-md border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] py-1.5 pl-8 pr-7 text-xs text-[color:var(--text-primary)] placeholder:text-[color:var(--text-muted)] focus:border-amber-500/60 focus:outline-none"
                  />
                  {filters.search && (
                    <button
                      type="button"
                      onClick={() =>
                        setFilters((prev) => ({ ...prev, search: "" }))
                      }
                      className="absolute right-2 top-2 text-[color:var(--text-muted)] hover:text-[color:var(--text-secondary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--text-muted)]">
                    Node Types
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(Object.keys(NODE_TYPE_META) as NodeType[]).map((type) => {
                      const meta = NODE_TYPE_META[type];
                      const active = filters.types[type];
                      const typeColor =
                        appearance.graph_node_colors?.[type] ?? meta.color;
                      return (
                        <button
                          key={type}
                          type="button"
                          onClick={() => toggleNodeType(type)}
                          className={`flex items-center gap-2 rounded-md border px-2 py-1 text-left text-[11px] transition ${
                            active
                              ? "border-[color:var(--border-subtle)] bg-[var(--bg-elevated)] text-[color:var(--text-primary)]"
                              : "border-transparent bg-[var(--bg-primary-60)] text-[color:var(--text-muted)]"
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: typeColor,
                              opacity: active ? 1 : 0.3,
                            }}
                          />
                          <span className="truncate">{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5 border-t border-[color:var(--border-subtle)] pt-2.5">
                  <label className="flex cursor-pointer items-center justify-between">
                    <span className="text-[color:var(--text-secondary)]">Show Orphans</span>
                    <input
                      type="checkbox"
                      checked={filters.showOrphans}
                      onChange={(e) =>
                        setFilters((prev) => ({
                          ...prev,
                          showOrphans: e.target.checked,
                        }))
                      }
                      className="accent-amber-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between">
                    <span className="text-[color:var(--text-secondary)]">Show Unresolved</span>
                    <input
                      type="checkbox"
                      checked={filters.showUnresolved}
                      onChange={(e) =>
                        setFilters((prev) => ({
                          ...prev,
                          showUnresolved: e.target.checked,
                        }))
                      }
                      className="accent-amber-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between">
                    <span className="text-[color:var(--text-secondary)]">Show Tags</span>
                    <input
                      type="checkbox"
                      checked={filters.showTags}
                      onChange={(e) =>
                        setFilters((prev) => ({
                          ...prev,
                          showTags: e.target.checked,
                        }))
                      }
                      className="accent-amber-500"
                    />
                  </label>
                </div>
              </div>
            )}

            {activeTab === "display" && (
              <div className="space-y-3">
                <label className="flex cursor-pointer items-center justify-between">
                  <span className="text-[color:var(--text-secondary)]">Arrows</span>
                  <input
                    type="checkbox"
                    checked={display.showArrows}
                    onChange={(e) =>
                      setDisplay((prev) => ({
                        ...prev,
                        showArrows: e.target.checked,
                      }))
                    }
                    className="accent-amber-500"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between">
                  <span className="text-[color:var(--text-secondary)]">Cluster halos</span>
                  <input
                    type="checkbox"
                    checked={display.showClusterHalos}
                    onChange={(e) =>
                      setDisplay((prev) => ({
                        ...prev,
                        showClusterHalos: e.target.checked,
                      }))
                    }
                    className="accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Text fade threshold</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {display.textFadeThreshold.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={2.2}
                    step={0.05}
                    value={display.textFadeThreshold}
                    onChange={(e) =>
                      setDisplay((prev) => ({
                        ...prev,
                        textFadeThreshold: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Node size</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {display.nodeSize.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    value={display.nodeSize}
                    onChange={(e) =>
                      setDisplay((prev) => ({
                        ...prev,
                        nodeSize: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Link thickness</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {display.linkThickness.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={2.5}
                    step={0.05}
                    value={display.linkThickness}
                    onChange={(e) =>
                      setDisplay((prev) => ({
                        ...prev,
                        linkThickness: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>
              </div>
            )}

            {activeTab === "forces" && (
              <div className="space-y-3">
                {mode === "local" && (
                  <label className="block space-y-1 border-b border-[color:var(--border-subtle)] pb-2.5">
                    <div className="flex justify-between text-[11px]">
                      <span className="flex items-center gap-1 text-[color:var(--text-secondary)]">
                        <Compass className="h-3 w-3 text-amber-400" />
                        Neighborhood depth
                      </span>
                      <span className="font-mono text-[color:var(--text-muted)]">
                        {localDepth} {localDepth === 1 ? "hop" : "hops"}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={3}
                      step={1}
                      value={localDepth}
                      onChange={(e) => setLocalDepth(Number(e.target.value))}
                      className="w-full accent-amber-500"
                    />
                  </label>
                )}

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Center force</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {forces.centerForce.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.01}
                    max={0.6}
                    step={0.01}
                    value={forces.centerForce}
                    onChange={(e) =>
                      setForces((prev) => ({
                        ...prev,
                        centerForce: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Repel force</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {Math.round(forces.repelForce)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={40}
                    max={800}
                    step={10}
                    value={forces.repelForce}
                    onChange={(e) =>
                      setForces((prev) => ({
                        ...prev,
                        repelForce: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Link force</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {forces.linkForce.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={1.5}
                    step={0.05}
                    value={forces.linkForce}
                    onChange={(e) =>
                      setForces((prev) => ({
                        ...prev,
                        linkForce: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Cluster force</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {forces.clusterForce.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={forces.clusterForce}
                    onChange={(e) =>
                      setForces((prev) => ({
                        ...prev,
                        clusterForce: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[color:var(--text-secondary)]">Link distance</span>
                    <span className="font-mono text-[color:var(--text-muted)]">
                      {Math.round(forces.linkDistance)}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={220}
                    step={5}
                    value={forces.linkDistance}
                    onChange={(e) =>
                      setForces((prev) => ({
                        ...prev,
                        linkDistance: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => setForces(DEFAULT_FORCES)}
                  className="w-full rounded-md border border-[color:var(--border-subtle)] bg-[var(--bg-primary)] py-1 text-[11px] text-[color:var(--text-muted)] transition hover:bg-[var(--bg-elevated)] hover:text-[color:var(--text-primary)]"
                >
                  Reset Force Defaults
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default ForceGraphCanvas;
