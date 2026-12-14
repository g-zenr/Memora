import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import ForceGraph3D from "react-force-graph-3d";
import type { ForceGraphMethods, LinkObject, NodeObject } from "react-force-graph-3d";
import {
  LINK_WIDTH_3D,
  NODE_REL_SIZE_3D,
  arrowColorFor,
  arrowLengthFor,
  endpointId,
  linkColorFor,
  nodeVal,
  resolveNodeColor,
} from "./graphData.js";
import type { ForceLink, ForceNode, GraphData } from "./graphData.js";
import { applyViewOffsetToCamera, viewOffsetForSafeRect } from "./camera.js";
import {
  CHARGE_STRENGTH,
  clusterDriftBounds,
  createDriftForce,
  engineSettingsForMotion,
  setChargeStrength,
} from "./motion.js";
import type { DriftBounds, DriftForce } from "./motion.js";
import { useCappedAnimation } from "./useCappedAnimation.js";

export type GraphCanvas3DProps = {
  graphData: GraphData;
  width: number;
  height: number;
  motion: boolean;
  showArrows: boolean;
  selectedId: string | null;
  hasQuery: boolean;
  matchIds: ReadonlySet<string>;
  focusId: string | null;
  focusNeighbourIds: ReadonlySet<string>;
  fgRef: MutableRefObject<ForceGraphMethods<ForceNode, ForceLink> | undefined>;
  /** Drift bound frozen at layout settle; null until then (bound follows data). */
  frozenDriftBounds: DriftBounds | null;
  onSelectNode: (nodeId: string | null) => void;
  onHoverNode: (nodeId: string | null) => void;
};

const NODE_REL_SIZE = NODE_REL_SIZE_3D;

/** Low sphere tessellation: cheap geometry, plenty at label-free sizes. */
const NODE_RESOLUTION_3D = 6;

/**
 * 3D renderer, deliberately plain and opt-in (lazy-loaded only when the
 * user enables 3D): default low-resolution spheres, plain GL lines
 * (link width 0, no cylinders), no halo/label sprites, no fog, no link
 * particles, and a device pixel ratio of 1 so integrated graphics are
 * not asked to shade more pixels than the CSS layout has. The drift
 * force keeps the layout alive forever in motion, and
 * useCappedAnimation steps the whole library (simulation tick + render)
 * at ~30 fps, stopping entirely while hidden or unfocused.
 */
export default function GraphCanvas3D({
  graphData,
  width,
  height,
  motion,
  showArrows,
  selectedId,
  hasQuery,
  matchIds,
  focusId,
  focusNeighbourIds,
  fgRef,
  frozenDriftBounds,
  onSelectNode,
  onHoverNode,
}: GraphCanvas3DProps) {
  useCappedAnimation(fgRef);

  const nodeColor = useCallback(
    (node: NodeObject<ForceNode>): string =>
      resolveNodeColor({ node, selectedId, hasQuery, matchIds, focusId, focusNeighbourIds }),
    [selectedId, hasQuery, matchIds, focusId, focusNeighbourIds],
  );
  const linkColor = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): string => {
      const highlighted =
        focusId !== null &&
        (endpointId(link.source) === focusId || endpointId(link.target) === focusId);
      return linkColorFor({
        type: link.type,
        hasFocus: focusId !== null,
        highlighted,
        normalAlpha: 0.4,
      });
    },
    [focusId],
  );
  const arrowLength = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): number =>
      arrowLengthFor({ showArrows, type: link.type, explicitLength: 6 }),
    [showArrows],
  );
  const arrowColor = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): string =>
      arrowColorFor({ showArrows, type: link.type }),
    [showArrows],
  );

  const onNodeClick = useCallback(
    (node: NodeObject<ForceNode>): void => {
      if (typeof node.id === "string") {
        onSelectNode(node.id);
      }
    },
    [onSelectNode],
  );
  const onNodeHover = useCallback(
    (node: NodeObject<ForceNode> | null): void => {
      onHoverNode(node !== null && typeof node.id === "string" ? node.id : null);
    },
    [onHoverNode],
  );
  const onBackgroundClick = useCallback((): void => {
    onSelectNode(null);
  }, [onSelectNode]);

  const driftForceRef = useRef<DriftForce | null>(null);

  // Bounded drift force: registered only while motion is on. The same force
  // instance is reused across polls (its tick counter must not reset); it is
  // re-initialised with the current nodes because the library may register
  // it before its simulation has seen any nodes.
  useEffect(() => {
    const fg = fgRef.current;
    if (fg === undefined) {
      return;
    }
    setChargeStrength(fg.d3Force("charge"), CHARGE_STRENGTH);
    if (!motion) {
      fg.d3Force("memoraDrift", null);
      return;
    }
    driftForceRef.current ??= createDriftForce();
    const force = driftForceRef.current;
    fg.d3Force("memoraDrift", force);
    force.setBounds?.(frozenDriftBounds ?? clusterDriftBounds(graphData));
    force.initialize?.(graphData.nodes);
    return () => {
      fg.d3Force("memoraDrift", null);
    };
  }, [fgRef, motion, graphData, frozenDriftBounds]);

  // Keep the framed cluster in the safe rect (below the top bar, right of
  // the filter panel) at every size: the view offset lives in the camera
  // frustum, so it holds while auto-rotating, panning and zooming.
  useEffect(() => {
    const fg = fgRef.current;
    if (fg !== undefined) {
      applyViewOffsetToCamera(fg.camera(), viewOffsetForSafeRect({ width, height }));
    }
  }, [fgRef, width, height, graphData]);

  // Pixel ratio 1: the library defaults to min(2, devicePixelRatio) at
  // init, which doubles fill work on hi-dpi laptop displays. Re-applied
  // on graph changes in case a resize path resets it.
  useEffect(() => {
    fgRef.current?.renderer().setPixelRatio(1);
  }, [fgRef, graphData]);

  const engine = engineSettingsForMotion(motion);

  return (
    <ForceGraph3D
      ref={fgRef}
      graphData={graphData}
      width={width}
      height={height}
      backgroundColor="rgba(0,0,0,0)"
      controlType="orbit"
      showNavInfo={false}
      rendererConfig={{ antialias: false }}
      nodeRelSize={NODE_REL_SIZE}
      nodeVal={nodeVal}
      nodeColor={nodeColor}
      nodeResolution={NODE_RESOLUTION_3D}
      nodeLabel={(node: NodeObject<ForceNode>): string =>
        typeof node.title === "string" ? node.title : ""
      }
      linkColor={linkColor}
      linkWidth={LINK_WIDTH_3D}
      linkOpacity={0.9}
      linkDirectionalArrowLength={arrowLength}
      linkDirectionalArrowRelPos={0.9}
      linkDirectionalArrowColor={arrowColor}
      enableNodeDrag
      warmupTicks={engine.warmupTicks}
      cooldownTicks={engine.cooldownTicks}
      cooldownTime={engine.cooldownTime}
      d3AlphaDecay={engine.d3AlphaDecay}
      d3VelocityDecay={0.45}
      onNodeClick={onNodeClick}
      onNodeHover={onNodeHover}
      onBackgroundClick={onBackgroundClick}
    />
  );
}
