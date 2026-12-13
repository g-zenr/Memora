import { describe, expect, it } from "vitest";
import {
  GROUP_PALETTE,
  dedupeFullTextResults,
  degreesByNodeId,
  edgeCounts,
  fnv1aHash,
  graphCounts,
  groupColorMap,
  neighboursOf,
  nodeColorFor,
  nodeValForDegree,
  resolveEdges,
  searchNodes,
  visibleEdges,
  visibleNodes,
} from "./graph.js";
import type { GraphPayload } from "./types.js";

const payload: GraphPayload = {
  version: "abc123",
  nodes: [
    {
      id: "docs/a.md",
      title: "Alpha",
      source: "docs/a.md",
      group: "docs",
      snippet: "alpha beta shared words",
      stale: false,
      ghost: false,
    },
    {
      id: "docs/b.md",
      title: "Beta",
      source: "docs/b.md",
      group: "docs",
      snippet: "beta gamma other words",
      stale: true,
      ghost: false,
    },
    {
      id: "ghost:missing.md",
      title: "missing.md",
      source: "referenced but missing",
      group: "ghost",
      snippet: "",
      stale: false,
      ghost: true,
    },
    {
      id: "notes/d.md",
      title: "Delta",
      source: "notes/d.md",
      group: "notes",
      snippet: "completely alone",
      stale: false,
      ghost: false,
    },
  ],
  edges: [
    [0, 1, "explicit"],
    [0, 1, "semantic"],
    [1, 2, "lexical"],
    [0, 3, "weak"],
  ],
};

const defaultOptions = {
  showGhosts: true,
  orphansOnly: false,
  staleOnly: false,
  hideOrphans: false,
};

describe("resolveEdges", () => {
  it("resolves endpoint nodes from indices", () => {
    const edges = resolveEdges(payload);
    expect(edges).toHaveLength(4);
    expect(edges[0]?.source.title).toBe("Alpha");
    expect(edges[0]?.target.title).toBe("Beta");
    expect(edges[0]?.type).toBe("explicit");
  });

  it("skips out-of-range and self edges", () => {
    const broken: GraphPayload = {
      ...payload,
      edges: [
        [0, 99, "explicit"],
        [1, 1, "lexical"],
        [0, 1, "weak"],
      ],
    };
    const edges = resolveEdges(broken);
    expect(edges).toHaveLength(1);
    expect(edges[0]?.type).toBe("weak");
  });
});

describe("degreesByNodeId", () => {
  it("counts every edge type except weak", () => {
    const degrees = degreesByNodeId(payload);
    expect(degrees.get("docs/a.md")).toBe(2);
    expect(degrees.get("docs/b.md")).toBe(3);
    expect(degrees.get("ghost:missing.md")).toBe(1);
    // Delta has only a weak edge, so its degree is 0 (an orphan).
    expect(degrees.get("notes/d.md")).toBe(0);
  });
});

describe("counts", () => {
  it("counts edges by type", () => {
    expect(edgeCounts(payload)).toEqual({
      explicit: 1,
      lexical: 1,
      semantic: 1,
      weak: 1,
    });
  });

  it("counts ghosts, orphans and stale nodes", () => {
    const counts = graphCounts({ payload, degrees: degreesByNodeId(payload) });
    expect(counts).toEqual({
      explicit: 1,
      lexical: 1,
      semantic: 1,
      weak: 1,
      ghosts: 1,
      orphans: 1,
      stale: 1,
    });
  });
});

describe("visibleNodes", () => {
  const degrees = degreesByNodeId(payload);
  const ids = (options: typeof defaultOptions): string[] =>
    visibleNodes({ payload, degrees, options }).map((node) => node.id);

  it("shows every node by default", () => {
    expect(ids(defaultOptions)).toHaveLength(4);
  });

  it("hides ghosts when showGhosts is false", () => {
    expect(ids({ ...defaultOptions, showGhosts: false })).not.toContain("ghost:missing.md");
  });

  it("orphansOnly keeps only degree-0 nodes", () => {
    expect(ids({ ...defaultOptions, orphansOnly: true })).toEqual(["notes/d.md"]);
  });

  it("hideOrphans drops degree-0 nodes", () => {
    expect(ids({ ...defaultOptions, hideOrphans: true })).toEqual([
      "docs/a.md",
      "docs/b.md",
      "ghost:missing.md",
    ]);
  });

  it("staleOnly keeps only stale nodes", () => {
    expect(ids({ ...defaultOptions, staleOnly: true })).toEqual(["docs/b.md"]);
  });
});

describe("visibleEdges", () => {
  it("respects enabled edge types and visible endpoints", () => {
    const visible = visibleEdges({
      payload,
      visibleNodeIds: new Set(["docs/a.md", "docs/b.md"]),
      enabledEdgeTypes: { explicit: true, lexical: true, semantic: true, weak: false },
    });
    expect(visible.map((edge) => edge.type)).toEqual(["explicit", "semantic"]);
  });

  it("includes weak edges only when enabled", () => {
    const visible = visibleEdges({
      payload,
      visibleNodeIds: new Set(payload.nodes.map((node) => node.id)),
      enabledEdgeTypes: { explicit: true, lexical: true, semantic: true, weak: true },
    });
    expect(visible).toHaveLength(4);
  });
});

describe("neighboursOf", () => {
  it("returns every neighbour in payload order with its edge type", () => {
    const neighbours = neighboursOf({ payload, nodeId: "docs/a.md" });
    expect(neighbours.map((n) => [n.node.title, n.edgeType])).toEqual([
      ["Beta", "explicit"],
      ["Beta", "semantic"],
      ["Delta", "weak"],
    ]);
  });

  it("returns nothing for an unknown node", () => {
    expect(neighboursOf({ payload, nodeId: "nope" })).toEqual([]);
  });
});

describe("searchNodes", () => {
  it("matches case-insensitively across title, source and snippet", () => {
    expect(searchNodes({ nodes: payload.nodes, query: "ALPHA" }).map((n) => n.id)).toEqual([
      "docs/a.md",
    ]);
    expect(searchNodes({ nodes: payload.nodes, query: "gamma other" }).map((n) => n.id)).toEqual([
      "docs/b.md",
    ]);
    expect(searchNodes({ nodes: payload.nodes, query: "notes/d" }).map((n) => n.id)).toEqual([
      "notes/d.md",
    ]);
  });

  it("matches nothing for an empty query", () => {
    expect(searchNodes({ nodes: payload.nodes, query: "" })).toEqual([]);
    expect(searchNodes({ nodes: payload.nodes, query: "   " })).toEqual([]);
  });
});

describe("dedupeFullTextResults", () => {
  const result = (id: string) => ({
    id,
    title: `T ${id}`,
    source: id,
    excerpt: `excerpt ${id}`,
    match_count: 1,
  });

  it("drops server hits already found locally and duplicate server hits", () => {
    const first = payload.nodes[0];
    if (first === undefined) {
      throw new Error("fixture missing first node");
    }
    const merged = dedupeFullTextResults({
      localMatches: [first],
      results: [
        result("docs/a.md"),
        result("docs/b.md"),
        result("docs/b.md"),
        result("notes/d.md"),
      ],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["docs/b.md", "notes/d.md"]);
  });

  it("returns everything (in server order) when nothing matches locally", () => {
    const merged = dedupeFullTextResults({
      localMatches: [],
      results: [result("x/2.md"), result("x/1.md")],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["x/2.md", "x/1.md"]);
  });
});

describe("colours and size", () => {
  it("assigns distinct colours from the sorted group list", () => {
    const colors = groupColorMap(payload.nodes);
    // Sorted groups: docs, ghost, notes -> palette[0..2]; none collide.
    expect(colors.get("docs")).toBe(GROUP_PALETTE[0]);
    expect(colors.get("notes")).toBe(GROUP_PALETTE[2]);
    expect(new Set(colors.values()).size).toBe(colors.size);
    const alpha = payload.nodes[0];
    if (alpha === undefined) {
      throw new Error("fixture missing first node");
    }
    expect(nodeColorFor({ node: alpha, colorByGroup: colors })).toBe(colors.get("docs"));
  });

  it("assignment is independent of node/poll order", () => {
    const reversed = [...payload.nodes].reverse();
    expect(groupColorMap(reversed)).toEqual(groupColorMap(payload.nodes));
    // A new group sorting earlier takes palette[0] and shifts later groups by
    // one slot — the accepted trade-off for guaranteed distinctness.
    const firstNode = payload.nodes[0];
    if (firstNode === undefined) {
      throw new Error("fixture missing first node");
    }
    const withEarlier = groupColorMap([
      { ...firstNode, id: "aaa/x.md", group: "aaa" },
      ...payload.nodes,
    ]);
    expect(withEarlier.get("aaa")).toBe(GROUP_PALETTE[0]);
    expect(withEarlier.get("docs")).toBe(GROUP_PALETTE[1]);
    expect(new Set(withEarlier.values()).size).toBe(withEarlier.size);
  });

  it("wraps the palette only after every entry is used", () => {
    const many = Array.from({ length: GROUP_PALETTE.length + 1 }, (_, i) => ({
      ...(payload.nodes[0] ?? ({} as (typeof payload.nodes)[number])),
      id: `n${i}`,
      group: `g${String(i).padStart(2, "0")}`,
    }));
    const colors = groupColorMap(many);
    expect(colors.get("g00")).toBe(GROUP_PALETTE[0]);
    expect(colors.get("g01")).toBe(GROUP_PALETTE[1]);
  });

  it("fnv1aHash is deterministic and differs across names", () => {
    expect(fnv1aHash("docs")).toBe(fnv1aHash("docs"));
    expect(fnv1aHash("docs")).not.toBe(fnv1aHash("notes"));
    expect(fnv1aHash("")).toBe(2166136261);
  });

  it("renders ghosts grey regardless of group colour", () => {
    const colors = groupColorMap(payload.nodes);
    const ghost = payload.nodes[2];
    if (ghost === undefined) {
      throw new Error("fixture missing ghost node");
    }
    expect(nodeColorFor({ node: ghost, colorByGroup: colors })).toBe("#8a8580");
  });

  it("grows nodeVal with degree", () => {
    expect(nodeValForDegree(0)).toBe(1);
    expect(nodeValForDegree(9)).toBeGreaterThan(nodeValForDegree(1));
    expect(nodeValForDegree(-3)).toBe(1);
  });
});
