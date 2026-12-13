import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { GraphNode } from "../domain/types.js";
import { NodePanel } from "./NodePanel.js";
import { SearchBox } from "./SearchBox.js";

const alpha: GraphNode = {
  id: "docs/a.md",
  title: "Alpha",
  source: "docs/a.md",
  group: "docs",
  snippet: "alpha body text",
  stale: true,
  ghost: false,
};
const beta: GraphNode = {
  id: "docs/b.md",
  title: "Beta",
  source: "docs/b.md",
  group: "docs",
  snippet: "beta body",
  stale: false,
  ghost: false,
};

describe("SearchBox", () => {
  it("reports typed queries and shows the match count", () => {
    const onQueryChange = vi.fn<(query: string) => void>();
    render(
      <SearchBox
        query="alp"
        matches={[alpha]}
        inputRef={createRef<HTMLInputElement>()}
        onQueryChange={onQueryChange}
        onSelectMatch={vi.fn<(nodeId: string) => void>()}
      />,
    );
    const input = screen.getByTestId("search-input");
    expect(input).toHaveValue("alp");
    expect(screen.getByTestId("match-count").textContent).toBe("1");
    fireEvent.change(input, { target: { value: "beta" } });
    expect(onQueryChange).toHaveBeenCalledWith("beta");
  });

  it("renders one results button per match and selects on click", () => {
    const onSelectMatch = vi.fn<(nodeId: string) => void>();
    render(
      <SearchBox
        query="a"
        matches={[alpha, beta]}
        inputRef={createRef<HTMLInputElement>()}
        onQueryChange={vi.fn<(query: string) => void>()}
        onSelectMatch={onSelectMatch}
      />,
    );
    const results = screen.getByTestId("search-results");
    const buttons = results.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    const first = buttons[0];
    if (first === undefined) {
      throw new Error("expected a results button");
    }
    fireEvent.click(first);
    expect(onSelectMatch).toHaveBeenCalledWith("docs/a.md");
  });

  it("caps rendered results at 50 with a refine note, keeping the total (finding 3)", () => {
    const many: GraphNode[] = Array.from({ length: 73 }, (_, index) => ({
      ...alpha,
      id: `docs/n${index}.md`,
      title: `Note ${index}`,
    }));
    render(
      <SearchBox
        query="note"
        matches={many}
        inputRef={createRef<HTMLInputElement>()}
        onQueryChange={vi.fn<(query: string) => void>()}
        onSelectMatch={vi.fn<(nodeId: string) => void>()}
      />,
    );
    const results = screen.getByTestId("search-results");
    expect(results.querySelectorAll("button")).toHaveLength(50);
    expect(screen.getByTestId("match-count").textContent).toBe("73");
    expect(results.textContent).toContain("+23 more — refine your query");
  });

  it("shows a zero count and no results without a query", () => {
    render(
      <SearchBox
        query=""
        matches={[]}
        inputRef={createRef<HTMLInputElement>()}
        onQueryChange={vi.fn<(query: string) => void>()}
        onSelectMatch={vi.fn<(nodeId: string) => void>()}
      />,
    );
    expect(screen.getByTestId("match-count").textContent).toBe("0");
    expect(screen.getByTestId("search-results").querySelectorAll("button")).toHaveLength(0);
  });

  it("merges full-text results into the same list with excerpts as text", () => {
    const onSelectMatch = vi.fn<(nodeId: string) => void>();
    render(
      <SearchBox
        query="deepterm"
        matches={[alpha]}
        fullTextResults={[
          {
            id: "uploads/abc/section-0001.md#1",
            title: "DeepSection",
            source: "uploads/abc/section-0001.md",
            excerpt: "…before deepterm after…",
            match_count: 2,
          },
        ]}
        inputRef={createRef<HTMLInputElement>()}
        onQueryChange={vi.fn<(query: string) => void>()}
        onSelectMatch={onSelectMatch}
      />,
    );
    expect(screen.getByTestId("match-count").textContent).toBe("2");
    const results = screen.getByTestId("search-results");
    const buttons = results.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    expect(results.textContent).toContain("DeepSection");
    expect(results.textContent).toContain("…before deepterm after…");
    const deepButton = screen.getByTestId("search-result-fulltext");
    fireEvent.click(deepButton);
    expect(onSelectMatch).toHaveBeenCalledWith("uploads/abc/section-0001.md#1");
  });

  it("shows a full-text error line without hiding local matches", () => {
    render(
      <SearchBox
        query="alp"
        matches={[alpha]}
        fullTextError="search exploded"
        inputRef={createRef<HTMLInputElement>()}
        onQueryChange={vi.fn<(query: string) => void>()}
        onSelectMatch={vi.fn<(nodeId: string) => void>()}
      />,
    );
    expect(screen.getByTestId("match-count").textContent).toBe("1");
    expect(screen.getByTestId("search-error").textContent).toContain("search exploded");
    expect(screen.getByTestId("search-results").querySelectorAll("button")).toHaveLength(1);
  });
});

describe("NodePanel", () => {
  it("shows title, source, stale marker and snippet as text", () => {
    render(
      <NodePanel
        node={alpha}
        neighbours={[{ node: beta, edgeType: "explicit", index: 0 }]}
        onSelectNeighbour={vi.fn<(nodeId: string) => void>()}
        onClose={vi.fn<() => void>()}
      />,
    );
    expect(screen.getByTestId("node-panel-title").textContent).toBe("Alpha");
    expect(screen.getByTestId("node-panel-text").textContent).toBe("alpha body text");
    expect(screen.getByTestId("node-panel").textContent).toContain("STALE");
  });

  it("lists neighbours as buttons that select the neighbour", () => {
    const onSelectNeighbour = vi.fn<(nodeId: string) => void>();
    render(
      <NodePanel
        node={alpha}
        neighbours={[
          { node: beta, edgeType: "semantic", index: 3 },
          { node: alpha, edgeType: "weak", index: 4 },
        ]}
        onSelectNeighbour={onSelectNeighbour}
        onClose={vi.fn<() => void>()}
      />,
    );
    const links = screen.getByTestId("node-links");
    const buttons = links.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    const first = buttons[0];
    if (first === undefined) {
      throw new Error("expected a neighbour button");
    }
    expect(first.textContent).toContain("Beta");
    expect(first.textContent).toContain("semantic");
    fireEvent.click(first);
    expect(onSelectNeighbour).toHaveBeenCalledWith("docs/b.md");
  });

  it("focuses the panel heading on open and on neighbour swap (finding 13)", () => {
    const onSelectNeighbour = vi.fn<(nodeId: string) => void>();
    const { rerender } = render(
      <NodePanel
        node={alpha}
        neighbours={[{ node: beta, edgeType: "explicit", index: 0 }]}
        onSelectNeighbour={onSelectNeighbour}
        onClose={vi.fn<() => void>()}
      />,
    );
    const heading = screen.getByTestId("node-panel-title");
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(heading);
    rerender(
      <NodePanel
        node={beta}
        neighbours={[{ node: alpha, edgeType: "explicit", index: 0 }]}
        onSelectNeighbour={onSelectNeighbour}
        onClose={vi.fn<() => void>()}
      />,
    );
    expect(screen.getByTestId("node-panel-title").textContent).toBe("Beta");
    expect(document.activeElement).toBe(screen.getByTestId("node-panel-title"));
  });

  it("restores focus to the invoking control on close (finding 13)", () => {
    const onClose = vi.fn<() => void>();
    const { rerender } = render(<button type="button">Open Alpha</button>);
    const opener = screen.getByRole("button", { name: "Open Alpha" });
    opener.focus();
    rerender(
      <>
        <button type="button">Open Alpha</button>
        <NodePanel
          node={alpha}
          neighbours={[]}
          onSelectNeighbour={vi.fn<(nodeId: string) => void>()}
          onClose={onClose}
        />
      </>,
    );
    expect(document.activeElement).toBe(screen.getByTestId("node-panel-title"));
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it("closes via its close button", () => {
    const onClose = vi.fn<() => void>();
    render(
      <NodePanel
        node={beta}
        neighbours={[]}
        onSelectNeighbour={vi.fn<(nodeId: string) => void>()}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("node-links").querySelectorAll("button")).toHaveLength(0);
  });
});
