import { describe, expect, it } from "vitest";
import { parseGraphPayload } from "./parseGraphPayload.js";

const validPayload = {
  version: "deadbeef",
  extraTopLevel: "ignored",
  nodes: [
    {
      id: "docs/a.md",
      title: "Alpha",
      source: "docs/a.md",
      group: "docs",
      snippet: "hello",
      stale: false,
      ghost: false,
      privateText: "must be dropped",
    },
    {
      id: "ghost:missing.md",
      title: "missing.md",
      source: "referenced but missing",
      group: "ghost",
      snippet: "",
      stale: true,
      ghost: true,
    },
  ],
  edges: [[0, 1, "explicit"]],
};

describe("parseGraphPayload", () => {
  it("parses a valid payload and drops unknown fields", () => {
    const parsed = parseGraphPayload(validPayload);
    expect(parsed.version).toBe("deadbeef");
    expect(parsed.nodes).toEqual([
      {
        id: "docs/a.md",
        title: "Alpha",
        source: "docs/a.md",
        group: "docs",
        snippet: "hello",
        stale: false,
        ghost: false,
      },
      {
        id: "ghost:missing.md",
        title: "missing.md",
        source: "referenced but missing",
        group: "ghost",
        snippet: "",
        stale: true,
        ghost: true,
      },
    ]);
    expect(parsed.edges).toEqual([[0, 1, "explicit"]]);
    expect(JSON.stringify(parsed)).not.toContain("must be dropped");
  });

  it("accepts an empty graph", () => {
    expect(parseGraphPayload({ version: "v1", nodes: [], edges: [] })).toEqual({
      version: "v1",
      nodes: [],
      edges: [],
    });
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "nope"],
  ])("rejects %s at the top level", (_label, value) => {
    expect(() => parseGraphPayload(value)).toThrow(/Invalid graph payload/);
  });

  it("rejects a missing or empty version", () => {
    expect(() => parseGraphPayload({ nodes: [], edges: [] })).toThrow(/version/);
    expect(() => parseGraphPayload({ version: "", nodes: [], edges: [] })).toThrow(/version/);
    expect(() => parseGraphPayload({ version: 3, nodes: [], edges: [] })).toThrow(/version/);
  });

  it("rejects non-array nodes and edges", () => {
    expect(() => parseGraphPayload({ version: "v", nodes: {}, edges: [] })).toThrow(/nodes/);
    expect(() => parseGraphPayload({ version: "v", nodes: [], edges: {} })).toThrow(/edges/);
  });

  it("rejects nodes with wrong field types", () => {
    const badSnippet = {
      version: "v",
      nodes: [{ ...validPayload.nodes[0], snippet: 42 }],
      edges: [],
    };
    expect(() => parseGraphPayload(badSnippet)).toThrow(/snippet/);

    const badStale = {
      version: "v",
      nodes: [{ ...validPayload.nodes[0], stale: "yes" }],
      edges: [],
    };
    expect(() => parseGraphPayload(badStale)).toThrow(/stale/);

    const emptyId = {
      version: "v",
      nodes: [{ ...validPayload.nodes[0], id: "" }],
      edges: [],
    };
    expect(() => parseGraphPayload(emptyId)).toThrow(/id/);
  });

  it("rejects duplicate node ids", () => {
    const duplicated = {
      version: "v",
      nodes: [validPayload.nodes[0], validPayload.nodes[0]],
      edges: [],
    };
    expect(() => parseGraphPayload(duplicated)).toThrow(/duplicate/);
  });

  it("rejects malformed edges", () => {
    const withEdges = (edges: unknown) => ({ version: "v", nodes: validPayload.nodes, edges });
    expect(() => parseGraphPayload(withEdges([[0, 1]]))).toThrow(/edges\[0\]/);
    expect(() => parseGraphPayload(withEdges([[0, 1, "explicit", "extra"]]))).toThrow(/edges\[0\]/);
    expect(() => parseGraphPayload(withEdges([[0, 5, "explicit"]]))).toThrow(/node index/);
    expect(() => parseGraphPayload(withEdges([[0.5, 1, "explicit"]]))).toThrow(/node index/);
    expect(() => parseGraphPayload(withEdges([[-1, 1, "explicit"]]))).toThrow(/node index/);
    expect(() => parseGraphPayload(withEdges([[0, 0, "explicit"]]))).toThrow(/self-loop/);
    expect(() => parseGraphPayload(withEdges([[0, 1, "neural"]]))).toThrow(/edges\[0\]/);
    expect(() => parseGraphPayload(withEdges(["0-1"]))).toThrow(/edges\[0\]/);
  });
});
