import type {
  EdgeType,
  FullTextSearchResult,
  GraphNode,
  GraphPayload,
  NeighbourLink,
  ResolvedEdge,
} from "./types.js";

export const GHOST_COLOR = "#8a8580";

/**
 * Distinct hues assigned to groups in sorted-group order (see groupColorMap),
 * so alphabetically adjacent groups never share a colour while the palette
 * lasts. Colours wrap only when there are more groups than palette entries.
 */
export const GROUP_PALETTE: readonly string[] = [
  "#ff6b6b",
  "#ffa94d",
  "#ffe066",
  "#a9e34b",
  "#69db7c",
  "#38d9a9",
  "#3bc9db",
  "#4dabf5",
  "#748ffc",
  "#9775fa",
  "#da77f2",
  "#f783ac",
  "#ff8787",
  "#ffb26b",
  "#b2f2bb",
  "#96d9f2",
];

export type NodeVisibilityOptions = {
  showGhosts: boolean;
  orphansOnly: boolean;
  staleOnly: boolean;
  hideOrphans: boolean;
};

export type GraphCounts = {
  explicit: number;
  lexical: number;
  semantic: number;
  weak: number;
  ghosts: number;
  orphans: number;
  stale: number;
};

/**
 * Resolve indexed wire edges to node objects. Out-of-range or self edges are
 * skipped defensively; the payload parser already rejects them at the boundary.
 */
export function resolveEdges(payload: GraphPayload): ResolvedEdge[] {
  const resolved: ResolvedEdge[] = [];
  payload.edges.forEach(([sourceIndex, targetIndex, type], index) => {
    void index;
    const source: GraphNode | undefined = payload.nodes[sourceIndex];
    const target: GraphNode | undefined = payload.nodes[targetIndex];
    if (source === undefined || target === undefined || source.id === target.id) {
      return;
    }
    resolved.push({ source, target, sourceIndex, targetIndex, type });
  });
  return resolved;
}

/**
 * Degree per node id, counting every edge type except "weak".
 * Mirrors the legacy view: weak (low-confidence) edges alone do not make a
 * node a hub, and a node with only weak edges counts as an orphan.
 */
export function degreesByNodeId(payload: GraphPayload): Map<string, number> {
  const degrees = new Map<string, number>();
  for (const node of payload.nodes) {
    degrees.set(node.id, 0);
  }
  for (const edge of resolveEdges(payload)) {
    if (edge.type === "weak") {
      continue;
    }
    degrees.set(edge.source.id, (degrees.get(edge.source.id) ?? 0) + 1);
    degrees.set(edge.target.id, (degrees.get(edge.target.id) ?? 0) + 1);
  }
  return degrees;
}

export function edgeCounts(payload: GraphPayload): Record<EdgeType, number> {
  const counts: Record<EdgeType, number> = {
    explicit: 0,
    lexical: 0,
    semantic: 0,
    weak: 0,
  };
  for (const [, , type] of payload.edges) {
    counts[type] += 1;
  }
  return counts;
}

export function graphCounts({
  payload,
  degrees,
}: {
  payload: GraphPayload;
  degrees: ReadonlyMap<string, number>;
}): GraphCounts {
  const edges = edgeCounts(payload);
  let ghosts = 0;
  let orphans = 0;
  let stale = 0;
  for (const node of payload.nodes) {
    if (node.ghost) {
      ghosts += 1;
    }
    if (node.stale) {
      stale += 1;
    }
    if ((degrees.get(node.id) ?? 0) === 0) {
      orphans += 1;
    }
  }
  return { ...edges, ghosts, orphans, stale };
}

export function visibleNodes({
  payload,
  degrees,
  options,
}: {
  payload: GraphPayload;
  degrees: ReadonlyMap<string, number>;
  options: NodeVisibilityOptions;
}): GraphNode[] {
  return payload.nodes.filter((node) => {
    const degree = degrees.get(node.id) ?? 0;
    if (node.ghost && !options.showGhosts) {
      return false;
    }
    if (options.hideOrphans && degree === 0) {
      return false;
    }
    if (options.orphansOnly && degree !== 0) {
      return false;
    }
    if (options.staleOnly && !node.stale) {
      return false;
    }
    return true;
  });
}

export function visibleEdges({
  payload,
  visibleNodeIds,
  enabledEdgeTypes,
}: {
  payload: GraphPayload;
  visibleNodeIds: ReadonlySet<string>;
  enabledEdgeTypes: Readonly<Record<EdgeType, boolean>>;
}): ResolvedEdge[] {
  return resolveEdges(payload).filter(
    (edge) =>
      enabledEdgeTypes[edge.type] &&
      visibleNodeIds.has(edge.source.id) &&
      visibleNodeIds.has(edge.target.id),
  );
}

/** Neighbours of a node via every edge in the payload, in payload order. */
export function neighboursOf({
  payload,
  nodeId,
}: {
  payload: GraphPayload;
  nodeId: string;
}): NeighbourLink[] {
  const neighbours: NeighbourLink[] = [];
  payload.edges.forEach(([sourceIndex, targetIndex, type], index) => {
    const source: GraphNode | undefined = payload.nodes[sourceIndex];
    const target: GraphNode | undefined = payload.nodes[targetIndex];
    if (source === undefined || target === undefined) {
      return;
    }
    if (source.id === nodeId && target.id !== nodeId) {
      neighbours.push({ node: target, edgeType: type, index });
    } else if (target.id === nodeId && source.id !== nodeId) {
      neighbours.push({ node: source, edgeType: type, index });
    }
  });
  return neighbours;
}

/**
 * Case-insensitive substring search over title, source and snippet.
 * An empty (or whitespace-only) query matches nothing.
 */
export function searchNodes({
  nodes,
  query,
}: {
  nodes: readonly GraphNode[];
  query: string;
}): GraphNode[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return [];
  }
  return nodes.filter((node) =>
    `${node.title} ${node.source} ${node.snippet}`.toLowerCase().includes(needle),
  );
}

/**
 * Full-text results to merge into the local search list: those whose node id
 * is not already a local (snippet) match, de-duplicated by id, in server
 * order. The server searches whole sections, so a deep-text hit for a node
 * the snippet search already found must not appear twice.
 */
export function dedupeFullTextResults({
  localMatches,
  results,
}: {
  localMatches: readonly GraphNode[];
  results: readonly FullTextSearchResult[];
}): FullTextSearchResult[] {
  const seen = new Set(localMatches.map((node) => node.id));
  const merged: FullTextSearchResult[] = [];
  for (const result of results) {
    if (seen.has(result.id)) {
      continue;
    }
    seen.add(result.id);
    merged.push(result);
  }
  return merged;
}

/** FNV-1a hash (the seed `seededPosition` also starts from). */
export function fnv1aHash(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  }
  return hash >>> 0;
}

/**
 * Colour per group assigned from the sorted list of group names: the first
 * group alphabetically gets palette[0], the next palette[1], and so on, so
 * no two groups collide while the palette lasts. Assignment is independent
 * of node order in the payload; a new group that sorts earlier shifts later
 * colours by one slot (an accepted trade-off for guaranteed distinctness).
 */
export function groupColorMap(nodes: readonly GraphNode[]): Map<string, string> {
  const groups = [...new Set(nodes.map((node) => node.group))].sort((a, b) => a.localeCompare(b));
  const colors = new Map<string, string>();
  groups.forEach((group, index) => {
    colors.set(group, GROUP_PALETTE[index % GROUP_PALETTE.length] ?? GHOST_COLOR);
  });
  return colors;
}

export function nodeColorFor({
  node,
  colorByGroup,
}: {
  node: GraphNode;
  colorByGroup: ReadonlyMap<string, string>;
}): string {
  if (node.ghost) {
    return GHOST_COLOR;
  }
  return colorByGroup.get(node.group) ?? GHOST_COLOR;
}

/** Force-graph nodeVal grows with degree so hubs render larger. */
export function nodeValForDegree(degree: number): number {
  return 1 + Math.sqrt(Math.max(0, degree)) * 2;
}
