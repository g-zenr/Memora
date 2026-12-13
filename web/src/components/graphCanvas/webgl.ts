/**
 * True when a WebGL context can be created (fix c). Three.js throws/blanks
 * without it, so GraphCanvas falls back to the 2D renderer up front.
 */
export function isWebGLAvailable(): boolean {
  try {
    if (typeof document === "undefined") {
      return false;
    }
    const canvas = document.createElement("canvas");
    return canvas.getContext("webgl2") !== null || canvas.getContext("webgl") !== null;
  } catch {
    return false;
  }
}
