import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { ForceGraphMethods, LinkObject, NodeObject } from "react-force-graph-2d";
import {
  NODE_REL_SIZE_2D,
  arrowColorFor,
  arrowLengthFor,
  endpointId,
  linkColorFor,
  linkLineDash,
  linkWidth2D,
  nodeRadius2D,
  nodeVal,
  placeLabels,
  resolveNodeColor,
  truncateLabel,
} from "./graphData.js";
import type { ForceLink, ForceNode, GraphData } from "./graphData.js";
import {
  CHARGE_STRENGTH,
  clusterDriftBounds,
  createDriftForce,
  engineSettingsForMotion,
  setChargeStrength,
} from "./motion.js";
import type { DriftBounds, DriftForce } from "./motion.js";
import { useCappedAnimation } from "./useCappedAnimation.js";

export type GraphCanvas2DProps = {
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
  labelledIds: ReadonlySet<string>;
  fgRef: MutableRefObject<ForceGraphMethods<ForceNode, ForceLink> | undefined>;
  /** Drift bound frozen at layout settle; null until then (bound follows data). */
  frozenDriftBounds: DriftBounds | null;
  /** Fired on every library zoom/pan event; the parent decides if it is user input. */
  onCameraInteraction: () => void;
  onSelectNode: (nodeId: string | null) => void;
  onHoverNode: (nodeId: string | null) => void;
};

const NODE_REL_SIZE = NODE_REL_SIZE_2D;

/**
 * Generous picking area for the library's shadow canvas: small nodes are
 * hard to grab (and their floating labels sit just outside the core), so
 * the hit disc is ~2.6x the drawn radius. Module-level for a stable prop.
 */
function paintNodePointerArea(
  node: NodeObject<ForceNode>,
  color: string,
  ctx: CanvasRenderingContext2D,
): void {
  const radius = Math.max(
    6,
    nodeRadius2D({ val: node.val ?? 1, nodeRelSize: NODE_REL_SIZE }) * 2.6,
  );
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(node.x ?? 0, node.y ?? 0, radius, 0, 2 * Math.PI, false);
  ctx.fill();
}

/**
 * 2D renderer, deliberately plain: the library draws filled circles and
 * thin lines; a screen-space overlay (onRenderFramePost) adds only the
 * few floating labels. No halos, no link particles. The drift force
 * keeps nodes moving forever while Motion is on, and useCappedAnimation
 * steps the whole library (simulation tick + redraw) at ~30 fps,
 * stopping entirely while the tab is hidden or unfocused.
 */
export default function GraphCanvas2D({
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
  labelledIds,
  fgRef,
  frozenDriftBounds,
  onCameraInteraction,
  onSelectNode,
  onHoverNode,
}: GraphCanvas2DProps) {
  useCappedAnimation(fgRef);

  const customNodeColor = useCallback(
    (node: NodeObject<ForceNode>): string =>
      resolveNodeColor({ node, selectedId, hasQuery, matchIds, focusId, focusNeighbourIds }),
    [selectedId, hasQuery, matchIds, focusId, focusNeighbourIds],
  );
  const customLinkColor = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): string => {
      const highlighted =
        focusId !== null &&
        (endpointId(link.source) === focusId || endpointId(link.target) === focusId);
      return linkColorFor({
        type: link.type,
        hasFocus: focusId !== null,
        highlighted,
        normalAlpha: 0.5,
      });
    },
    [focusId],
  );
  const arrowLength = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): number =>
      arrowLengthFor({ showArrows, type: link.type, explicitLength: 5 }),
    [showArrows],
  );
  const arrowColor = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): string =>
      arrowColorFor({ showArrows, type: link.type }),
    [showArrows],
  );

  // Labels in screen space, de-overlapped greedily (placeLabels): the
  // focus node first, then by degree, so top nodes close together no
  // longer print on top of each other. Text is drawn, never markup.
  // (nodeCanvasObject does not fire through this library's React wrapper,
  // so labels live in onRenderFramePost instead.)
  const drawFramePost = useCallback(
    (ctx: CanvasRenderingContext2D, globalScale: number): void => {
      const fg = fgRef.current;
      if (fg === undefined || globalScale <= 0) {
        return;
      }
      const centre = fg.screen2GraphCoords(width / 2, height / 2);
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const labelled = graphData.nodes
        .filter((node) => typeof node.id === "string" && labelledIds.has(node.id))
        .sort((a, b) => {
          const aFocus = a.id === focusId || a.id === selectedId ? 0 : 1;
          const bFocus = b.id === focusId || b.id === selectedId ? 0 : 1;
          return aFocus - bFocus || b.degree - a.degree || String(a.id).localeCompare(String(b.id));
        });
      if (labelled.length === 0) {
        return;
      }
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const labelHeight = 14;
      const items = labelled.map((node) => {
        const label = truncateLabel(node.title);
        const radiusPx =
          Math.max(1.2, nodeRadius2D({ val: node.val ?? 1, nodeRelSize: NODE_REL_SIZE })) *
          globalScale;
        const screenX = ((node.x ?? 0) - centre.x) * globalScale + width / 2 + radiusPx + 5;
        const screenY = ((node.y ?? 0) - centre.y) * globalScale + height / 2;
        return {
          id: String(node.id),
          node,
          label,
          x: screenX,
          y: screenY - labelHeight / 2,
          width: ctx.measureText(label).width,
          height: labelHeight,
        };
      });
      const placements = placeLabels({ items, viewportWidth: width, viewportHeight: height });
      for (const item of items) {
        const placement = placements.get(item.id);
        if (placement === undefined) {
          continue;
        }
        const node = item.node;
        const id = typeof node.id === "string" ? node.id : null;
        const dimmed =
          focusId !== null &&
          id !== null &&
          id !== focusId &&
          !focusNeighbourIds.has(id) &&
          id !== selectedId;
        ctx.globalAlpha = dimmed ? 0.55 : 0.94;
        ctx.fillStyle = "rgba(238,238,232,0.94)";
        ctx.fillText(item.label, placement.x, placement.y + labelHeight / 2);
      }
      ctx.restore();
    },
    [fgRef, graphData, width, height, selectedId, focusId, focusNeighbourIds, labelledIds],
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

  // Bounded drift force: registered only while motion is on, re-initialised
  // with the current nodes (the library may register it before its
  // simulation has seen any nodes).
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

  const engine = engineSettingsForMotion(motion);

  return (
    <ForceGraph2D
      ref={fgRef}
      graphData={graphData}
      width={width}
      height={height}
      backgroundColor="rgba(0,0,0,0)"
      nodeRelSize={NODE_REL_SIZE}
      nodeVal={nodeVal}
      nodeColor={customNodeColor}
      nodeLabel={(node: NodeObject<ForceNode>): string =>
        typeof node.title === "string" ? node.title : ""
      }
      onRenderFramePost={drawFramePost}
      nodePointerAreaPaint={paintNodePointerArea}
      linkColor={customLinkColor}
      linkWidth={linkWidth2D}
      linkLineDash={linkLineDash}
      linkDirectionalArrowLength={arrowLength}
      linkDirectionalArrowRelPos={0.9}
      linkDirectionalArrowColor={arrowColor}
      autoPauseRedraw={false}
      enableNodeDrag
      enableZoomInteraction
      enablePanInteraction
      showPointerCursor
      warmupTicks={engine.warmupTicks}
      cooldownTicks={engine.cooldownTicks}
      cooldownTime={engine.cooldownTime}
      d3AlphaDecay={engine.d3AlphaDecay}
      d3VelocityDecay={0.45}
      onZoom={onCameraInteraction}
      onNodeClick={onNodeClick}
      onNodeHover={onNodeHover}
      onBackgroundClick={onBackgroundClick}
    />
  );
}
