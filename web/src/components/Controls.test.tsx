import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { initialViewState } from "../state/viewState.js";
import type { ToggleKey } from "../state/viewState.js";
import { Controls } from "./Controls.js";

const counts = {
  explicit: 3,
  lexical: 2,
  semantic: 5,
  weak: 1,
  ghosts: 4,
  orphans: 6,
  stale: 7,
};

function renderControls(overrides: Partial<Parameters<typeof Controls>[0]> = {}) {
  const props = {
    view: initialViewState,
    counts,
    visibleNodeCount: 12,
    visibleEdgeCount: 9,
    settingsOpen: true,
    onToggle: vi.fn<(key: ToggleKey) => void>(),
    onZoomIn: vi.fn<() => void>(),
    onZoomOut: vi.fn<() => void>(),
    onFit: vi.fn<() => void>(),
    ...overrides,
  };
  render(<Controls {...props} />);
  return props;
}

const TOGGLE_CASES: readonly { testId: string; key: ToggleKey; label: string }[] = [
  { testId: "toggle-explicit", key: "explicit", label: "Explicit" },
  { testId: "toggle-lexical", key: "lexical", label: "Lexical" },
  { testId: "toggle-semantic", key: "semantic", label: "Semantic" },
  { testId: "toggle-weak", key: "weak", label: "Weak" },
  { testId: "toggle-ghosts", key: "ghosts", label: "Ghosts" },
  { testId: "toggle-arrows", key: "arrows", label: "Arrows" },
  { testId: "toggle-3d", key: "3d", label: "3D" },
  { testId: "toggle-motion", key: "motion", label: "Motion" },
  { testId: "toggle-orphans", key: "orphans", label: "Orphans" },
  { testId: "toggle-stale", key: "stale", label: "Stale" },
  { testId: "toggle-hide-orphans", key: "hide-orphans", label: "Hide orphans" },
];

describe("Controls toggles", () => {
  it("renders every toggle as a button with aria-pressed", () => {
    renderControls();
    for (const { testId, label } of TOGGLE_CASES) {
      const button = screen.getByTestId(testId);
      expect(button.tagName).toBe("BUTTON");
      expect(button).toHaveAttribute("aria-pressed");
      expect(button.textContent).toContain(label);
    }
  });

  it("reflects default pressed states (weak off, 2D default, motion on)", () => {
    renderControls();
    expect(screen.getByTestId("toggle-weak")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("toggle-explicit")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("toggle-3d")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("toggle-motion")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("toggle-arrows")).toHaveAttribute("aria-pressed", "false");
  });

  it("dispatches the right toggle key on click", () => {
    const props = renderControls();
    for (const { testId, key } of TOGGLE_CASES) {
      fireEvent.click(screen.getByTestId(testId));
      expect(props.onToggle, testId).toHaveBeenCalledWith(key);
    }
    expect(props.onToggle).toHaveBeenCalledTimes(TOGGLE_CASES.length);
  });

  it("shows live counts on the countable toggles", () => {
    renderControls();
    expect(screen.getByTestId("toggle-explicit").textContent).toContain("3");
    expect(screen.getByTestId("toggle-lexical").textContent).toContain("2");
    expect(screen.getByTestId("toggle-semantic").textContent).toContain("5");
    expect(screen.getByTestId("toggle-weak").textContent).toContain("1");
    expect(screen.getByTestId("toggle-ghosts").textContent).toContain("4");
    expect(screen.getByTestId("toggle-orphans").textContent).toContain("6");
    expect(screen.getByTestId("toggle-stale").textContent).toContain("7");
    expect(screen.getByTestId("toggle-hide-orphans").textContent).toContain("6");
  });
});

describe("Controls zoom and counts", () => {
  it("wires zoom-in, zoom-out and fit buttons", () => {
    const props = renderControls();
    fireEvent.click(screen.getByTestId("btn-zoom-in"));
    fireEvent.click(screen.getByTestId("btn-zoom-out"));
    fireEvent.click(screen.getByTestId("btn-fit"));
    expect(props.onZoomIn).toHaveBeenCalledTimes(1);
    expect(props.onZoomOut).toHaveBeenCalledTimes(1);
    expect(props.onFit).toHaveBeenCalledTimes(1);
  });

  it("shows visible node and edge counts as numbers only", () => {
    renderControls();
    const nodes = screen.getByTestId("visible-nodes").textContent ?? "";
    const edges = screen.getByTestId("visible-edges").textContent ?? "";
    expect(nodes).toMatch(/^\d+$/);
    expect(edges).toMatch(/^\d+$/);
    expect(nodes).toBe("12");
    expect(edges).toBe("9");
  });

  it("renders a group legend with swatches when group colours are given (finding 8)", () => {
    renderControls({
      groupColors: [
        { group: "docs", color: "#ffa970" },
        { group: "notes", color: "#7fe0d0" },
      ],
    });
    const legend = screen.getByTestId("group-legend");
    expect(legend.textContent).toContain("docs");
    expect(legend.textContent).toContain("notes");
    const swatches = legend.querySelectorAll("span");
    expect(swatches).toHaveLength(2);
    expect(swatches[0]).toHaveStyle({ backgroundColor: "#ffa970" });
  });

  it("renders no legend without group colours", () => {
    renderControls();
    expect(screen.queryByTestId("group-legend")).toBeNull();
  });

  it("explains what semantic edges are", () => {
    renderControls();
    expect(screen.getByText(/TF-IDF word vectors, not neural embeddings/)).toBeTruthy();
  });

  it("hides the settings panel while closed and shows it when open", () => {
    const baseProps = {
      view: initialViewState,
      counts,
      visibleNodeCount: 12,
      visibleEdgeCount: 9,
      onToggle: vi.fn<(key: ToggleKey) => void>(),
      onZoomIn: vi.fn<() => void>(),
      onZoomOut: vi.fn<() => void>(),
      onFit: vi.fn<() => void>(),
    };
    const { rerender } = render(<Controls {...baseProps} settingsOpen={false} />);
    const panel = screen.getByTestId("toggle-explicit").closest("#settings-panel");
    expect(panel).toHaveAttribute("hidden");
    rerender(<Controls {...baseProps} settingsOpen />);
    expect(panel).not.toHaveAttribute("hidden");
  });

  it("shows the motion toggle off state for a reduced-motion start", () => {
    renderControls({ view: { ...initialViewState, motion: false } });
    expect(screen.getByTestId("toggle-motion")).toHaveAttribute("aria-pressed", "false");
  });
});
