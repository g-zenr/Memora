import { fnv1aHash, groupColorMap, nodeColorFor, nodeValForDegree } from "../../domain/graph.js";
import type { EdgeType, GraphNode, NodePosition, ResolvedEdge } from "../../domain/types.js";

export type ForceNode = GraphNode & {
  degree: number;
  color: string;
  val: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
};

export type ForceLink = {
  source: ForceNode | string;
  target: ForceNode | string;
  type: EdgeType;
};

export type GraphData = {
  nodes: ForceNode[];
  links: ForceLink[];
};

export const LINK_COLORS: Record<EdgeType, string> = {
  explicit: "#9db4d6",
  lexical: "#e8a06b",
  semantic: "#c8e86b",
  weak: "#6d6963",
};

/** Stable module-level accessor (finding 1): never re-created per render. */
export function linkColor(link: { type?: unknown }): string {
  switch (link.type) {
    case "explicit":
      return LINK_COLORS.explicit;
    case "lexical":
      return LINK_COLORS.lexical;
    case "semantic":
      return LINK_COLORS.semantic;
    case "weak":
      return LINK_COLORS.weak;
    default:
      return LINK_COLORS.explicit;
  }
}

const LINK_WIDTH_2D: Record<EdgeType, number> = {
  explicit: 1.4,
  lexical: 1,
  semantic: 1,
  weak: 0.6,
};

/** 2D stroke widths in pixels. */
export function linkWidth2D(link: { type?: unknown }): number {
  switch (link.type) {
    case "explicit":
      return LINK_WIDTH_2D.explicit;
    case "lexical":
      return LINK_WIDTH_2D.lexical;
    case "semantic":
      return LINK_WIDTH_2D.semantic;
    case "weak":
      return LINK_WIDTH_2D.weak;
    default:
      return 1;
  }
}

/**
 * 3D link widths are world-unit cylinder radii, so the 2D pixel widths look
 * far too thick up close in 3D. Keep them thin.
 */
const LINK_WIDTH_3D: Record<EdgeType, number> = {
  explicit: 0.35,
  lexical: 0.25,
  semantic: 0.25,
  weak: 0.15,
};

export function linkWidth3D(link: { type?: unknown }): number {
  switch (link.type) {
    case "explicit":
      return LINK_WIDTH_3D.explicit;
    case "lexical":
      return LINK_WIDTH_3D.lexical;
    case "semantic":
      return LINK_WIDTH_3D.semantic;
    case "weak":
      return LINK_WIDTH_3D.weak;
    default:
      return LINK_WIDTH_3D.lexical;
  }
}

/** Hoisted dash patterns (finding 1): stable references, never re-allocated. */
export const SEMANTIC_DASH: number[] = [4, 4];
export const LEXICAL_DASH: number[] = [1, 4];
export const WEAK_DASH: number[] = [2, 6];

export function linkLineDash(link: { type?: unknown }): number[] | null {
  switch (link.type) {
    case "semantic":
      return SEMANTIC_DASH;
    case "lexical":
      return LEXICAL_DASH;
    case "weak":
      return WEAK_DASH;
    default:
      return null;
  }
}

/** Stable module-level accessor (finding 1). */
export function nodeVal(node: { val: number }): number {
  return node.val;
}

export function arrowLengthFor({
  showArrows,
  type,
  explicitLength,
}: {
  showArrows: boolean;
  type: unknown;
  explicitLength: number;
}): number {
  return showArrows && type === "explicit" ? explicitLength : 0;
}

export function arrowColorFor({
  showArrows,
  type,
}: {
  showArrows: boolean;
  type: unknown;
}): string {
  return showArrows && type === "explicit" ? LINK_COLORS.explicit : "rgba(0,0,0,0)";
}

export function resolveNodeColor({
  node,
  selectedId,
  hasQuery,
  matchIds,
  focusId = null,
  focusNeighbourIds,
}: {
  node: { id?: string | number; color?: unknown };
  selectedId: string | null;
  hasQuery: boolean;
  matchIds: ReadonlySet<string>;
  /** Hovered node, or the selected node when nothing is hovered. */
  focusId?: string | null;
  /** Neighbours of `focusId`; nodes outside this set are dimmed on focus. */
  focusNeighbourIds?: ReadonlySet<string>;
}): string {
  const id = typeof node.id === "string" ? node.id : null;
  if (id !== null && (id === selectedId || id === focusId)) {
    return "#f4f2ee";
  }
  if (hasQuery && id !== null && !matchIds.has(id)) {
    return "#45413d";
  }
  if (
    focusId !== null &&
    focusNeighbourIds !== undefined &&
    id !== null &&
    !focusNeighbourIds.has(id)
  ) {
    return "#454a54";
  }
  return typeof node.color === "string" ? node.color : "#8a8580";
}

/** Parse a "#rrggbb" colour into components; returns null for anything else. */
export function parseHexColor(value: string): { r: number; g: number; b: number } | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (match === null || match[1] === undefined) {
    return null;
  }
  const packed = Number.parseInt(match[1], 16);
  return { r: (packed >> 16) & 0xff, g: (packed >> 8) & 0xff, b: packed & 0xff };
}

/** Return `hex` at the given alpha as an rgba() string (hex unchanged if unparsable). */
export function withAlpha(hex: string, alpha: number): string {
  const rgb = parseHexColor(hex);
  if (rgb === null) {
    return hex;
  }
  const clamped = Math.min(1, Math.max(0, alpha));
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${clamped})`;
}

/**
 * Translucent link colour by type. With a focus node (hovered/selected),
 * links touching it stay bright and all others fade right down.
 */
export function linkColorFor({
  type,
  hasFocus,
  highlighted,
  normalAlpha = 0.38,
}: {
  type: unknown;
  hasFocus: boolean;
  highlighted: boolean;
  normalAlpha?: number;
}): string {
  const base = linkColor({ type });
  if (hasFocus) {
    return withAlpha(base, highlighted ? 0.95 : 0.07);
  }
  return withAlpha(base, normalAlpha);
}

/** Subtle directional particles ride explicit links only, and only in motion. */
export const EXPLICIT_PARTICLE_COUNT = 2;

export function directionalParticleCountFor({
  type,
  motion,
}: {
  type: unknown;
  motion: boolean;
}): number {
  return motion && type === "explicit" ? EXPLICIT_PARTICLE_COUNT : 0;
}

/** Node id at a link endpoint, whether the library resolved it to an object or not. */
export function endpointId(endpoint: ForceNode | string | undefined): string | null {
  if (typeof endpoint === "string") {
    return endpoint;
  }
  if (endpoint !== undefined && typeof endpoint.id === "string") {
    return endpoint.id;
  }
  return null;
}

/** Ids of nodes linked to `focusId` (excluding the focus node itself). */
export function focusNeighbourIds({
  links,
  focusId,
}: {
  links: readonly { source: ForceNode | string; target: ForceNode | string }[];
  focusId: string | null;
}): ReadonlySet<string> {
  const neighbours = new Set<string>();
  if (focusId === null) {
    return neighbours;
  }
  for (const link of links) {
    const sourceId = endpointId(link.source);
    const targetId = endpointId(link.target);
    if (sourceId === focusId && targetId !== null && targetId !== focusId) {
      neighbours.add(targetId);
    } else if (targetId === focusId && sourceId !== null && sourceId !== focusId) {
      neighbours.add(sourceId);
    }
  }
  return neighbours;
}

export const TOP_LABEL_COUNT = 6;

/**
 * Node ids to frame when fitting: the largest connected component, trimmed
 * to the nodes within its 85th-percentile radius from the component
 * centroid. Scattered peripheral nodes would otherwise stretch the fit
 * bounding box so the dense main cluster shrinks to a small blob. Falls
 * back to every node when there are no links (orphans-only view).
 */
export function mainClusterNodeIds({
  nodes,
  links,
}: {
  nodes: readonly { id: string; x: number; y: number; z: number }[];
  links: readonly { source: ForceNode | string; target: ForceNode | string }[];
}): ReadonlySet<string> {
  const ids = new Set(nodes.map((node) => node.id));
  if (nodes.length === 0) {
    return ids;
  }
  const adjacency = new Map<string, Set<string>>();
  for (const node of nodes) {
    adjacency.set(node.id, new Set());
  }
  for (const link of links) {
    const sourceId = endpointId(link.source);
    const targetId = endpointId(link.target);
    if (sourceId === null || targetId === null || !ids.has(sourceId) || !ids.has(targetId)) {
      continue;
    }
    adjacency.get(sourceId)?.add(targetId);
    adjacency.get(targetId)?.add(sourceId);
  }
  const visited = new Set<string>();
  let largest: string[] = [];
  for (const node of nodes) {
    if (visited.has(node.id)) {
      continue;
    }
    const component: string[] = [];
    const stack = [node.id];
    visited.add(node.id);
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) {
        break;
      }
      component.push(current);
      for (const neighbour of adjacency.get(current) ?? []) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          stack.push(neighbour);
        }
      }
    }
    if (component.length > largest.length) {
      largest = component;
    }
  }
  if (largest.length <= 1) {
    return ids;
  }
  const byId = new Map(nodes.map((node) => [node.id, node] as const));
  const members = largest
    .map((id) => byId.get(id))
    .filter((node): node is { id: string; x: number; y: number; z: number } => node !== undefined);
  const centroid = members.reduce(
    (sum, node) => ({ x: sum.x + node.x, y: sum.y + node.y, z: sum.z + node.z }),
    { x: 0, y: 0, z: 0 },
  );
  centroid.x /= members.length;
  centroid.y /= members.length;
  centroid.z /= members.length;
  const radii = members
    .map((node) => Math.hypot(node.x - centroid.x, node.y - centroid.y, node.z - centroid.z))
    .sort((a, b) => a - b);
  const percentileIndex = Math.min(radii.length - 1, Math.floor(radii.length * 0.85));
  const maxRadius = radii[percentileIndex] ?? 0;
  const framed = new Set(
    members
      .filter(
        (node) =>
          Math.hypot(node.x - centroid.x, node.y - centroid.y, node.z - centroid.z) <= maxRadius,
      )
      .map((node) => node.id),
  );
  return framed.size > 0 ? framed : ids;
}

/**
 * Nodes that carry a floating label: the highest-degree nodes (ties broken
 * by id, so the choice is deterministic) plus the focus node when given.
 */
export function labelledNodeIds({
  nodes,
  focusId = null,
  limit = TOP_LABEL_COUNT,
}: {
  nodes: readonly { id: string; degree: number }[];
  focusId?: string | null;
  limit?: number;
}): ReadonlySet<string> {
  const byDegree = [...nodes]
    .filter((node) => node.degree > 0)
    .sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
  const labelled = new Set(byDegree.slice(0, Math.max(0, limit)).map((node) => node.id));
  if (focusId !== null) {
    labelled.add(focusId);
  }
  return labelled;
}

export const NODE_REL_SIZE_2D = 2.2;
export const NODE_REL_SIZE_3D = 2.4;

export type LabelRectInput = {
  id: string;
  /** Desired label rect top-left, in CSS pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
};

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  gap: number,
): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

/**
 * Greedy screen-space label placement, in priority order: the first label
 * keeps its desired position, later labels step down/up by their own height
 * until they clear every placed rect (and stay in the viewport). Clamping
 * first keeps labels from running off the right/bottom edges. Returns the
 * chosen top-left per id; items far outside still get a clamped rect, the
 * caller may skip drawing those.
 */
export function placeLabels({
  items,
  viewportWidth,
  viewportHeight,
  gap = 2,
}: {
  items: readonly LabelRectInput[];
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
}): Map<string, { x: number; y: number }> {
  const placed: { x: number; y: number; width: number; height: number }[] = [];
  const result = new Map<string, { x: number; y: number }>();
  for (const item of items) {
    const maxX = Math.max(0, viewportWidth - item.width);
    const maxY = Math.max(0, viewportHeight - item.height);
    const baseX = Math.min(Math.max(0, item.x), maxX);
    const baseY = Math.min(Math.max(0, item.y), maxY);
    const step = item.height + gap;
    let chosen = { x: baseX, y: baseY };
    let found = false;
    for (let distance = 0; distance <= 16 && !found; distance += 1) {
      const offsets = distance === 0 ? [0] : [distance * step, -distance * step];
      for (const offset of offsets) {
        const candidate = { x: baseX, y: baseY + offset, width: item.width, height: item.height };
        if (candidate.y < 0 || candidate.y > maxY) {
          continue;
        }
        if (!placed.some((rect) => rectsOverlap(candidate, rect, gap))) {
          chosen = { x: candidate.x, y: candidate.y };
          found = true;
          break;
        }
      }
    }
    placed.push({ ...chosen, width: item.width, height: item.height });
    result.set(item.id, chosen);
  }
  return result;
}

/**
 * Vertical stagger slot for a 3D label by degree rank, so the top nodes'
 * labels do not all sit on the same horizontal line: ranks cycle through
 * five slots (-2..2 label heights), so adjacent ranks never share a slot.
 */
export function labelStaggerForRank({
  rank,
  labelHeight,
  radius,
}: {
  rank: number;
  labelHeight: number;
  radius: number;
}): number {
  const slots = [-2, -1, 0, 1, 2] as const;
  const slot = slots[((rank % slots.length) + slots.length) % slots.length] ?? 0;
  return slot * (labelHeight * 0.9 + radius * 0.6);
}

/** Shorten a title for a floating label; titles are data, never markup. */
export function truncateLabel(title: string, maxLength = 28): string {
  const trimmed = title.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/** 2D node radius in graph units, matching the library's default drawing. */
export function nodeRadius2D({ val, nodeRelSize }: { val: number; nodeRelSize: number }): number {
  return Math.sqrt(Math.max(0, val)) * nodeRelSize;
}

/** 3D node radius in world units, matching the library's default sphere. */
export function nodeRadius3D({ val, nodeRelSize }: { val: number; nodeRelSize: number }): number {
  return Math.cbrt(Math.max(0, val)) * nodeRelSize;
}

/** Deterministic seed position per node id, so first paint is stable. */
export function seededPosition(id: string): NodePosition {
  let hash = fnv1aHash(id);
  const next = (): number => {
    hash = Math.imul(hash ^ (hash >>> 15), 2246822519);
    hash ^= hash >>> 13;
    return ((hash >>> 0) % 1000) / 1000 - 0.5;
  };
  return { x: next() * 320, y: next() * 320, z: next() * 320 };
}

export type ReconciledGraph = {
  graphData: GraphData;
  nodeObjects: Map<string, ForceNode>;
  positions: Map<string, NodePosition>;
};

/**
 * Reconcile visible nodes/edges into force-graph data (findings 4 and 11).
 *
 * Pure with respect to React: it takes the previous object/position maps and
 * returns fresh maps. Existing node objects are reused (only their display
 * fields are refreshed) so the library-held x/y/z survive polls and filter
 * changes; objects for nodes that left the payload entirely are pruned, while
 * filtered-out nodes keep their objects/positions for when they return.
 * Callers apply the returned maps in a layout effect, never during render.
 */
export function reconcileForceData({
  payloadNodes,
  visibleNodes: visible,
  visibleEdges: edges,
  degrees,
  existingNodes,
  existingPositions,
}: {
  payloadNodes: readonly GraphNode[];
  visibleNodes: readonly GraphNode[];
  visibleEdges: readonly ResolvedEdge[];
  degrees: ReadonlyMap<string, number>;
  existingNodes: ReadonlyMap<string, ForceNode>;
  existingPositions: ReadonlyMap<string, NodePosition>;
}): ReconciledGraph {
  const payloadIds = new Set(payloadNodes.map((node) => node.id));
  const nodeObjects = new Map<string, ForceNode>();
  for (const [id, node] of existingNodes) {
    if (payloadIds.has(id)) {
      nodeObjects.set(id, node);
    }
  }
  const positions = new Map<string, NodePosition>();
  for (const [id, position] of existingPositions) {
    if (payloadIds.has(id)) {
      positions.set(id, position);
    }
  }

  const colorByGroup = groupColorMap(payloadNodes);
  const nodes: ForceNode[] = visible.map((node) => {
    const degree = degrees.get(node.id) ?? 0;
    const color = nodeColorFor({ node, colorByGroup });
    const val = nodeValForDegree(degree);
    const existing = nodeObjects.get(node.id);
    if (existing !== undefined) {
      existing.title = node.title;
      existing.source = node.source;
      existing.group = node.group;
      existing.snippet = node.snippet;
      existing.stale = node.stale;
      existing.ghost = node.ghost;
      existing.degree = degree;
      existing.color = color;
      existing.val = val;
      positions.set(node.id, existing);
      return existing;
    }
    const created: ForceNode = {
      ...node,
      degree,
      color,
      val,
      ...seededPosition(node.id),
      vx: 0,
      vy: 0,
      vz: 0,
    };
    nodeObjects.set(node.id, created);
    positions.set(node.id, created);
    return created;
  });

  const byId = new Map(nodes.map((node) => [node.id, node] as const));
  const links: ForceLink[] = [];
  for (const edge of edges) {
    const source = byId.get(edge.source.id);
    const target = byId.get(edge.target.id);
    if (source !== undefined && target !== undefined) {
      links.push({ source, target, type: edge.type });
    }
  }
  return { graphData: { nodes, links }, nodeObjects, positions };
}
