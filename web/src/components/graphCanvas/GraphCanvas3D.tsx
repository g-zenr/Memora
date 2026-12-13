import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import ForceGraph3D from "react-force-graph-3d";
import type { ForceGraphMethods, LinkObject, NodeObject } from "react-force-graph-3d";
import { Fog, Group } from "three";
import {
  NODE_REL_SIZE_3D,
  arrowColorFor,
  arrowLengthFor,
  directionalParticleCountFor,
  endpointId,
  labelStaggerForRank,
  linkColorFor,
  linkWidth3D,
  nodeRadius3D,
  nodeVal,
  resolveNodeColor,
} from "./graphData.js";
import type { ForceLink, ForceNode, GraphData } from "./graphData.js";
import {
  applyViewOffsetToCamera,
  fogRangeForDiagonal,
  layoutDiagonal,
  viewOffsetForSafeRect,
} from "./camera.js";
import { glowSpriteFor, labelSpriteFor } from "./glow.js";
import {
  CHARGE_STRENGTH,
  clusterDriftBounds,
  createDriftForce,
  engineSettingsForMotion,
  setChargeStrength,
} from "./motion.js";
import type { DriftForce } from "./motion.js";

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
  /** Top-degree nodes (plus the selected node) carrying a floating label. */
  labelledIds: ReadonlySet<string>;
  fgRef: MutableRefObject<ForceGraphMethods<ForceNode, ForceLink> | undefined>;
  onSelectNode: (nodeId: string | null) => void;
  onHoverNode: (nodeId: string | null) => void;
};

const NODE_REL_SIZE = NODE_REL_SIZE_3D;

/**
 * 3D renderer: default spheres extended with a shared-texture halo sprite
 * (glow) and, for labelled nodes, a text sprite beside the node. The drift
 * force keeps the layout alive forever in motion; particles ride explicit
 * links. Scene fog gives the depth cue. All accessors are memoised on the
 * few inputs that must change them, so a re-render never rebuilds the scene
 * unless an input truly changed (hover only recolours; labels only rebuild
 * when the labelled set itself changes).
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
  labelledIds,
  fgRef,
  onSelectNode,
  onHoverNode,
}: GraphCanvas3DProps) {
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
  const linkWidth = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): number => {
      const base = linkWidth3D(link);
      if (focusId === null) {
        return base;
      }
      const highlighted =
        endpointId(link.source) === focusId || endpointId(link.target) === focusId;
      return highlighted ? base * 2 : base * 0.5;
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
      arrowLengthFor({ showArrows, type: link.type, explicitLength: 6 }),
    [showArrows],
  );
  const arrowColor = useCallback(
    (link: LinkObject<ForceNode, ForceLink>): string =>
      arrowColorFor({ showArrows, type: link.type }),
    [showArrows],
  );

  // Glow + label sprites extending the default sphere. Rebuilt only when the
  // labelled set changes (graphData poll or selection), never on hover.
  const nodeThreeObject = useCallback(
    (node: NodeObject<ForceNode>): Group => {
      const group = new Group();
      const radius = nodeRadius3D({ val: node.val ?? 1, nodeRelSize: NODE_REL_SIZE });
      const color = resolveNodeColor({ node, selectedId, hasQuery, matchIds });
      const halo = glowSpriteFor(color);
      if (halo !== null) {
        const diameter = radius * 5;
        halo.scale.set(diameter, diameter, 1);
        group.add(halo);
      }
      const id = typeof node.id === "string" ? node.id : null;
      if (id !== null && labelledIds.has(id) && typeof node.title === "string") {
        const label = labelSpriteFor(node.title);
        if (label !== null) {
          const labelWidth = Math.min(170, Math.max(110, radius * 16));
          const labelHeight = labelWidth * (112 / 512);
          label.scale.set(labelWidth, labelHeight, 1);
          // Stagger labels vertically by degree rank (five distinct slots,
          // see labelStaggerForRank) so clustered hubs' labels do not all
          // land on the same horizontal line and print over each other.
          const rank = [...labelledIds].indexOf(id);
          label.position.set(
            radius + labelWidth / 2 + 3,
            radius * 0.4 + labelStaggerForRank({ rank, labelHeight, radius }),
            0,
          );
          group.add(label);
        }
      }
      return group;
    },
    [selectedId, hasQuery, matchIds, labelledIds],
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
    force.setBounds?.(clusterDriftBounds(graphData));
    force.initialize?.(graphData.nodes);
    return () => {
      fg.d3Force("memoraDrift", null);
    };
  }, [fgRef, motion, graphData]);

  // Keep the framed cluster in the safe rect (below the top bar, right of
  // the filter panel) at every size: the view offset lives in the camera
  // frustum, so it holds while auto-rotating, panning and zooming.
  useEffect(() => {
    const fg = fgRef.current;
    if (fg !== undefined) {
      applyViewOffsetToCamera(fg.camera(), viewOffsetForSafeRect({ width, height }));
    }
  }, [fgRef, width, height, graphData]);

  // Depth cue: fog matched to the current layout spread.
  useEffect(() => {
    const fg = fgRef.current;
    if (fg === undefined) {
      return;
    }
    const scene = fg.scene();
    const { near, far } = fogRangeForDiagonal(layoutDiagonal(graphData.nodes));
    scene.fog = new Fog(0x060709, near, far);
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
      nodeRelSize={NODE_REL_SIZE}
      nodeVal={nodeVal}
      nodeColor={nodeColor}
      nodeLabel={(node: NodeObject<ForceNode>): string =>
        typeof node.title === "string" ? node.title : ""
      }
      nodeThreeObject={nodeThreeObject}
      nodeThreeObjectExtend
      linkColor={linkColor}
      linkWidth={linkWidth}
      linkOpacity={0.9}
      linkDirectionalArrowLength={arrowLength}
      linkDirectionalArrowRelPos={0.9}
      linkDirectionalArrowColor={arrowColor}
      linkDirectionalParticles={particleCount}
      linkDirectionalParticleSpeed={0.004}
      linkDirectionalParticleWidth={1.4}
      linkDirectionalParticleColor="#cfe6ff"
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
