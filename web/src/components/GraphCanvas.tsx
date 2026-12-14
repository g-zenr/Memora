import {
  Suspense,
  forwardRef,
  lazy,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MutableRefObject } from "react";
import type { ForceGraphMethods as ForceGraph2DMethods } from "react-force-graph-2d";
import type { ForceGraphMethods as ForceGraph3DMethods } from "react-force-graph-3d";
import { degreesByNodeId, visibleEdges, visibleNodes } from "../domain/graph.js";
import type { GraphNode, GraphPayload, NodePosition, ResolvedEdge } from "../domain/types.js";
import type { ViewState } from "../state/viewState.js";
import {
  AUTO_ROTATE_RESUME_DELAY_MS,
  applyViewOffsetToCamera,
  autoRotateResumeAt,
  canvasSafeInsets,
  controlsTarget,
  fitPaddingPx,
  fitTransform2D,
  focusCameraPosition,
  hasOrbitControlEvents,
  isAutoRotateActive,
  isLayoutSettled,
  isOrbitControlsLike,
  safeRect,
  scaledCameraPosition,
  viewOffsetForSafeRect,
} from "./graphCanvas/camera.js";
import { clusterDriftBounds } from "./graphCanvas/motion.js";
import type { DriftBounds } from "./graphCanvas/motion.js";
import {
  NODE_REL_SIZE_2D,
  focusNeighbourIds as computeFocusNeighbourIds,
  labelledNodeIds,
  mainClusterNodeIds,
  nodeRadius2D,
} from "./graphCanvas/graphData.js";
import type { ForceLink, ForceNode, GraphData } from "./graphCanvas/graphData.js";
import { reconcileForceData } from "./graphCanvas/graphData.js";
import { GraphErrorBoundary } from "./graphCanvas/GraphErrorBoundary.js";
import { useWindowSize } from "./graphCanvas/useWindowSize.js";
import { isWebGLAvailable } from "./graphCanvas/webgl.js";

export type { NodePosition } from "../domain/types.js";

export type GraphCanvasHandle = {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  focusNode: (nodeId: string) => void;
};

/**
 * On-demand test/debug view of the canvas, filled in by GraphCanvas and
 * read by App for window.memoraDebug. Both getters compute from live refs
 * at call time (never per frame, never via React state): screenPositions
 * maps each visible node id to its CSS-pixel position relative to the
 * canvas (2D view; empty in 3D), mainClusterIds lists the framed nodes
 * Fit uses.
 */
export type GraphCanvasDebugInfo = {
  screenPositions: () => Record<string, { x: number; y: number }>;
  mainClusterIds: () => string[];
};

export type GraphCanvasProps = {
  payload: GraphPayload;
  view: ViewState;
  selectedId: string | null;
  /** Ids matching the current search query; empty when there is no query. */
  matchIds: ReadonlySet<string>;
  hasQuery: boolean;
  /**
   * Live map of node id -> the actual node object handed to the force-graph
   * library. The library mutates x/y/z on those objects, so entries always
   * hold current positions. App reads this for window.memoraDebug.
   */
  positionsRef: MutableRefObject<Map<string, NodePosition>>;
  /** Optional sink for the on-demand debug view (see GraphCanvasDebugInfo). */
  debugRef?: MutableRefObject<GraphCanvasDebugInfo | null>;
  onSelectNode: (nodeId: string | null) => void;
  /**
   * Optional precomputed derivations from App (finding 10). App already
   * computes these for its counts/search; passing them avoids computing
   * degrees/visible nodes/edges twice. When omitted (e.g. direct renders)
   * GraphCanvas derives them itself from payload+view.
   */
  degrees?: ReadonlyMap<string, number>;
  visibleNodeList?: readonly GraphNode[];
  visibleEdgeList?: readonly ResolvedEdge[];
};

// Lazy renderers (finding 9): three.js + the 2D library are separate chunks,
// and only the mounted mode's chunk is fetched/parsed.
const GraphCanvas2D = lazy(() => import("./graphCanvas/GraphCanvas2D.js"));
const GraphCanvas3D = lazy(() => import("./graphCanvas/GraphCanvas3D.js"));

const EMPTY_CANVAS = <div className="graph-canvas" aria-hidden="true" />;
const RENDER_ERROR = (
  <div className="graph-render-error" data-testid="graph-render-error" role="alert">
    <p>The graph renderer is unavailable in this browser.</p>
    <p>Search and the controls below still work.</p>
  </div>
);

/**
 * Owns the force-graph canvas (2D or 3D depending on the toggle).
 *
 * Position preservation: node objects are reconciled by id (in a layout
 * effect, finding 4) into a ref-held map. The same object is handed to the
 * library on every poll/filter change, so when the library mutates x/y/z
 * the next render reuses those values — existing nodes never jump.
 *
 * Renderer failures (notably WebGL being unavailable, fix c) are caught by
 * an error boundary: 3D falls back to 2D, and a 2D failure shows a message;
 * the surrounding controls/search are outside the boundary and still work.
 */
export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  {
    payload,
    view,
    selectedId,
    matchIds,
    hasQuery,
    positionsRef,
    debugRef,
    onSelectNode,
    degrees,
    visibleNodeList,
    visibleEdgeList,
  },
  ref,
) {
  const { width, height } = useWindowSize();
  const fg2Ref = useRef<ForceGraph2DMethods<ForceNode, ForceLink> | undefined>(undefined);
  const fg3Ref = useRef<ForceGraph3DMethods<ForceNode, ForceLink> | undefined>(undefined);
  const nodeObjectsRef = useRef<Map<string, ForceNode>>(new Map());
  const [graphData, setGraphData] = useState<GraphData>({ nodes: [], links: [] });
  const graphDataRef = useRef<GraphData>(graphData);
  const [webglAvailable] = useState<boolean>(() => isWebGLAvailable());
  const effectiveIs3D = view.is3D && webglAvailable;
  // Auto-framing state, all in refs (the watcher interval below must never
  // cause per-frame React renders): once the user pans/zooms the camera is
  // theirs and auto-fit stops; programmatic fits are ignored as user input
  // for a short window; the drift bound is frozen once the layout settles
  // so it stops following (ratcheting with) the spreading positions.
  const userInteractedRef = useRef(false);
  const programmaticFitUntilRef = useRef(0);
  const hasFittedRef = useRef(false);
  const frozenDriftBoundsRef = useRef<DriftBounds | null>(null);
  const [frozenDriftBounds, setFrozenDriftBounds] = useState<DriftBounds | null>(null);
  const onCameraInteraction = useCallback((): void => {
    // The 2D library also fires onZoom for its own initial zoom-to-fit and
    // for our programmatic fit transitions; only a later, unprompted zoom
    // is the user taking the camera.
    if (!hasFittedRef.current || Date.now() < programmaticFitUntilRef.current) {
      return;
    }
    userInteractedRef.current = true;
  }, []);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const onHoverNode = useCallback((nodeId: string | null): void => {
    setHoveredId((previous) => (previous === nodeId ? previous : nodeId));
  }, []);
  const focusId = hoveredId ?? selectedId;
  const focusNeighbourIds = useMemo(
    () => computeFocusNeighbourIds({ links: graphData.links, focusId }),
    [graphData, focusId],
  );
  // 2D labels follow hover live (a handful of top-degree nodes plus focus).
  const labelledIds2D = useMemo(
    () => labelledNodeIds({ nodes: graphData.nodes, focusId }),
    [graphData, focusId],
  );

  // Debug view for window.memoraDebug: getters read live refs when called,
  // so they cost nothing per frame and never trigger a React render.
  useEffect(() => {
    if (debugRef === undefined) {
      return;
    }
    debugRef.current = {
      screenPositions: () => {
        const fg = effectiveIs3D ? undefined : fg2Ref.current;
        if (fg === undefined) {
          return {};
        }
        const out: Record<string, { x: number; y: number }> = {};
        for (const node of graphDataRef.current.nodes) {
          if (typeof node.id !== "string") {
            continue;
          }
          const screen = fg.graph2ScreenCoords(node.x ?? 0, node.y ?? 0);
          out[node.id] = { x: screen.x, y: screen.y };
        }
        return out;
      },
      mainClusterIds: () =>
        [...mainClusterNodeIds(graphDataRef.current)].sort((a, b) => a.localeCompare(b)),
    };
    return () => {
      debugRef.current = null;
    };
  }, [debugRef, effectiveIs3D]);

  const {
    showExplicit,
    showLexical,
    showSemantic,
    showWeak,
    showGhosts,
    orphansOnly,
    staleOnly,
    hideOrphans,
    motion,
    showArrows,
  } = view;

  // Reconciliation runs in a layout effect (finding 4): applying the
  // reconciled maps/objects only once the render commits, never inside
  // useMemo/render. graphData is state set here, so search/selection
  // re-renders (which do not change these inputs) never rebuild links.
  useLayoutEffect(() => {
    const resolvedDegrees = degrees ?? degreesByNodeId(payload);
    const resolvedVisible =
      visibleNodeList ??
      visibleNodes({
        payload,
        degrees: resolvedDegrees,
        options: { showGhosts, orphansOnly, staleOnly, hideOrphans },
      });
    const resolvedEdges =
      visibleEdgeList ??
      visibleEdges({
        payload,
        visibleNodeIds: new Set(resolvedVisible.map((node) => node.id)),
        enabledEdgeTypes: {
          explicit: showExplicit,
          lexical: showLexical,
          semantic: showSemantic,
          weak: showWeak,
        },
      });
    const reconciled = reconcileForceData({
      payloadNodes: payload.nodes,
      visibleNodes: resolvedVisible,
      visibleEdges: resolvedEdges,
      degrees: resolvedDegrees,
      existingNodes: nodeObjectsRef.current,
      existingPositions: positionsRef.current,
    });
    nodeObjectsRef.current = reconciled.nodeObjects;
    positionsRef.current = reconciled.positions;
    graphDataRef.current = reconciled.graphData;
    setGraphData(reconciled.graphData);
  }, [
    payload,
    degrees,
    visibleNodeList,
    visibleEdgeList,
    positionsRef,
    showExplicit,
    showLexical,
    showSemantic,
    showWeak,
    showGhosts,
    orphansOnly,
    staleOnly,
    hideOrphans,
  ]);

  // 3D camera moves use a zero transition on purpose: the installed
  // three-render-objects tween cancellation (tween.remove()) throws when a
  // new camera tween interrupts an active one, so animated camera moves can
  // raise an uncaught error. Instant moves never create a tween to cancel.
  const fitGraph = useCallback((): boolean => {
    // Frame the main connected cluster (largest component, periphery
    // trimmed): scattered outliers must not shrink it to a blob. Falls back
    // to every visible node when nothing is linked (orphans-only view).
    // Framing targets the safe rect (below the top bar, right of the filter
    // panel — see canvasSafeInsets), not the full canvas, so the cluster
    // never sits behind the chrome.
    const { nodes, links } = graphDataRef.current;
    const framedIds = mainClusterNodeIds({ nodes, links });
    const framedNodes = nodes.filter((node) => framedIds.has(node.id));
    if (framedNodes.length === 0) {
      return false;
    }
    const nodeFilter = (node: ForceNode): boolean =>
      framedIds.has(typeof node.id === "string" ? node.id : "");
    if (effectiveIs3D) {
      const fg = fg3Ref.current;
      if (fg === undefined) {
        return false;
      }
      applyViewOffsetToCamera(fg.camera(), viewOffsetForSafeRect({ width, height }));
      fg.zoomToFit(0, fitPaddingPx({ width, height }), nodeFilter);
      hasFittedRef.current = true;
      programmaticFitUntilRef.current = Date.now() + 1000;
      return true;
    }
    const fg2 = fg2Ref.current;
    if (fg2 === undefined) {
      return false;
    }
    const transform = fitTransform2D({
      nodes: framedNodes.map((node) => ({
        x: node.x,
        y: node.y,
        r: nodeRadius2D({ val: node.val, nodeRelSize: NODE_REL_SIZE_2D }),
      })),
      width,
      height,
    });
    if (transform === null) {
      return false;
    }
    fg2.centerAt(transform.center.x, transform.center.y, 600);
    fg2.zoom(transform.zoom, 600);
    hasFittedRef.current = true;
    // 600 ms transition plus margin: zoom events from this move are not
    // user input.
    programmaticFitUntilRef.current = Date.now() + 1000;
    return true;
  }, [effectiveIs3D, width, height]);

  const zoomBy = useCallback(
    (factor: number): void => {
      userInteractedRef.current = true;
      if (effectiveIs3D) {
        const fg = fg3Ref.current;
        if (fg === undefined) {
          return;
        }
        const target = controlsTarget(fg.controls());
        const next = scaledCameraPosition({
          cameraPosition: fg.camera().position,
          target,
          factor,
        });
        if (next !== null) {
          fg.cameraPosition(next, target);
        }
        return;
      }
      const fg2 = fg2Ref.current;
      if (fg2 === undefined) {
        return;
      }
      const next = Math.min(8, Math.max(0.05, fg2.zoom() * factor));
      fg2.zoom(next, 400);
    },
    [effectiveIs3D],
  );

  const focusNode = useCallback(
    (nodeId: string): void => {
      const position = positionsRef.current.get(nodeId);
      if (position === undefined) {
        return;
      }
      // A search-driven camera move is the user taking the camera too.
      userInteractedRef.current = true;
      if (effectiveIs3D) {
        const fg = fg3Ref.current;
        if (fg === undefined) {
          return;
        }
        const target = controlsTarget(fg.controls());
        const lookAt: NodePosition = { x: position.x, y: position.y, z: position.z };
        fg.cameraPosition(
          focusCameraPosition({
            cameraPosition: fg.camera().position,
            target,
            nodePosition: lookAt,
          }),
          lookAt,
        );
        return;
      }
      const fg2 = fg2Ref.current;
      if (fg2 === undefined) {
        return;
      }
      fg2.centerAt(position.x, position.y, 600);
      fg2.zoom(Math.max(fg2.zoom(), 1.2), 600);
    },
    [positionsRef, effectiveIs3D],
  );

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => zoomBy(1.3),
      zoomOut: () => zoomBy(1 / 1.3),
      fit: () => {
        fitGraph();
      },
      focusNode,
    }),
    [zoomBy, fitGraph, focusNode],
  );

  // 3D auto-rotation follows the Motion toggle, pauses while the user is
  // interacting with the camera, and resumes a few seconds after they let go.
  useEffect(() => {
    if (!effectiveIs3D) {
      return;
    }
    const fg = fg3Ref.current;
    if (fg === undefined) {
      return;
    }
    const controls: unknown = fg.controls();
    if (!isOrbitControlsLike(controls)) {
      return;
    }
    controls.autoRotateSpeed = 0.7;
    let interacting = false;
    let resumeAt = 0;
    let timer: number | undefined;
    const apply = (): void => {
      controls.autoRotate = isAutoRotateActive({
        motion,
        interacting,
        resumeAt,
        now: Date.now(),
      });
    };
    apply();
    if (!hasOrbitControlEvents(controls)) {
      return;
    }
    const onStart = (): void => {
      interacting = true;
      userInteractedRef.current = true;
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      apply();
    };
    const onEnd = (): void => {
      interacting = false;
      resumeAt = autoRotateResumeAt(Date.now());
      timer = window.setTimeout(apply, AUTO_ROTATE_RESUME_DELAY_MS);
      apply();
    };
    controls.addEventListener("start", onStart);
    controls.addEventListener("end", onEnd);
    return () => {
      controls.removeEventListener("start", onStart);
      controls.removeEventListener("end", onEnd);
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      controls.autoRotate = false;
    };
  }, [effectiveIs3D, motion, graphData]);

  // Reheat the simulation when motion is switched back on: with the engine
  // stopped (cooldownTicks 0) a plain prop change may not restart it.
  useEffect(() => {
    if (!motion) {
      return;
    }
    if (effectiveIs3D) {
      fg3Ref.current?.d3ReheatSimulation();
    } else {
      fg2Ref.current?.d3ReheatSimulation();
    }
  }, [motion, effectiveIs3D]);

  // Framing watcher (refs only, no per-frame React renders): the single
  // early fit used to frame the still-spreading seeded cloud, and the
  // layout then expanded around that camera until nodes left the safe
  // rect (behind the top bar, off the bottom). Instead, while the user
  // has not taken the camera:
  //   - fit promptly once the spread settles for a few samples (as before),
  //   - re-fit whenever the framed cluster would leave the safe rect,
  //   - freeze the drift bound once the spread is stable over a long
  //     window (30 s fallback), so the bound stops following the spread;
  //     the renderers apply the frozen bound from that point on.
  const hasNodes = graphData.nodes.length > 0;
  useEffect(() => {
    if (!hasNodes) {
      return;
    }
    const SETTLE_WINDOW_MS = 8000;
    const FREEZE_FALLBACK_MS = 30000;
    let lastDiagonal: number | undefined;
    let stableSamples = 0;
    let elapsedMs = 0;
    const history: { at: number; diagonal: number; cx: number; cy: number }[] = [];
    const timer = setInterval(() => {
      const { nodes, links } = graphDataRef.current;
      if (nodes.length === 0) {
        return;
      }
      elapsedMs += 250;
      const framedIds = mainClusterNodeIds({ nodes, links });
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      let cx = 0;
      let cy = 0;
      let framedCount = 0;
      for (const node of nodes) {
        if (!framedIds.has(node.id)) {
          continue;
        }
        framedCount += 1;
        cx += node.x;
        cy += node.y;
        minX = Math.min(minX, node.x);
        maxX = Math.max(maxX, node.x);
        minY = Math.min(minY, node.y);
        maxY = Math.max(maxY, node.y);
      }
      if (framedCount === 0) {
        return;
      }
      cx /= framedCount;
      cy /= framedCount;
      const diagonal = Math.hypot(maxX - minX, maxY - minY);
      history.push({ at: elapsedMs, diagonal, cx, cy });
      for (;;) {
        const oldestSample = history[0];
        if (oldestSample === undefined || oldestSample.at >= elapsedMs - SETTLE_WINDOW_MS - 250) {
          break;
        }
        history.shift();
      }
      if (lastDiagonal !== undefined && isLayoutSettled(lastDiagonal, diagonal)) {
        stableSamples += 1;
      } else {
        stableSamples = 0;
      }
      lastDiagonal = diagonal;

      const mayAutoFit =
        !userInteractedRef.current && Date.now() >= programmaticFitUntilRef.current;
      let fittedNow = false;
      if (mayAutoFit && !effectiveIs3D) {
        const fg = fg2Ref.current;
        if (fg !== undefined) {
          const rect = safeRect({ width, height, insets: canvasSafeInsets({ width, height }) });
          let outside = false;
          for (const node of nodes) {
            if (!framedIds.has(node.id)) {
              continue;
            }
            const screen = fg.graph2ScreenCoords(node.x ?? 0, node.y ?? 0);
            if (
              screen.x < rect.x ||
              screen.x > rect.x + rect.width ||
              screen.y < rect.y ||
              screen.y > rect.y + rect.height
            ) {
              outside = true;
              break;
            }
          }
          if (outside) {
            fittedNow = fitGraph();
          }
        }
      }
      // Prompt first fit, as before: several stable samples and at least
      // ~2.5 s in, with an 8 s bounded fallback.
      if (
        !fittedNow &&
        mayAutoFit &&
        !hasFittedRef.current &&
        ((stableSamples >= 4 && elapsedMs >= 2500) || elapsedMs >= 8000)
      ) {
        fittedNow = fitGraph();
      }
      if (frozenDriftBoundsRef.current === null) {
        const oldest = history[0];
        const settledLong =
          oldest !== undefined &&
          elapsedMs - oldest.at >= SETTLE_WINDOW_MS &&
          diagonal > 0 &&
          Math.abs(diagonal - oldest.diagonal) / diagonal < 0.02 &&
          Math.hypot(cx - oldest.cx, cy - oldest.cy) <= Math.max(5, diagonal * 0.02);
        if (settledLong || elapsedMs >= FREEZE_FALLBACK_MS) {
          const bounds = clusterDriftBounds(graphDataRef.current);
          frozenDriftBoundsRef.current = bounds;
          setFrozenDriftBounds(bounds);
          if (!fittedNow && mayAutoFit) {
            fitGraph();
          }
        }
      }
    }, 250);
    return () => clearInterval(timer);
  }, [fitGraph, hasNodes, effectiveIs3D, width, height]);

  const renderer2D = (
    <Suspense fallback={EMPTY_CANVAS}>
      <GraphCanvas2D
        graphData={graphData}
        width={width}
        height={height}
        motion={motion}
        showArrows={showArrows}
        selectedId={selectedId}
        hasQuery={hasQuery}
        matchIds={matchIds}
        focusId={focusId}
        focusNeighbourIds={focusNeighbourIds}
        labelledIds={labelledIds2D}
        fgRef={fg2Ref}
        frozenDriftBounds={frozenDriftBounds}
        onCameraInteraction={onCameraInteraction}
        onSelectNode={onSelectNode}
        onHoverNode={onHoverNode}
      />
    </Suspense>
  );
  const renderer3D = (
    <Suspense fallback={EMPTY_CANVAS}>
      <GraphCanvas3D
        graphData={graphData}
        width={width}
        height={height}
        motion={motion}
        showArrows={showArrows}
        selectedId={selectedId}
        hasQuery={hasQuery}
        matchIds={matchIds}
        focusId={focusId}
        focusNeighbourIds={focusNeighbourIds}
        fgRef={fg3Ref}
        frozenDriftBounds={frozenDriftBounds}
        onSelectNode={onSelectNode}
        onHoverNode={onHoverNode}
      />
    </Suspense>
  );

  if (effectiveIs3D) {
    return (
      <div className="graph-canvas" aria-hidden="true">
        <GraphErrorBoundary
          key="3d"
          fallback={
            <GraphErrorBoundary key="2d-fallback" fallback={RENDER_ERROR}>
              {renderer2D}
            </GraphErrorBoundary>
          }
        >
          {renderer3D}
        </GraphErrorBoundary>
      </div>
    );
  }

  return (
    <div className="graph-canvas" aria-hidden="true">
      {view.is3D && !webglAvailable ? (
        <p className="webgl-fallback" data-testid="graph-webgl-fallback" role="status">
          3D is unavailable (WebGL is not available in this browser) — showing the graph in 2D.
          Controls still work.
        </p>
      ) : null}
      <GraphErrorBoundary key="2d" fallback={RENDER_ERROR}>
        {renderer2D}
      </GraphErrorBoundary>
    </div>
  );
});
