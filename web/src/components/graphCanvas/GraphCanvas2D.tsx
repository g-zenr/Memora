import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { ForceGraphMethods, LinkObject, NodeObject } from "react-force-graph-2d";
import {
  NODE_REL_SIZE_2D,
  arrowColorFor,
  arrowLengthFor,
  directionalParticleCountFor,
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
import { canvasGlowSpriteFor } from "./glow.js";
import {
  CHARGE_STRENGTH,
  clusterDriftBounds,
  createDriftForce,
  engineSettingsForMotion,
  setChargeStrength,
} from "./motion.js";
import type { DriftForce } from "./motion.js";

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
 * 2D renderer. The library draws cores/links; a screen-space overlay
 * (onRenderFramePost) adds cached halo sprites, resolved core colours, a
 * bright ring on the focus node, and text labels for labelled nodes. The
 * drift force and explicit-link particles keep 2D alive exactly like 3D.
 * Redraw never auto-pauses: with the engine stopped (motion off) the
 * library only refreshes its pointer-picking shadow canvas on redraws,
 * so pausing would leave picking stale after zoom/fit and break dragging.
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
  onSelectNode,
  onHoverNode,
}: GraphCanvas2DProps) {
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
  const customLinkWidth = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): number => {
      const base = linkWidth2D(link);
      if (focusId === null) {
        return base;
      }
      const highlighted =
        endpointId(link.source) === focusId || endpointId(link.target) === focusId;
      return highlighted ? base * 1.8 : base * 0.6;
    },
    [focusId],
  );
  const particleCount = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): number =>
      directionalParticleCountFor({ type: link.type, motion }),
    [motion],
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

  // Screen-space overlay drawn after the library's own frame: cached halo
  // sprites, the resolved core colour, a focus ring and floating labels.
  // (nodeCanvasObject does not fire through this library's React wrapper,
  // so the overlay lives in onRenderFramePost instead.)
  const drawFramePost = useCallback(
    (ctx: CanvasRenderingContext2D, globalScale: number): void => {
      const fg = fgRef.current;
      if (fg === undefined || globalScale <= 0) {
        return;
      }
      const centre = fg.screen2GraphCoords(width / 2, height / 2);
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      ctx.save();
      // Draw in graph coordinates under an explicit transform (the ctx
      // state left by the library's own paint is not relied upon).
      ctx.setTransform(
        globalScale * dpr,
        0,
        0,
        globalScale * dpr,
        (width / 2 - centre.x * globalScale) * dpr,
        (height / 2 - centre.y * globalScale) * dpr,
      );
      ctx.globalCompositeOperation = "lighter";
      for (const node of graphData.nodes) {
        const id = typeof node.id === "string" ? node.id : null;
        const dimmed =
          focusId !== null &&
          id !== null &&
          id !== focusId &&
          !focusNeighbourIds.has(id) &&
          id !== selectedId;
        const color = resolveNodeColor({
          node,
          selectedId,
          hasQuery,
          matchIds,
          focusId,
          focusNeighbourIds,
        });
        const radius = Math.max(
          1.2,
          nodeRadius2D({ val: node.val ?? 1, nodeRelSize: NODE_REL_SIZE }),
        );
        ctx.globalAlpha = dimmed ? 0.18 : 0.85;
        const halo = canvasGlowSpriteFor(color);
        if (halo !== null) {
          const diameter = radius * 3.4;
          ctx.drawImage(
            halo,
            (node.x ?? 0) - diameter / 2,
            (node.y ?? 0) - diameter / 2,
            diameter,
            diameter,
          );
        }
      }
      ctx.globalCompositeOperation = "source-over";
      for (const node of graphData.nodes) {
        const id = typeof node.id === "string" ? node.id : null;
        const isFocus = id !== null && (id === focusId || id === selectedId);
        const dimmed =
          focusId !== null &&
          id !== null &&
          id !== focusId &&
          !focusNeighbourIds.has(id) &&
          id !== selectedId;
        const color = resolveNodeColor({
          node,
          selectedId,
          hasQuery,
          matchIds,
          focusId,
          focusNeighbourIds,
        });
        const radius = Math.max(
          1.2,
          nodeRadius2D({ val: node.val ?? 1, nodeRelSize: NODE_REL_SIZE }),
        );
        const x = node.x ?? 0;
        const y = node.y ?? 0;
        ctx.globalAlpha = dimmed ? 0.55 : 1;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, 2 * Math.PI, false);
        ctx.fillStyle = color;
        ctx.fill();
        if (isFocus) {
          ctx.beginPath();
          ctx.arc(x, y, radius + 2.5 / globalScale, 0, 2 * Math.PI, false);
          ctx.strokeStyle = "rgba(244,242,238,0.9)";
          ctx.lineWidth = 1.4 / globalScale;
          ctx.stroke();
        }
      }
      ctx.restore();

      // Labels in screen space, de-overlapped greedily (placeLabels): the
      // focus node first, then by degree, so top nodes close together no
      // longer print on top of each other. Text is drawn, never markup.
      const labelled = graphData.nodes
        .filter((node) => typeof node.id === "string" && labelledIds.has(node.id))
        .sort((a, b) => {
          const aFocus = a.id === focusId || a.id === selectedId ? 0 : 1;
          const bFocus = b.id === focusId || b.id === selectedId ? 0 : 1;
          return aFocus - bFocus || b.degree - a.degree || String(a.id).localeCompare(String(b.id));
        });
      if (labelled.length > 0) {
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
      }
    },
    [
      fgRef,
      graphData,
      width,
      height,
      selectedId,
      hasQuery,
      matchIds,
      focusId,
      focusNeighbourIds,
      labelledIds,
    ],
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
    force.setBounds?.(clusterDriftBounds(graphData));
    force.initialize?.(graphData.nodes);
    return () => {
      fg.d3Force("memoraDrift", null);
    };
  }, [fgRef, motion, graphData]);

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
      nodeLabel={(node: NodeObject<ForceNode>): string =>
        typeof node.title === "string" ? node.title : ""
      }
      onRenderFramePost={drawFramePost}
      nodePointerAreaPaint={paintNodePointerArea}
      linkColor={customLinkColor}
      linkWidth={customLinkWidth}
      linkLineDash={linkLineDash}
      linkDirectionalArrowLength={arrowLength}
      linkDirectionalArrowRelPos={0.9}
      linkDirectionalArrowColor={arrowColor}
      linkDirectionalParticles={particleCount}
      linkDirectionalParticleSpeed={0.004}
      linkDirectionalParticleWidth={2.6}
      linkDirectionalParticleColor="#cfe6ff"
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
      onNodeClick={onNodeClick}
      onNodeHover={onNodeHover}
      onBackgroundClick={onBackgroundClick}
    />
  );
}
