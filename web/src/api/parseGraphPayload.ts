import { EDGE_TYPES } from "../domain/types.js";
import type { EdgeType, GraphEdgeTuple, GraphNode, GraphPayload } from "../domain/types.js";

/**
 * Runtime validation at the API boundary: external JSON arrives as `unknown`
 * and is parsed into the named domain type here. Nothing inside the app
 * touches the raw payload. Unknown node fields are dropped.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEdgeType(value: unknown): value is EdgeType {
  return typeof value === "string" && (EDGE_TYPES as readonly string[]).includes(value);
}

function requireString(record: Record<string, unknown>, field: string, path: string): string {
  const value: unknown = record[field];
  if (typeof value !== "string") {
    throw new Error(`Invalid graph payload: ${path}.${field} must be a string`);
  }
  return value;
}

function requireBoolean(record: Record<string, unknown>, field: string, path: string): boolean {
  const value: unknown = record[field];
  if (typeof value !== "boolean") {
    throw new Error(`Invalid graph payload: ${path}.${field} must be a boolean`);
  }
  return value;
}

function parseNode(value: unknown, index: number): GraphNode {
  const path = `nodes[${index}]`;
  if (!isRecord(value)) {
    throw new Error(`Invalid graph payload: ${path} must be an object`);
  }
  const id = requireString(value, "id", path);
  if (id.length === 0) {
    throw new Error(`Invalid graph payload: ${path}.id must not be empty`);
  }
  return {
    id,
    title: requireString(value, "title", path),
    source: requireString(value, "source", path),
    group: requireString(value, "group", path),
    snippet: requireString(value, "snippet", path),
    stale: requireBoolean(value, "stale", path),
    ghost: requireBoolean(value, "ghost", path),
  };
}

function parseEdge(value: unknown, index: number, nodeCount: number): GraphEdgeTuple {
  const path = `edges[${index}]`;
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(
      `Invalid graph payload: ${path} must be a [sourceIndex, targetIndex, type] tuple`,
    );
  }
  const [sourceIndex, targetIndex, type]: unknown[] = value;
  if (
    typeof sourceIndex !== "number" ||
    !Number.isInteger(sourceIndex) ||
    sourceIndex < 0 ||
    sourceIndex >= nodeCount
  ) {
    throw new Error(`Invalid graph payload: ${path}[0] is not a valid node index`);
  }
  if (
    typeof targetIndex !== "number" ||
    !Number.isInteger(targetIndex) ||
    targetIndex < 0 ||
    targetIndex >= nodeCount
  ) {
    throw new Error(`Invalid graph payload: ${path}[1] is not a valid node index`);
  }
  if (sourceIndex === targetIndex) {
    throw new Error(`Invalid graph payload: ${path} must not be a self-loop`);
  }
  if (!isEdgeType(type)) {
    throw new Error(`Invalid graph payload: ${path}[2] must be one of ${EDGE_TYPES.join(", ")}`);
  }
  return [sourceIndex, targetIndex, type];
}

export function parseGraphPayload(value: unknown): GraphPayload {
  if (!isRecord(value)) {
    throw new Error("Invalid graph payload: expected an object");
  }
  const version = requireString(value, "version", "payload");
  if (version.length === 0) {
    throw new Error("Invalid graph payload: payload.version must not be empty");
  }
  const rawNodes: unknown = value["nodes"];
  if (!Array.isArray(rawNodes)) {
    throw new Error("Invalid graph payload: payload.nodes must be an array");
  }
  const rawEdges: unknown = value["edges"];
  if (!Array.isArray(rawEdges)) {
    throw new Error("Invalid graph payload: payload.edges must be an array");
  }

  const nodes = rawNodes.map((node: unknown, index: number) => parseNode(node, index));
  const seenIds = new Set<string>();
  for (const node of nodes) {
    if (seenIds.has(node.id)) {
      throw new Error(`Invalid graph payload: duplicate node id "${node.id}"`);
    }
    seenIds.add(node.id);
  }
  const edges = rawEdges.map((edge: unknown, index: number) =>
    parseEdge(edge, index, nodes.length),
  );
  return { version, nodes, edges };
}
