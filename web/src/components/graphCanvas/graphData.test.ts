import { describe, expect, it } from "vitest";
import { degreesByNodeId, resolveEdges } from "../../domain/graph.js";
import type { GraphNode, GraphPayload } from "../../domain/types.js";
import {
  LEXICAL_DASH,
  SEMANTIC_DASH,
  WEAK_DASH,
  arrowColorFor,
  arrowLengthFor,
  directionalParticleCountFor,
  endpointId,
  focusNeighbourIds,
  labelStaggerForRank,
  labelledNodeIds,
  mainClusterNodeIds,
  placeLabels,
  linkColor,
  linkColorFor,
  linkLineDash,
  linkWidth2D,
  linkWidth3D,
  nodeRadius2D,
  nodeRadius3D,
  nodeVal,
  parseHexColor,
  reconcileForceData,
  resolveNodeColor,
  seededPosition,
  truncateLabel,
  withAlpha,
} from "./graphData.js";
import type { ForceNode } from "./graphData.js";

const node = (id: string, group = "docs", title = id): GraphNode => ({
  id,
  title,
  source: id,
  group,
  snippet: `snippet ${id}`,
  stale: false,
  ghost: false,
});

const payload: GraphPayload = {
  version: "v1",
  nodes: [
    node("docs/a.md", "docs", "Alpha"),
    node("docs/b.md", "docs", "Beta"),
    node("notes/c.md", "notes", "Gamma"),
  ],
  edges: [
    [0, 1, "explicit"],
    [1, 2, "semantic"],
  ],
};

describe("stable accessors (finding 1)", () => {
  it("linkWidth3D is thin — far below the 2D pixel widths (fix b)", () => {
    for (const type of ["explicit", "lexical", "semantic", "weak"] as const) {
      expect(linkWidth3D({ type }), type).toBeLessThan(1);
      expect(linkWidth3D({ type }), type).toBeLessThan(linkWidth2D({ type }));
    }
    expect(linkWidth3D({ type: "explicit" })).toBe(0.35);
    expect(linkWidth3D({ type: "nonsense" })).toBeGreaterThan(0);
  });

  it("linkColor and nodeVal are the shared module-level functions", () => {
    expect(linkColor({ type: "explicit" })).toBe("#9db4d6");
    expect(linkColor({ type: "weak" })).toBe("#6d6963");
    expect(linkColor({})).toBe("#9db4d6");
    expect(nodeVal({ val: 7 })).toBe(7);
  });

  it("dash patterns are hoisted constants with stable identity", () => {
    expect(linkLineDash({ type: "semantic" })).toBe(SEMANTIC_DASH);
    expect(linkLineDash({ type: "lexical" })).toBe(LEXICAL_DASH);
    expect(linkLineDash({ type: "weak" })).toBe(WEAK_DASH);
    expect(linkLineDash({ type: "explicit" })).toBeNull();
    expect(linkLineDash({ type: "semantic" })).toBe(linkLineDash({ type: "semantic" }));
  });

  it("arrow helpers require both the toggle and an explicit edge", () => {
    expect(arrowLengthFor({ showArrows: true, type: "explicit", explicitLength: 6 })).toBe(6);
    expect(arrowLengthFor({ showArrows: true, type: "semantic", explicitLength: 6 })).toBe(0);
    expect(arrowLengthFor({ showArrows: false, type: "explicit", explicitLength: 6 })).toBe(0);
    expect(arrowColorFor({ showArrows: true, type: "explicit" })).toBe("#9db4d6");
    expect(arrowColorFor({ showArrows: false, type: "explicit" })).toBe("rgba(0,0,0,0)");
  });

  it("resolveNodeColor highlights selection and dims non-matches", () => {
    const base = { selectedId: null, hasQuery: false, matchIds: new Set<string>() };
    expect(resolveNodeColor({ ...base, node: { id: "docs/a.md", color: "#abc" } })).toBe("#abc");
    expect(
      resolveNodeColor({
        ...base,
        selectedId: "docs/a.md",
        node: { id: "docs/a.md", color: "#abc" },
      }),
    ).toBe("#f4f2ee");
    expect(
      resolveNodeColor({
        selectedId: null,
        hasQuery: true,
        matchIds: new Set(["docs/b.md"]),
        node: { id: "docs/a.md", color: "#abc" },
      }),
    ).toBe("#45413d");
    expect(resolveNodeColor({ ...base, node: { id: 3, color: undefined } })).toBe("#8a8580");
  });

  it("dims non-neighbours of the focus node but keeps neighbours", () => {
    const focused = {
      selectedId: null,
      hasQuery: false,
      matchIds: new Set<string>(),
      focusId: "docs/a.md",
      focusNeighbourIds: new Set(["docs/b.md"]),
    };
    expect(resolveNodeColor({ ...focused, node: { id: "docs/a.md", color: "#abc" } })).toBe(
      "#f4f2ee",
    );
    expect(resolveNodeColor({ ...focused, node: { id: "docs/b.md", color: "#abc" } })).toBe("#abc");
    expect(resolveNodeColor({ ...focused, node: { id: "notes/c.md", color: "#abc" } })).toBe(
      "#454a54",
    );
  });
});

describe("focus, labels and particles", () => {
  const degreesMap = degreesByNodeId(payload);
  const nodesWithDegree = payload.nodes.map((n) => ({
    id: n.id,
    degree: degreesMap.get(n.id) ?? 0,
  }));

  it("focusNeighbourIds finds the other endpoint of every touching link", () => {
    const reconciled = reconcileForceData({
      payloadNodes: payload.nodes,
      visibleNodes: payload.nodes,
      visibleEdges: resolveEdges(payload),
      degrees: degreesMap,
      existingNodes: new Map(),
      existingPositions: new Map(),
    });
    const [a, b, c] = reconciled.graphData.nodes;
    if (a === undefined || b === undefined || c === undefined) {
      throw new Error("expected three nodes");
    }
    const links = [
      { source: a, target: b },
      { source: c.id, target: a },
      { source: b, target: c },
    ];
    expect([...focusNeighbourIds({ links, focusId: a.id })].sort()).toEqual([b.id, c.id].sort());
    expect(focusNeighbourIds({ links, focusId: null }).size).toBe(0);
    expect(endpointId(undefined)).toBeNull();
    expect(endpointId("x")).toBe("x");
  });

  it("labels the top nodes by degree plus the focus node", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, degree: i }));
    const labelled = labelledNodeIds({ nodes: many, focusId: "n0", limit: 3 });
    expect([...labelled].sort()).toEqual(["n0", "n17", "n18", "n19"]);
    const fromPayload = labelledNodeIds({ nodes: nodesWithDegree });
    expect(fromPayload.has("docs/a.md")).toBe(true);
    expect(truncateLabel("short")).toBe("short");
    expect(truncateLabel("a".repeat(40))).toHaveLength(28);
    expect(truncateLabel("a".repeat(40)).endsWith("…")).toBe(true);
    void fromPayload;
  });

  it("mainClusterNodeIds frames the dense component and trims far periphery", () => {
    const nodes = [
      { id: "c0", x: 0, y: 0, z: 0 },
      { id: "c1", x: 10, y: 0, z: 0 },
      { id: "c2", x: 0, y: 10, z: 0 },
      { id: "c3", x: 10, y: 10, z: 0 },
      { id: "c4", x: 5, y: 5, z: 0 },
      { id: "c5", x: -10, y: 0, z: 0 },
      { id: "c6", x: 0, y: -10, z: 0 },
      { id: "c7", x: -5, y: 5, z: 0 },
      { id: "far", x: 900, y: 0, z: 0 },
      { id: "alone", x: 0, y: 900, z: 0 },
    ];
    const links = [
      { source: "c0", target: "c1" },
      { source: "c0", target: "c2" },
      { source: "c1", target: "c3" },
      { source: "c3", target: "c4" },
      { source: "c4", target: "c5" },
      { source: "c5", target: "c6" },
      { source: "c6", target: "c7" },
      { source: "c0", target: "far" },
    ];
    const framed = mainClusterNodeIds({ nodes, links });
    expect(framed.has("far")).toBe(false);
    expect(framed.has("alone")).toBe(false);
    expect(framed.has("c0")).toBe(true);
    expect(framed.size).toBeGreaterThanOrEqual(6);
    // No links at all: fall back to every node.
    expect(mainClusterNodeIds({ nodes, links: [] }).size).toBe(nodes.length);
  });

  it("placeLabels keeps the first (highest-priority) label put and moves overlapping ones clear", () => {
    const items = [
      { id: "top", x: 100, y: 100, width: 90, height: 14 },
      { id: "near1", x: 110, y: 104, width: 90, height: 14 },
      { id: "near2", x: 120, y: 98, width: 80, height: 14 },
      { id: "far", x: 500, y: 400, width: 90, height: 14 },
    ];
    const placed = placeLabels({ items, viewportWidth: 1280, viewportHeight: 800 });
    expect(placed.get("top")).toEqual({ x: 100, y: 100 });
    expect(placed.get("far")).toEqual({ x: 500, y: 400 });
    const rects = items.map((item) => ({ ...item, ...placed.get(item.id) }));
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i];
        const b = rects[j];
        if (a === undefined || b === undefined) {
          throw new Error("missing placed rect");
        }
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
    expect(placed.get("near1")?.y).not.toBe(104);
    expect(placed.get("near2")?.y).not.toBe(98);
  });

  it("placeLabels clamps labels inside the viewport", () => {
    const placed = placeLabels({
      items: [{ id: "edge", x: 1270, y: 795, width: 90, height: 14 }],
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    const rect = placed.get("edge");
    expect(rect).toBeDefined();
    if (rect !== undefined) {
      expect(rect.x + 90).toBeLessThanOrEqual(1280);
      expect(rect.y + 14).toBeLessThanOrEqual(800);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("labelStaggerForRank gives adjacent ranks distinct slots and cycles every five", () => {
    const offsets = [0, 1, 2, 3, 4].map((rank) =>
      labelStaggerForRank({ rank, labelHeight: 20, radius: 5 }),
    );
    expect(new Set(offsets).size).toBe(5);
    expect(labelStaggerForRank({ rank: 5, labelHeight: 20, radius: 5 })).toBe(offsets[0]);
    expect(labelStaggerForRank({ rank: -1, labelHeight: 20, radius: 5 })).toBe(offsets[4]);
  });

  it("particles ride explicit links only, and only with motion on", () => {
    expect(directionalParticleCountFor({ type: "explicit", motion: true })).toBeGreaterThan(0);
    expect(directionalParticleCountFor({ type: "semantic", motion: true })).toBe(0);
    expect(directionalParticleCountFor({ type: "explicit", motion: false })).toBe(0);
  });

  it("link colours are translucent, bright on focus links, faint elsewhere", () => {
    expect(linkColorFor({ type: "explicit", hasFocus: false, highlighted: false })).toBe(
      "rgba(157,180,214,0.38)",
    );
    expect(linkColorFor({ type: "explicit", hasFocus: true, highlighted: true })).toContain("0.95");
    expect(linkColorFor({ type: "explicit", hasFocus: true, highlighted: false })).toContain(
      "0.07",
    );
    expect(withAlpha("#ff0000", 2)).toBe("rgba(255,0,0,1)");
    expect(withAlpha("red", 0.5)).toBe("red");
    expect(parseHexColor("#0a141e")).toEqual({ r: 10, g: 20, b: 30 });
    expect(parseHexColor("#xyz")).toBeNull();
  });

  it("node radii grow with degree in both dimensions", () => {
    expect(nodeRadius2D({ val: 9, nodeRelSize: 4 })).toBe(12);
    expect(nodeRadius3D({ val: 8, nodeRelSize: 4 })).toBe(8);
    expect(nodeRadius3D({ val: 27, nodeRelSize: 4 })).toBeGreaterThan(
      nodeRadius3D({ val: 1, nodeRelSize: 4 }),
    );
  });
});

describe("seededPosition", () => {
  it("is deterministic and bounded", () => {
    const first = seededPosition("docs/a.md");
    expect(seededPosition("docs/a.md")).toEqual(first);
    expect(seededPosition("docs/b.md")).not.toEqual(first);
    for (const value of [first.x, first.y, first.z]) {
      expect(value).toBeGreaterThanOrEqual(-300);
      expect(value).toBeLessThanOrEqual(300);
    }
  });
});

describe("reconcileForceData (findings 4, 11, 12)", () => {
  const degrees = degreesByNodeId(payload);
  const edges = resolveEdges(payload);

  it("creates seeded objects, links by identity, and fills positions", () => {
    const result = reconcileForceData({
      payloadNodes: payload.nodes,
      visibleNodes: payload.nodes,
      visibleEdges: edges,
      degrees,
      existingNodes: new Map(),
      existingPositions: new Map(),
    });
    expect(result.graphData.nodes).toHaveLength(3);
    expect(result.graphData.links).toHaveLength(2);
    expect(result.positions.get("docs/a.md")).toBe(result.graphData.nodes[0]);
    expect(result.graphData.links[0]?.source).toBe(result.graphData.nodes[0]);
    expect(result.graphData.nodes[0]).toMatchObject({
      ...seededPosition("docs/a.md"),
      degree: 1,
    });
  });

  it("reuses the same objects (and library-mutated positions) on the next poll", () => {
    const first = reconcileForceData({
      payloadNodes: payload.nodes,
      visibleNodes: payload.nodes,
      visibleEdges: edges,
      degrees,
      existingNodes: new Map(),
      existingPositions: new Map(),
    });
    const firstNode = first.graphData.nodes[0];
    if (firstNode === undefined) {
      throw new Error("expected a first node");
    }
    // Simulate the library mutating the live object between polls.
    firstNode.x = 1234;
    const renamed = payload.nodes.map((n) =>
      n.id === firstNode.id ? { ...n, title: "Alpha renamed" } : n,
    );
    const second = reconcileForceData({
      payloadNodes: renamed,
      visibleNodes: renamed,
      visibleEdges: edges,
      degrees,
      existingNodes: first.nodeObjects,
      existingPositions: first.positions,
    });
    expect(second.graphData.nodes[0]).toBe(firstNode);
    expect(second.graphData.nodes[0]?.x).toBe(1234);
    expect(second.graphData.nodes[0]?.title).toBe("Alpha renamed");
  });

  it("prunes payload-removed nodes but keeps filtered-out ones", () => {
    const first = reconcileForceData({
      payloadNodes: payload.nodes,
      visibleNodes: payload.nodes,
      visibleEdges: edges,
      degrees,
      existingNodes: new Map(),
      existingPositions: new Map(),
    });
    const keptNode = first.nodeObjects.get("notes/c.md");
    const remaining = payload.nodes.filter((n) => n.id !== "docs/b.md");
    const prunedPayload: GraphPayload = {
      ...payload,
      nodes: remaining,
      edges: [[0, 1, "explicit"]],
    };
    const second = reconcileForceData({
      payloadNodes: prunedPayload.nodes,
      visibleNodes: remaining,
      visibleEdges: resolveEdges(prunedPayload),
      degrees: degreesByNodeId(prunedPayload),
      existingNodes: first.nodeObjects,
      existingPositions: first.positions,
    });
    expect(second.nodeObjects.has("docs/b.md")).toBe(false);
    expect(second.positions.has("docs/b.md")).toBe(false);
    // Filtered out (not in payload removal): object survives for its return.
    const filtered = reconcileForceData({
      payloadNodes: payload.nodes,
      visibleNodes: payload.nodes.slice(0, 2),
      visibleEdges: [],
      degrees,
      existingNodes: first.nodeObjects,
      existingPositions: first.positions,
    });
    expect(filtered.nodeObjects.get("notes/c.md")).toBe(keptNode);
    expect(filtered.graphData.nodes.map((n) => n.id)).toEqual(["docs/a.md", "docs/b.md"]);
    expect(filtered.graphData.links).toEqual([]);
  });

  it("does not mutate the input maps", () => {
    const existingNodes = new Map<string, ForceNode>();
    const existingPositions = new Map<string, NodePositionLike>();
    reconcileForceData({
      payloadNodes: payload.nodes,
      visibleNodes: payload.nodes,
      visibleEdges: edges,
      degrees,
      existingNodes,
      existingPositions,
    });
    expect(existingNodes.size).toBe(0);
    expect(existingPositions.size).toBe(0);
  });
});

type NodePositionLike = { x: number; y: number; z: number };
