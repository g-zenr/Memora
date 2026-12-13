import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  AUTO_ROTATE_RESUME_DELAY_MS,
  FIT_MARGIN_PX,
  MAX_3D_CAMERA_DISTANCE,
  MIN_3D_CAMERA_DISTANCE,
  autoRotateResumeAt,
  canvasSafeInsets,
  controlsTarget,
  fitPaddingPx,
  fitTransform2D,
  fogRangeForDiagonal,
  focusCameraPosition,
  hasOrbitControlEvents,
  hasViewOffsetCamera,
  isAutoRotateActive,
  isLayoutSettled,
  isOrbitControlsLike,
  layoutDiagonal,
  safeRect,
  scaledCameraPosition,
  viewOffsetForSafeRect,
} from "./camera.js";

describe("scaledCameraPosition zoom clamp (finding 6)", () => {
  const target = { x: 0, y: 0, z: 0 };

  it("scales the offset for zoom in and out", () => {
    const camera = { x: 0, y: 0, z: 300 };
    expect(scaledCameraPosition({ cameraPosition: camera, target, factor: 1.3 })).toEqual({
      x: 0,
      y: 0,
      z: 300 / 1.3,
    });
    const zoomedOut = scaledCameraPosition({
      cameraPosition: camera,
      target,
      factor: 1 / 1.3,
    });
    expect(zoomedOut?.x).toBe(0);
    expect(zoomedOut?.z).toBeCloseTo(300 * 1.3);
  });

  it("never lets repeated zoom-in put the camera closer than the minimum", () => {
    let camera = { x: 30, y: 40, z: 0 }; // distance 50
    for (let i = 0; i < 30; i += 1) {
      const next = scaledCameraPosition({ cameraPosition: camera, target, factor: 1.3 });
      if (next === null) {
        throw new Error("expected a clamped camera position");
      }
      camera = next;
      const distance = Math.hypot(camera.x, camera.y, camera.z);
      expect(distance).toBeGreaterThanOrEqual(MIN_3D_CAMERA_DISTANCE);
    }
    expect(Math.hypot(camera.x, camera.y, camera.z)).toBeCloseTo(MIN_3D_CAMERA_DISTANCE);
  });

  it("clamps zoom-out at the maximum and rejects a zero offset", () => {
    const far = scaledCameraPosition({
      cameraPosition: { x: 0, y: 0, z: 9000 },
      target,
      factor: 1 / 1.3,
    });
    expect(far).toEqual({ x: 0, y: 0, z: MAX_3D_CAMERA_DISTANCE });
    expect(scaledCameraPosition({ cameraPosition: target, target, factor: 1.3 })).toBeNull();
  });

  it("works around a non-origin target", () => {
    expect(
      scaledCameraPosition({
        cameraPosition: { x: 100, y: 0, z: 100 },
        target: { x: 100, y: 0, z: 0 },
        factor: 2,
      }),
    ).toEqual({ x: 100, y: 0, z: 50 });
  });
});

describe("focusCameraPosition", () => {
  it("places the camera along the current direction at the focus distance", () => {
    expect(
      focusCameraPosition({
        cameraPosition: { x: 0, y: 0, z: 500 },
        target: { x: 0, y: 0, z: 0 },
        nodePosition: { x: 10, y: 20, z: 30 },
      }),
    ).toEqual({ x: 10, y: 20, z: 250 });
  });

  it("falls back to +z when the camera sits on the target", () => {
    expect(
      focusCameraPosition({
        cameraPosition: { x: 1, y: 2, z: 3 },
        target: { x: 1, y: 2, z: 3 },
        nodePosition: { x: 0, y: 0, z: 0 },
        distance: 100,
      }),
    ).toEqual({ x: 0, y: 0, z: 100 });
  });
});

describe("controlsTarget / isOrbitControlsLike", () => {
  it("reads a Vec3-like target and defaults to the origin", () => {
    expect(controlsTarget({ target: { x: 1, y: 2, z: 3 } })).toEqual({ x: 1, y: 2, z: 3 });
    expect(controlsTarget({ target: { x: 1 } })).toEqual({ x: 0, y: 0, z: 0 });
    expect(controlsTarget(null)).toEqual({ x: 0, y: 0, z: 0 });
    expect(controlsTarget(undefined)).toEqual({ x: 0, y: 0, z: 0 });
  });

  it("narrows orbit-controls-like values", () => {
    expect(isOrbitControlsLike({ autoRotate: true, autoRotateSpeed: 1 })).toBe(true);
    expect(isOrbitControlsLike({ autoRotate: "yes", autoRotateSpeed: 1 })).toBe(false);
    expect(isOrbitControlsLike(null)).toBe(false);
  });
});

describe("initial-fit settling helpers (fix a, finding 12)", () => {
  it("layoutDiagonal measures the bounding spread", () => {
    expect(layoutDiagonal([])).toBe(0);
    expect(
      layoutDiagonal([
        { x: 0, y: 0, z: 0 },
        { x: 3, y: 4, z: 0 },
      ]),
    ).toBe(5);
  });

  it("auto-rotate runs in motion, pauses on interaction, resumes after the delay", () => {
    expect(isAutoRotateActive({ motion: true, interacting: false, resumeAt: 0, now: 100 })).toBe(
      true,
    );
    expect(isAutoRotateActive({ motion: true, interacting: true, resumeAt: 0, now: 100 })).toBe(
      false,
    );
    expect(isAutoRotateActive({ motion: false, interacting: false, resumeAt: 0, now: 100 })).toBe(
      false,
    );
    const resumeAt = autoRotateResumeAt(1000);
    expect(resumeAt).toBe(1000 + AUTO_ROTATE_RESUME_DELAY_MS);
    expect(
      isAutoRotateActive({ motion: true, interacting: false, resumeAt, now: resumeAt - 1 }),
    ).toBe(false);
    expect(isAutoRotateActive({ motion: true, interacting: false, resumeAt, now: resumeAt })).toBe(
      true,
    );
  });

  it("narrows eventful orbit controls and scales fog with the layout", () => {
    const fake = {
      autoRotate: true,
      autoRotateSpeed: 1,
      addEventListener: (): void => undefined,
      removeEventListener: (): void => undefined,
    };
    expect(hasOrbitControlEvents(fake)).toBe(true);
    expect(hasOrbitControlEvents({ autoRotate: true, autoRotateSpeed: 1 })).toBe(false);
    const fog = fogRangeForDiagonal(1000);
    expect(fog.near).toBeGreaterThan(0);
    expect(fog.far).toBeGreaterThan(fog.near);
    expect(fogRangeForDiagonal(0).far).toBeGreaterThan(0);
  });

  it("reports settled only when the spread barely changes", () => {
    expect(isLayoutSettled(100, 101)).toBe(true);
    expect(isLayoutSettled(100, 100)).toBe(true);
    expect(isLayoutSettled(100, 150)).toBe(false);
    expect(isLayoutSettled(0, 100)).toBe(false);
    expect(isLayoutSettled(100, 0)).toBe(false);
  });
});

describe("safe-rect framing (top bar + filter panel)", () => {
  it("keeps the safe rect below the top bar and right of the filter panel at desktop size", () => {
    const insets = canvasSafeInsets({ width: 1280, height: 800 });
    expect(insets.left).toBe(300); // 276 panel + 12 dock offset + 12 gap
    expect(insets.top).toBeGreaterThanOrEqual(58); // top bar height
    const rect = safeRect({ width: 1280, height: 800, insets });
    expect(rect.x).toBeGreaterThanOrEqual(300);
    expect(rect.y).toBeGreaterThanOrEqual(58);
    expect(rect.x + rect.width).toBeLessThanOrEqual(1280);
    expect(rect.y + rect.height).toBeLessThanOrEqual(800);
  });

  it("keeps a usable safe rect on small viewports", () => {
    for (const size of [
      { width: 400, height: 300 },
      { width: 640, height: 480 },
      { width: 320, height: 240 },
    ]) {
      const rect = safeRect({ ...size, insets: canvasSafeInsets(size) });
      expect(rect.width, `${size.width}x${size.height}`).toBeGreaterThanOrEqual(80);
      expect(rect.height, `${size.width}x${size.height}`).toBeGreaterThanOrEqual(80);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("fitTransform2D maps the framed bbox inside the safe rect, centred on it", () => {
    const width = 1280;
    const height = 800;
    const nodes = [
      { x: -200, y: -120, r: 10 },
      { x: 180, y: 140, r: 10 },
      { x: 0, y: 0, r: 12 },
    ];
    const fit = fitTransform2D({ nodes, width, height });
    if (fit === null) {
      throw new Error("expected a fit transform");
    }
    const insets = canvasSafeInsets({ width, height });
    const rect = safeRect({ width, height, insets });
    const toScreen = (x: number, y: number) => ({
      x: (x - fit.center.x) * fit.zoom + width / 2,
      y: (y - fit.center.y) * fit.zoom + height / 2,
    });
    for (const node of nodes) {
      for (const [dx, dy] of [
        [-node.r, -node.r],
        [node.r, -node.r],
        [-node.r, node.r],
        [node.r, node.r],
      ] as const) {
        const screen = toScreen(node.x + dx, node.y + dy);
        expect(screen.x).toBeGreaterThanOrEqual(rect.x);
        expect(screen.x).toBeLessThanOrEqual(rect.x + rect.width);
        expect(screen.y).toBeGreaterThanOrEqual(rect.y);
        expect(screen.y).toBeLessThanOrEqual(rect.y + rect.height);
      }
    }
    // Bbox centre lands on the safe-rect centre, below/right of canvas centre.
    const centreScreen = toScreen(fit.target.x, fit.target.y);
    expect(centreScreen.x).toBeCloseTo(rect.cx);
    expect(centreScreen.y).toBeCloseTo(rect.cy);
    expect(rect.cx).toBeGreaterThan(width / 2);
    expect(fit.zoom).toBeGreaterThan(0);
  });

  it("fitTransform2D returns null for no nodes and clamps zoom for a single node", () => {
    expect(fitTransform2D({ nodes: [], width: 1280, height: 800 })).toBeNull();
    const single = fitTransform2D({ nodes: [{ x: 5, y: 5, r: 4 }], width: 1280, height: 800 });
    expect(single?.zoom).toBeLessThanOrEqual(8);
  });

  it("fitPaddingPx reserves the safe-rect fraction for the 3D fit", () => {
    const padding = fitPaddingPx({ width: 1280, height: 800 });
    const fraction = 1 - (2 * padding) / 800;
    const rect = safeRect({
      width: 1280,
      height: 800,
      insets: canvasSafeInsets({ width: 1280, height: 800 }),
    });
    expect(fraction).toBeCloseTo(Math.min(rect.width / 1280, rect.height / 800));
    expect(padding).toBeGreaterThan(FIT_MARGIN_PX);
  });

  it("viewOffsetForSafeRect projects the target onto the safe-rect centre (three.js)", () => {
    const width = 1280;
    const height = 800;
    const insets = canvasSafeInsets({ width, height });
    const rect = safeRect({ width, height, insets, margin: 0 });
    const camera = new PerspectiveCamera(55, width / height, 1, 5000);
    camera.position.set(0, 0, 500);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const params = viewOffsetForSafeRect({ width, height, insets });
    camera.setViewOffset(
      params.fullWidth,
      params.fullHeight,
      params.x,
      params.y,
      params.width,
      params.height,
    );
    camera.updateProjectionMatrix();
    const ndc = new Vector3(0, 0, 0).project(camera);
    const screenX = ((ndc.x + 1) * width) / 2;
    const screenY = ((1 - ndc.y) * height) / 2;
    expect(screenX).toBeCloseTo(rect.cx, 3);
    expect(screenY).toBeCloseTo(rect.cy, 3);
  });

  it("hasViewOffsetCamera narrows three-like cameras", () => {
    expect(hasViewOffsetCamera(new PerspectiveCamera())).toBe(true);
    expect(hasViewOffsetCamera({ setViewOffset: "no" })).toBe(false);
    expect(hasViewOffsetCamera(null)).toBe(false);
  });
});
