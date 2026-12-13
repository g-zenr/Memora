import { AdditiveBlending, CanvasTexture, Sprite, SpriteMaterial } from "three";
import { parseHexColor, truncateLabel } from "./graphData.js";

/**
 * Shared glow/label sprites. One radial-gradient texture is shared by every
 * halo; materials are cached per colour (3D) and sprite canvases per colour
 * (2D), so per-frame rendering allocates nothing. Label textures are cached
 * per truncated title. Caches live at module level for the life of the page.
 */

let glowTexture: CanvasTexture | null = null;
const glowMaterials = new Map<string, SpriteMaterial>();
const labelMaterials = new Map<string, SpriteMaterial>();
const canvasGlowSprites = new Map<string, HTMLCanvasElement | null>();

export const GLOW_SPRITE_SIZE = 96;

function makeCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** White radial gradient (opaque centre, transparent edge), tinted per material. */
export function sharedGlowTexture(): CanvasTexture | null {
  if (glowTexture !== null) {
    return glowTexture;
  }
  const canvas = makeCanvas(128, 128);
  const ctx = canvas?.getContext("2d") ?? null;
  if (canvas === null || ctx === null) {
    return null;
  }
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(255,255,255,0.95)");
  gradient.addColorStop(0.25, "rgba(255,255,255,0.45)");
  gradient.addColorStop(0.55, "rgba(255,255,255,0.16)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  glowTexture = new CanvasTexture(canvas);
  return glowTexture;
}

/** Cached additive halo material for a node colour. */
export function glowMaterialFor(color: string): SpriteMaterial | null {
  const cached = glowMaterials.get(color);
  if (cached !== undefined) {
    return cached;
  }
  const texture = sharedGlowTexture();
  if (texture === null) {
    return null;
  }
  const material = new SpriteMaterial({
    map: texture,
    color,
    transparent: true,
    opacity: 0.65,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  glowMaterials.set(color, material);
  return material;
}

/** A halo sprite that never intercepts raycasts (picking stays on the sphere). */
export function glowSpriteFor(color: string): Sprite | null {
  const material = glowMaterialFor(color);
  if (material === null) {
    return null;
  }
  const sprite = new Sprite(material);
  sprite.raycast = (): void => undefined;
  // Keep halo/label sprites out of the library's fit-to-bbox traversal,
  // which recurses into children without a __graphObjType marker.
  Object.assign(sprite, { __graphObjType: "sprite" });
  return sprite;
}

/** Cached label material for a (truncated) title; text is drawn, never markup. */
export function labelMaterialFor(title: string): SpriteMaterial | null {
  const label = truncateLabel(title);
  if (label.length === 0) {
    return null;
  }
  const cached = labelMaterials.get(label);
  if (cached !== undefined) {
    return cached;
  }
  const canvas = makeCanvas(512, 112);
  const ctx = canvas?.getContext("2d") ?? null;
  if (canvas === null || ctx === null) {
    return null;
  }
  ctx.font = "600 40px system-ui, sans-serif";
  const textWidth = ctx.measureText(label).width;
  if (textWidth > 492) {
    const scaled = Math.max(18, Math.floor((40 * 492) / textWidth));
    ctx.font = `600 ${scaled}px system-ui, sans-serif`;
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0,0,0,0.9)";
  ctx.shadowBlur = 10;
  ctx.fillStyle = "rgba(240,240,235,0.95)";
  ctx.fillText(label, 10, 58);
  const texture = new CanvasTexture(canvas);
  const material = new SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
  });
  labelMaterials.set(label, material);
  return material;
}

/** A label sprite beside its node; never intercepts raycasts. */
export function labelSpriteFor(title: string): Sprite | null {
  const material = labelMaterialFor(title);
  if (material === null) {
    return null;
  }
  const sprite = new Sprite(material);
  sprite.raycast = (): void => undefined;
  Object.assign(sprite, { __graphObjType: "sprite" });
  return sprite;
}

/**
 * Pre-rendered 2D halo (tinted radial gradient) cached per colour. Returns
 * null outside a DOM canvas context, where callers simply draw the core.
 */
export function canvasGlowSpriteFor(color: string): HTMLCanvasElement | null {
  if (canvasGlowSprites.has(color)) {
    return canvasGlowSprites.get(color) ?? null;
  }
  const canvas = makeCanvas(GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
  const ctx = canvas?.getContext("2d") ?? null;
  if (canvas === null || ctx === null) {
    canvasGlowSprites.set(color, null);
    return null;
  }
  const rgb = parseHexColor(color) ?? { r: 180, g: 180, b: 180 };
  const half = GLOW_SPRITE_SIZE / 2;
  const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
  gradient.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},0.85)`);
  gradient.addColorStop(0.35, `rgba(${rgb.r},${rgb.g},${rgb.b},0.38)`);
  gradient.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
  canvasGlowSprites.set(color, canvas);
  return canvas;
}
