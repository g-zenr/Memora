/**
 * Domain types for the frozen GET /api/graph contract (docs/GRAPH_APP.md).
 *
 * These are type aliases (not interfaces) so node objects also satisfy the
 * implicit-index-signature shape expected by the force-graph libraries.
 */
export type EdgeType = "explicit" | "lexical" | "semantic" | "weak";

export type GraphNode = {
  id: string;
  title: string;
  source: string;
  group: string;
  snippet: string;
  stale: boolean;
  ghost: boolean;
};

/** Tuple form used on the wire: [sourceIndex, targetIndex, type]. */
export type GraphEdgeTuple = [sourceIndex: number, targetIndex: number, type: EdgeType];

export type GraphPayload = {
  version: string;
  nodes: GraphNode[];
  edges: GraphEdgeTuple[];
};

/** An edge with its endpoint nodes resolved from the payload indices. */
export type ResolvedEdge = {
  source: GraphNode;
  target: GraphNode;
  sourceIndex: number;
  targetIndex: number;
  type: EdgeType;
};

export type NeighbourLink = {
  node: GraphNode;
  edgeType: EdgeType;
  /** Position of the edge in the payload, used as a stable list key. */
  index: number;
};

export type NodePosition = {
  x: number;
  y: number;
  z: number;
};

export const EDGE_TYPES: readonly EdgeType[] = ["explicit", "lexical", "semantic", "weak"];

/** POST /api/uploads/preview response (docs/UPLOAD.md). */
export type UploadPreview = {
  token: string;
  filename: string;
  size: number;
  sha256: string;
  section_count: number;
  duplicate: boolean;
  duplicate_id: string | null;
  preview_lines: string[];
};

/** POST /api/uploads/<token>/save response (201 stored, 200 duplicate). */
export type SaveUploadResult = {
  id: string;
  filename: string;
  size: number;
  sha256: string;
  section_count: number;
  created_at: string;
  duplicate: boolean;
};

/** One entry of GET /api/uploads (and the metadata subset of a save). */
export type SavedUpload = {
  id: string;
  filename: string;
  size: number;
  sha256: string;
  created_at: string;
  section_count: number;
};

/** DELETE /api/uploads/<id> response. */
export type DeleteUploadResult = {
  id: string;
  deleted: boolean;
};

/** One GET /api/search result: full-text context around the first match. */
export type FullTextSearchResult = {
  id: string;
  title: string;
  source: string;
  excerpt: string;
  match_count: number;
};

/** GET /api/search response. */
export type FullTextSearchPayload = {
  q: string;
  results: FullTextSearchResult[];
};
