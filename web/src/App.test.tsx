import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App.js";

vi.mock("./components/GraphCanvas.js", async () => {
  const React = await import("react");
  type MockNode = { id: string; title: string };
  type MockPositions = { current: Map<string, { x: number; y: number; z: number }> };
  type MockProps = {
    payload: { nodes: MockNode[] };
    positionsRef: MockPositions;
    onSelectNode: (nodeId: string | null) => void;
  };
  type MockHandle = {
    zoomIn: () => void;
    zoomOut: () => void;
    fit: () => void;
    focusNode: (nodeId: string) => void;
  };
  const MockCanvas = React.forwardRef<MockHandle, MockProps>(function MockCanvas(props, ref) {
    React.useImperativeHandle(ref, () => ({
      zoomIn: () => undefined,
      zoomOut: () => undefined,
      fit: () => undefined,
      focusNode: () => undefined,
    }));
    React.useEffect(() => {
      props.payload.nodes.forEach((node, index) => {
        props.positionsRef.current.set(node.id, { x: index * 10, y: index * 5, z: index });
      });
    }, [props.payload, props.positionsRef]);
    return (
      <div data-testid="mock-graph-canvas">
        {props.payload.nodes.map((node) => (
          <button
            key={node.id}
            type="button"
            data-testid={`mock-node-${node.id}`}
            onClick={() => props.onSelectNode(node.id)}
          >
            {node.title}
          </button>
        ))}
      </div>
    );
  });
  return { GraphCanvas: MockCanvas };
});

const payload = {
  version: "v1",
  nodes: [
    {
      id: "docs/a.md",
      title: "Alpha",
      source: "docs/a.md",
      group: "docs",
      snippet: "alpha body",
      stale: false,
      ghost: false,
    },
    {
      id: "docs/b.md",
      title: "Beta",
      source: "docs/b.md",
      group: "docs",
      snippet: "beta body",
      stale: false,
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
  ],
  edges: [
    [0, 1, "explicit"],
    [1, 2, "weak"],
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(options: { searchResults?: unknown[] } = {}): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown, status = 200): Response =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (url.startsWith("/api/search")) {
        return json({ q: "", results: options.searchResults ?? [] });
      }
      if (url.startsWith("/api/uploads")) {
        if (url === "/api/uploads/preview") {
          return json({
            token: "tok-dropped",
            filename: "dropped.md",
            size: 12,
            sha256: "b".repeat(64),
            section_count: 1,
            duplicate: false,
            duplicate_id: null,
            preview_lines: ["# Dropped", "dropped preview line"],
          });
        }
        if (url.endsWith("/save")) {
          return json(
            {
              id: "a".repeat(32),
              filename: "dropped.md",
              size: 12,
              sha256: "b".repeat(64),
              section_count: 1,
              created_at: "2026-12-13T10:20:30Z",
              duplicate: false,
            },
            201,
          );
        }
        if (init?.method === "DELETE") {
          return json({ id: "a".repeat(32), deleted: true });
        }
        return json({ uploads: [] });
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json", etag: '"v1"' },
      });
    }),
  );
}

function dispatchWindowDrag(type: "dragEnter" | "drop", files: File[]): void {
  const event = { dataTransfer: { files, types: ["Files"] } };
  if (type === "dragEnter") {
    fireEvent.dragEnter(window, event);
  } else {
    fireEvent.drop(window, event);
  }
}

describe("App", () => {
  it("loads the graph and shows visible counts", async () => {
    stubFetch();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("visible-nodes").textContent).toBe("3");
    });
    // Weak edge is off by default, so only the explicit edge is visible.
    expect(screen.getByTestId("visible-edges").textContent).toBe("1");
    expect(window.memoraDebug?.positions()).toMatchObject({
      "docs/a.md": { x: 0, y: 0, z: 0 },
      "docs/b.md": { x: 10, y: 5, z: 1 },
    });
  });

  it("searches, lists matches and opens the panel from a result", async () => {
    stubFetch();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("visible-nodes").textContent).toBe("3");
    });
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "alpha" } });
    expect(screen.getByTestId("match-count").textContent).toBe("1");
    const results = screen.getByTestId("search-results");
    const buttons = results.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    const result = buttons[0];
    if (result === undefined) {
      throw new Error("expected one search result");
    }
    fireEvent.click(result);
    expect(screen.getByTestId("node-panel-title").textContent).toBe("Alpha");
    expect(screen.getByTestId("node-panel-text").textContent).toBe("alpha body");
    expect(screen.getByTestId("node-links").textContent).toContain("Beta");
  });

  it("opens the panel from a canvas node click and follows neighbours", async () => {
    stubFetch();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("mock-node-docs/b.md")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("mock-node-docs/b.md"));
    expect(screen.getByTestId("node-panel-title").textContent).toBe("Beta");
    const linkButtons = screen.getByTestId("node-links").querySelectorAll("button");
    expect(linkButtons).toHaveLength(2);
    const first = linkButtons[0];
    if (first === undefined) {
      throw new Error("expected a neighbour link");
    }
    fireEvent.click(first);
    expect(screen.getByTestId("node-panel-title").textContent).toBe("Alpha");
  });

  it("weak toggle changes the visible edge count", async () => {
    stubFetch();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("visible-edges").textContent).toBe("1");
    });
    // The settings panel starts closed; open it via the top-bar button.
    expect(screen.getByTestId("btn-settings")).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByTestId("btn-settings"));
    expect(screen.getByTestId("btn-settings")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByTestId("toggle-weak"));
    expect(screen.getByTestId("visible-edges").textContent).toBe("2");
  });

  it("merges full-text search results into the local list without duplicates", async () => {
    stubFetch({
      searchResults: [
        {
          id: "docs/a.md",
          title: "Alpha",
          source: "docs/a.md",
          excerpt: "alpha duplicate hit",
          match_count: 1,
        },
        {
          id: "docs/b.md",
          title: "Beta",
          source: "docs/b.md",
          excerpt: "…a deepterm only in the full text…",
          match_count: 1,
        },
      ],
    });
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("visible-nodes").textContent).toBe("3");
    });
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "alpha" } });
    // Local snippet match (Alpha) plus the one non-duplicate full-text hit.
    await waitFor(
      () => {
        expect(screen.getByTestId("match-count").textContent).toBe("2");
      },
      { timeout: 3000 },
    );
    const buttons = screen.getByTestId("search-results").querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    expect(screen.getByTestId("search-results").textContent).toContain("deepterm");
    const betaButton = buttons[1];
    if (betaButton === undefined) {
      throw new Error("expected the full-text Beta result");
    }
    fireEvent.click(betaButton);
    expect(screen.getByTestId("node-panel-title").textContent).toBe("Beta");
  });

  it("Add files button opens the upload drawer with the saved list", async () => {
    stubFetch();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("visible-nodes").textContent).toBe("3");
    });
    fireEvent.click(screen.getByTestId("btn-add-files"));
    expect(screen.getByTestId("upload-drawer")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("saved-uploads-empty")).toBeTruthy();
    });
  });

  it("dropping a file on the window previews it and Save stores it", async () => {
    stubFetch();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("visible-nodes").textContent).toBe("3");
    });
    const file = new File(["# Dropped\ntext"], "dropped.md");
    dispatchWindowDrag("dragEnter", [file]);
    expect(screen.getByTestId("drop-overlay")).toBeTruthy();
    dispatchWindowDrag("drop", [file]);
    await waitFor(() => {
      expect(screen.getByTestId("upload-preview-lines").textContent).toContain("# Dropped");
    });
    expect(screen.getByTestId("upload-filename").textContent).toBe("dropped.md");
    fireEvent.click(screen.getByTestId("btn-save-upload"));
    await waitFor(() => {
      expect(screen.queryByTestId("upload-item")).toBeNull();
    });
    expect(screen.getByTestId("upload-status").textContent).toContain("Saved dropped.md");
  });

  it("shows an error state when the graph cannot be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 500 })),
    );
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("500");
    });
    expect(screen.getByTestId("visible-nodes").textContent).toBe("0");
  });
});
