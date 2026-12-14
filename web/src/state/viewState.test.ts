import { describe, expect, it } from "vitest";
import {
  TOGGLE_KEYS,
  createInitialViewState,
  enabledEdgeTypes,
  initialViewState,
  isTogglePressed,
  viewReducer,
} from "./viewState.js";
import type { ToggleKey } from "./viewState.js";

describe("initialViewState", () => {
  it("defaults to the documented view: weak off, 2D canvas, motion on", () => {
    expect(initialViewState.showWeak).toBe(false);
    expect(initialViewState.showExplicit).toBe(true);
    expect(initialViewState.showLexical).toBe(true);
    expect(initialViewState.showSemantic).toBe(true);
    expect(initialViewState.showGhosts).toBe(true);
    expect(initialViewState.showArrows).toBe(false);
    expect(initialViewState.is3D).toBe(false);
    expect(initialViewState.motion).toBe(true);
    expect(initialViewState.orphansOnly).toBe(false);
    expect(initialViewState.staleOnly).toBe(false);
    expect(initialViewState.hideOrphans).toBe(false);
    expect(initialViewState.query).toBe("");
    expect(initialViewState.selectedId).toBeNull();
  });

  it("starts with motion off when reduced motion is preferred (finding 2)", () => {
    const reduced = createInitialViewState(true);
    expect(reduced.is3D).toBe(false);
    expect(reduced.motion).toBe(false);
    expect(reduced.showExplicit).toBe(initialViewState.showExplicit);
    expect(createInitialViewState(false)).toEqual(initialViewState);
  });

  it("pressed state matches the defaults for every toggle key", () => {
    const expected: Record<ToggleKey, boolean> = {
      explicit: true,
      lexical: true,
      semantic: true,
      weak: false,
      ghosts: true,
      arrows: false,
      "3d": false,
      motion: true,
      orphans: false,
      stale: false,
      "hide-orphans": false,
    };
    for (const key of TOGGLE_KEYS) {
      expect(isTogglePressed(initialViewState, key), key).toBe(expected[key]);
    }
  });
});

describe("viewReducer toggles", () => {
  it("flips exactly one toggle and preserves the rest", () => {
    const next = viewReducer(initialViewState, { type: "toggle", key: "weak" });
    expect(next.showWeak).toBe(true);
    expect({ ...next, showWeak: false }).toEqual(initialViewState);
  });

  it("flips a toggle back when applied twice", () => {
    const once = viewReducer(initialViewState, { type: "toggle", key: "motion" });
    expect(once.motion).toBe(false);
    const twice = viewReducer(once, { type: "toggle", key: "motion" });
    expect(twice.motion).toBe(true);
  });

  it("orphans toggles are mutually exclusive (finding 7)", () => {
    const orphans = viewReducer(initialViewState, { type: "toggle", key: "orphans" });
    expect(orphans.orphansOnly).toBe(true);
    expect(orphans.hideOrphans).toBe(false);
    const hide = viewReducer(orphans, { type: "toggle", key: "hide-orphans" });
    expect(hide.hideOrphans).toBe(true);
    expect(hide.orphansOnly).toBe(false);
    const back = viewReducer(hide, { type: "toggle", key: "orphans" });
    expect(back.orphansOnly).toBe(true);
    expect(back.hideOrphans).toBe(false);
    // Turning one off leaves the other as it was.
    const off = viewReducer(back, { type: "toggle", key: "orphans" });
    expect(off.orphansOnly).toBe(false);
    expect(off.hideOrphans).toBe(false);
  });

  it("every toggle key flips its own pressed state", () => {
    for (const key of TOGGLE_KEYS) {
      const before = isTogglePressed(initialViewState, key);
      const after = isTogglePressed(viewReducer(initialViewState, { type: "toggle", key }), key);
      expect(after, key).toBe(!before);
    }
  });
});

describe("viewReducer search and selection", () => {
  it("sets the query", () => {
    const next = viewReducer(initialViewState, { type: "set-query", query: "alpha" });
    expect(next.query).toBe("alpha");
    expect(next.selectedId).toBeNull();
  });

  it("selects and clears a node", () => {
    const selected = viewReducer(initialViewState, { type: "select", nodeId: "docs/a.md" });
    expect(selected.selectedId).toBe("docs/a.md");
    const cleared = viewReducer(selected, { type: "select", nodeId: null });
    expect(cleared.selectedId).toBeNull();
  });

  it("escape clears query and selection but keeps toggles", () => {
    let state = viewReducer(initialViewState, { type: "toggle", key: "weak" });
    state = viewReducer(state, { type: "set-query", query: "alpha" });
    state = viewReducer(state, { type: "select", nodeId: "docs/a.md" });
    const escaped = viewReducer(state, { type: "escape" });
    expect(escaped.query).toBe("");
    expect(escaped.selectedId).toBeNull();
    expect(escaped.showWeak).toBe(true);
  });
});

describe("enabledEdgeTypes", () => {
  it("reflects the four edge toggles", () => {
    expect(enabledEdgeTypes(initialViewState)).toEqual({
      explicit: true,
      lexical: true,
      semantic: true,
      weak: false,
    });
    const toggled = viewReducer(initialViewState, { type: "toggle", key: "semantic" });
    expect(enabledEdgeTypes(toggled).semantic).toBe(false);
  });
});
