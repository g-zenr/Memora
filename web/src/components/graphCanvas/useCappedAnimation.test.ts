import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FRAME_INTERVAL_MS,
  TARGET_FPS,
  isDocumentActive,
  useCappedAnimation,
} from "./useCappedAnimation.js";
import type { AnimationGraphRef } from "./useCappedAnimation.js";

function fakeGraph() {
  return {
    pauseAnimation: vi.fn(() => undefined),
    resumeAnimation: vi.fn(() => undefined),
  };
}

/**
 * jsdom never reports focus (document.hasFocus() is always false there),
 * so model the browser's focus flag explicitly and flip it before
 * dispatching blur/focus, exactly as a real window would update it.
 */
function stubFocus(focused: { value: boolean }): void {
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused.value);
}

describe("capped animation loop", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("caps stepping at about 30 fps: one resume+pause per frame interval", () => {
    expect(TARGET_FPS).toBe(30);
    expect(FRAME_INTERVAL_MS).toBeGreaterThanOrEqual(30);
    expect(FRAME_INTERVAL_MS).toBeLessThanOrEqual(40);

    vi.useFakeTimers();
    stubFocus({ value: true });
    const graph = fakeGraph();
    const ref: AnimationGraphRef = { current: graph };
    renderHook(() => useCappedAnimation(ref));
    // Takeover pause on mount, then one immediate stepped frame.
    expect(graph.pauseAnimation).toHaveBeenCalledTimes(2);
    expect(graph.resumeAnimation).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(FRAME_INTERVAL_MS * 3);
    expect(graph.resumeAnimation).toHaveBeenCalledTimes(4);
    expect(graph.pauseAnimation).toHaveBeenCalledTimes(5);
  });

  it("stops all work while hidden and resumes when visible again", () => {
    vi.useFakeTimers();
    stubFocus({ value: true });
    const graph = fakeGraph();
    const ref: AnimationGraphRef = { current: graph };
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    renderHook(() => useCappedAnimation(ref));
    const resumesAtMount = graph.resumeAnimation.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(graph.resumeAnimation).toHaveBeenCalledTimes(resumesAtMount);

    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(FRAME_INTERVAL_MS * 2);
    expect(graph.resumeAnimation.mock.calls.length).toBeGreaterThan(resumesAtMount);
  });

  it("stops when the window loses focus and resumes on focus", () => {
    vi.useFakeTimers();
    const focused = { value: true };
    stubFocus(focused);
    const graph = fakeGraph();
    const ref: AnimationGraphRef = { current: graph };
    renderHook(() => useCappedAnimation(ref));
    focused.value = false;
    window.dispatchEvent(new Event("blur"));
    const resumesAfterBlur = graph.resumeAnimation.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(graph.resumeAnimation).toHaveBeenCalledTimes(resumesAfterBlur);

    focused.value = true;
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(FRAME_INTERVAL_MS);
    expect(graph.resumeAnimation.mock.calls.length).toBeGreaterThan(resumesAfterBlur);
  });

  it("clears the timer on unmount", () => {
    vi.useFakeTimers();
    const graph = fakeGraph();
    const ref: AnimationGraphRef = { current: graph };
    const { unmount } = renderHook(() => useCappedAnimation(ref));
    unmount();
    const resumes = graph.resumeAnimation.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(graph.resumeAnimation).toHaveBeenCalledTimes(resumes);
  });

  it("isDocumentActive requires a visible, focused document", () => {
    const doc = (hidden: boolean, focused: boolean) => ({
      hidden,
      hasFocus: () => focused,
    });
    expect(isDocumentActive(doc(false, true))).toBe(true);
    expect(isDocumentActive(doc(true, true))).toBe(false);
    expect(isDocumentActive(doc(false, false))).toBe(false);
  });
});
