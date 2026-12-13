import type { NodePosition } from "../../domain/types.js";

export type OrbitControlsLike = {
  autoRotate: boolean;
  autoRotateSpeed: number;
};

export function isOrbitControlsLike(value: unknown): value is OrbitControlsLike {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return (
    "autoRotate" in value &&
    typeof value.autoRotate === "boolean" &&
    "autoRotateSpeed" in value &&
    typeof value.autoRotateSpeed === "number"
  );
}

export type OrbitControlsEventsLike = OrbitControlsLike & {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

/** OrbitControlsLike plus the 'start'/'end' interaction events we subscribe to. */
export function hasOrbitControlEvents(value: unknown): value is OrbitControlsEventsLike {
  if (!isOrbitControlsLike(value)) {
    return false;
  }
  return (
    "addEventListener" in value &&
    typeof value.addEventListener === "function" &&
    "removeEventListener" in value &&
    typeof value.removeEventListener === "function"
  );
}

/** How long after a camera interaction auto-rotation stays paused. */
export const AUTO_ROTATE_RESUME_DELAY_MS = 3000;

export function autoRotateResumeAt(now: number): number {
  return now + AUTO_ROTATE_RESUME_DELAY_MS;
}

/** Slow orbit runs only in motion, never while the user is interacting. */
export function isAutoRotateActive({
  motion,
  interacting,
  resumeAt,
  now,
}: {
  motion: boolean;
  interacting: boolean;
  resumeAt: number;
  now: number;
}): boolean {
  return motion && !interacting && now >= resumeAt;
}

/**
 * Depth-cue fog range for a layout of the given bounding diagonal: near
 * nodes stay crisp while the far side of the cloud fades into the background.
 */
export function fogRangeForDiagonal(diagonal: number): { near: number; far: number } {
  const safe = Math.max(1, diagonal);
  return { near: safe * 0.55, far: safe * 2.4 };
}

function isVec3Like(value: unknown): value is NodePosition {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return (
    "x" in value &&
    typeof value.x === "number" &&
    "y" in value &&
    typeof value.y === "number" &&
    "z" in value &&
    typeof value.z === "number"
  );
}

export function controlsTarget(controls: unknown): NodePosition {
  if (typeof controls === "object" && controls !== null && "target" in controls) {
    const target: unknown = controls.target;
    if (isVec3Like(target)) {
      return { x: target.x, y: target.y, z: target.z };
    }
  }
  return { x: 0, y: 0, z: 0 };
}

/** Closest the 3D camera may get to its target (finding 6). */
export const MIN_3D_CAMERA_DISTANCE = 30;
export const MAX_3D_CAMERA_DISTANCE = 10000;

/**
 * Camera position after scaling the target->camera offset by `1/factor`
 * (factor > 1 zooms in), with the resulting distance clamped to
 * [MIN_3D_CAMERA_DISTANCE, MAX_3D_CAMERA_DISTANCE] so repeated zoom-in
 * clicks cannot put the camera inside the node cloud. Returns null when
 * there is no usable offset.
 */
export function scaledCameraPosition({
  cameraPosition: camera,
  target,
  factor,
}: {
  cameraPosition: NodePosition;
  target: NodePosition;
  factor: number;
}): NodePosition | null {
  const offset = {
    x: camera.x - target.x,
    y: camera.y - target.y,
    z: camera.z - target.z,
  };
  const length = Math.hypot(offset.x, offset.y, offset.z);
  if (length === 0 || factor === 0) {
    return null;
  }
  const distance = Math.min(
    MAX_3D_CAMERA_DISTANCE,
    Math.max(MIN_3D_CAMERA_DISTANCE, length / factor),
  );
  const scale = distance / length;
  return {
    x: target.x + offset.x * scale,
    y: target.y + offset.y * scale,
    z: target.z + offset.z * scale,
  };
}

/** Camera position looking at a node from the current viewing direction. */
export function focusCameraPosition({
  cameraPosition: camera,
  target,
  nodePosition,
  distance = 220,
}: {
  cameraPosition: NodePosition;
  target: NodePosition;
  nodePosition: NodePosition;
  distance?: number;
}): NodePosition {
  const offset = {
    x: camera.x - target.x,
    y: camera.y - target.y,
    z: camera.z - target.z,
  };
  const length = Math.hypot(offset.x, offset.y, offset.z);
  const direction =
    length === 0
      ? { x: 0, y: 0, z: 1 }
      : { x: offset.x / length, y: offset.y / length, z: offset.z / length };
  return {
    x: nodePosition.x + direction.x * distance,
    y: nodePosition.y + direction.y * distance,
    z: nodePosition.z + direction.z * distance,
  };
}

export type CanvasSafeInsets = { top: number; left: number; right: number; bottom: number };

/**
 * Clearances of the usable canvas area: below the top bar (which overlays
 * the canvas, search box included) and to the right of the open filter
 * panel (276 px wide at 12 px from the left, plus a 12 px gap). The bottom
 * clearance keeps the cluster clear of the stats line / zoom controls.
 * On narrow viewports the left clearance shrinks so the safe area stays
 * usable; the values are exposed here so Fit, the 3D view offset and the
 * drift bound all share one definition of "inside the canvas".
 */
export function canvasSafeInsets({
  width,
  height,
}: {
  width: number;
  height: number;
}): CanvasSafeInsets {
  let left = Math.min(300, Math.max(16, width * 0.45));
  let top = 68;
  const right = 16;
  const bottom = 56;
  if (width - left - right < 160) {
    left = Math.max(8, width - 160 - right);
  }
  if (height - top - bottom < 160) {
    top = Math.max(8, height - 160 - bottom);
  }
  return { top, left, right, bottom };
}

/** Extra margin inside the safe rect so halos/labels stay clear of the chrome. */
export const FIT_MARGIN_PX = 20;

export type SafeRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
};

export function safeRect({
  width,
  height,
  insets,
  margin = FIT_MARGIN_PX,
}: {
  width: number;
  height: number;
  insets: CanvasSafeInsets;
  margin?: number;
}): SafeRect {
  const x = insets.left + margin;
  const y = insets.top + margin;
  const safeWidth = Math.max(1, width - insets.left - insets.right - margin * 2);
  const safeHeight = Math.max(1, height - insets.top - insets.bottom - margin * 2);
  return {
    x,
    y,
    width: safeWidth,
    height: safeHeight,
    cx: x + safeWidth / 2,
    cy: y + safeHeight / 2,
  };
}

export type FitTransform2D = {
  /** Graph point to pass to centerAt() so the bbox centre lands on the safe-rect centre. */
  center: NodePosition;
  /** Bounding-box centre of the framed nodes. */
  target: NodePosition;
  zoom: number;
};

const MIN_FIT_ZOOM = 0.01;
const MAX_FIT_ZOOM = 8;

/**
 * 2D fit inside the safe rect: the framed nodes' bounding box (node radii
 * included) is scaled to fit the safe rect and its centre is placed on the
 * safe-rect centre, not the canvas centre — so the cluster sits below the
 * top bar and right of the filter panel instead of behind them.
 */
export function fitTransform2D({
  nodes,
  width,
  height,
  insets = canvasSafeInsets({ width, height }),
}: {
  nodes: readonly { x: number; y: number; r: number }[];
  width: number;
  height: number;
  insets?: CanvasSafeInsets;
}): FitTransform2D | null {
  if (nodes.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    minX = Math.min(minX, node.x - node.r);
    maxX = Math.max(maxX, node.x + node.r);
    minY = Math.min(minY, node.y - node.r);
    maxY = Math.max(maxY, node.y + node.r);
  }
  const rect = safeRect({ width, height, insets });
  const extentW = maxX - minX;
  const extentH = maxY - minY;
  const candidates: number[] = [];
  if (extentW > 0) {
    candidates.push(rect.width / extentW);
  }
  if (extentH > 0) {
    candidates.push(rect.height / extentH);
  }
  const zoom = Math.min(
    MAX_FIT_ZOOM,
    Math.max(MIN_FIT_ZOOM, candidates.length > 0 ? Math.min(...candidates) : 1),
  );
  const target: NodePosition = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: 0 };
  return {
    target,
    zoom,
    center: {
      x: target.x - (rect.cx - width / 2) / zoom,
      y: target.y - (rect.cy - height / 2) / zoom,
      z: 0,
    },
  };
}

/**
 * Padding (px, library convention) for the 3D zoomToFit so the framed bbox
 * fits the safe rect: the library shrinks the effective field of view by
 * `1 - 2*padding/height`, so padding is chosen from the smaller of the
 * safe rect's width/height fractions.
 */
export function fitPaddingPx({
  width,
  height,
  insets = canvasSafeInsets({ width, height }),
}: {
  width: number;
  height: number;
  insets?: CanvasSafeInsets;
}): number {
  if (width <= 0 || height <= 0) {
    return 40;
  }
  const rect = safeRect({ width, height, insets });
  const fraction = Math.min(rect.width / width, rect.height / height);
  return Math.max(0, ((1 - fraction) * height) / 2);
}

export type ViewOffsetParams = {
  fullWidth: number;
  fullHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * three.js PerspectiveCamera.setViewOffset parameters that shift the
 * projection so the optical-axis point (the controls target, i.e. the
 * framed cluster centre after zoomToFit) renders at the safe-rect centre
 * instead of the canvas centre. Because the offset lives in the camera
 * frustum it survives auto-rotation: the cluster stays below the top bar
 * and clear of the filter panel while the camera orbits.
 */
export function viewOffsetForSafeRect({
  width,
  height,
  insets = canvasSafeInsets({ width, height }),
}: {
  width: number;
  height: number;
  insets?: CanvasSafeInsets;
}): ViewOffsetParams {
  const rect = safeRect({ width, height, insets, margin: 0 });
  return {
    fullWidth: width,
    fullHeight: height,
    x: width / 2 - rect.cx,
    y: height / 2 - rect.cy,
    width,
    height,
  };
}

export type ViewOffsetCameraLike = {
  setViewOffset: (
    fullWidth: number,
    fullHeight: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => void;
};

/** Apply viewOffsetForSafeRect params to a camera-like value; false when unsupported. */
export function applyViewOffsetToCamera(camera: unknown, params: ViewOffsetParams): boolean {
  if (!hasViewOffsetCamera(camera)) {
    return false;
  }
  camera.setViewOffset(
    params.fullWidth,
    params.fullHeight,
    params.x,
    params.y,
    params.width,
    params.height,
  );
  return true;
}

export function hasViewOffsetCamera(value: unknown): value is ViewOffsetCameraLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "setViewOffset" in value &&
    typeof value.setViewOffset === "function"
  );
}

/** Bounding-box diagonal of the current node positions (layout spread). */
export function layoutDiagonal(positions: readonly NodePosition[]): number {
  if (positions.length === 0) {
    return 0;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const position of positions) {
    minX = Math.min(minX, position.x);
    minY = Math.min(minY, position.y);
    minZ = Math.min(minZ, position.z);
    maxX = Math.max(maxX, position.x);
    maxY = Math.max(maxY, position.y);
    maxZ = Math.max(maxZ, position.z);
  }
  return Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
}

/**
 * The layout has settled when its spread barely changed between samples.
 * Used for the one-off initial fit (fix a): fit after the cloud stops
 * expanding, not on a fixed early timer while nodes are still spreading.
 */
export function isLayoutSettled(previous: number, current: number): boolean {
  if (current <= 0) {
    return false;
  }
  if (previous <= 0) {
    return false;
  }
  return Math.abs(current - previous) / current < 0.02;
}
