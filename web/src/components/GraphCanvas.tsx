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
  controlsTarget,
  fitPaddingPx,
  fitTransform2D,
  focusCameraPosition,
  hasOrbitControlEvents,
  isAutoRotateActive,
  isLayoutSettled,
  isOrbitControlsLike,
  layoutDiagonal,
  scaledCameraPosition,
  viewOffsetForSafeRect,
} from "./graphCanvas/camera.js";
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
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const onHoverNode = useCallback((nodeId: string | null): void => {
    setHoveredId((previous) => (previous === nodeId ? previous : nodeId));
  }, []);
  const focusId = hoveredId ?? selectedId;
  const focusNeighbourIds = useMemo(
    () => computeFocusNeighbourIds({ links: graphData.links, focusId }),
    [graphData, focusId],
  );
  // 2D labels follow hover live; 3D label sprites rebuild only on selection,
  // so their labelled set excludes the hovered node (it gets the tooltip).
  const labelledIds2D = useMemo(
    () => labelledNodeIds({ nodes: graphData.nodes, focusId }),
    [graphData, focusId],
  );
  const labelledIds3D = useMemo(
    () => labelledNodeIds({ nodes: graphData.nodes, focusId: selectedId }),
    [graphData, selectedId],
  );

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
    return true;
  }, [effectiveIs3D, width, height]);

  const zoomBy = useCallback(
    (factor: number): void => {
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

  // Fit the whole graph once per mode/first-data (fix a): fitting on a
  // fixed early timer caught the still-compact seeded cloud, so the force
  // layout then expanded around a camera sitting inside it. Instead watch
  // the layout spread and fit once it settles (bounded wait as a fallback).
  const hasNodes = graphData.nodes.length > 0;
  useEffect(() => {
    if (!hasNodes) {
      return;
    }
    let lastDiagonal: number | undefined;
    let stableSamples = 0;
    let elapsedMs = 0;
    const timer = setInterval(() => {
      const nodes = graphDataRef.current.nodes;
      if (nodes.length === 0) {
        return;
      }
      const diagonal = layoutDiagonal(nodes);
      if (lastDiagonal !== undefined && isLayoutSettled(lastDiagonal, diagonal)) {
        stableSamples += 1;
      } else {
        stableSamples = 0;
      }
      lastDiagonal = diagonal;
      elapsedMs += 250;
      // Wait for a genuinely settled layout (several stable samples, and at
      // least ~2.5 s in) so the fit frames the layout the user will see, not
      // the still-contracting seeded cloud; 8 s is the bounded fallback.
      if (((stableSamples >= 4 && elapsedMs >= 2500) || elapsedMs >= 8000) && fitGraph()) {
        clearInterval(timer);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [fitGraph, hasNodes]);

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
        labelledIds={labelledIds3D}
        fgRef={fg3Ref}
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
