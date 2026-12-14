import { useEffect } from "react";

/** Redraw/simulation cap: about 30 frames per second, never the display rate. */
export const TARGET_FPS = 30;
export const FRAME_INTERVAL_MS = Math.round(1000 / TARGET_FPS);

/**
 * The sliver of a force-graph instance the animation cap needs. Both the
 * 2D and 3D libraries expose these methods: `resumeAnimation()` draws one
 * frame synchronously and schedules the next `requestAnimationFrame`, and
 * `pauseAnimation()` cancels that scheduled frame. Resume-then-pause
 * therefore advances the library by exactly one frame (one simulation
 * tick plus one redraw) per call — which is how the cap works without
 * forking either library's loop.
 */
export type AnimationControllable = {
  pauseAnimation: () => unknown;
  resumeAnimation: () => unknown;
};

export type AnimationGraphRef = { current: AnimationControllable | undefined };

type DocumentActivityLike = {
  hidden: boolean;
  hasFocus: () => boolean;
};

/** Animation runs only while the tab is visible and the window is focused. */
export function isDocumentActive(doc: DocumentActivityLike): boolean {
  return !doc.hidden && doc.hasFocus();
}

/**
 * Take over a force-graph instance's animation loop and step it at
 * ~TARGET_FPS. Stops all stepping (and pauses the library) while the tab
 * is hidden or the window is unfocused, and resumes on visibility/focus
 * returning. The ref is read fresh on every step, so a renderer that
 * mounts into the ref late is picked up without re-running the effect.
 */
export function useCappedAnimation(graphRef: AnimationGraphRef): void {
  useEffect(() => {
    let timer: number | undefined;

    const step = (): void => {
      const graph = graphRef.current;
      if (graph !== undefined) {
        graph.resumeAnimation();
        graph.pauseAnimation();
      }
    };
    const start = (): void => {
      if (timer !== undefined) {
        return;
      }
      step();
      timer = window.setInterval(step, FRAME_INTERVAL_MS);
    };
    const stop = (): void => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
      graphRef.current?.pauseAnimation();
    };
    const sync = (): void => {
      if (isDocumentActive(document)) {
        start();
      } else {
        stop();
      }
    };

    // Take over from the library's own requestAnimationFrame loop first,
    // then step it ourselves while the document is active.
    graphRef.current?.pauseAnimation();
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
  }, [graphRef]);
}
