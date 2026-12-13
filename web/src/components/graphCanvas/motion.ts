import { fnv1aHash } from "../../domain/graph.js";
import type { NodePosition } from "../../domain/types.js";
import { mainClusterNodeIds } from "./graphData.js";
import type { ForceLink, ForceNode } from "./graphData.js";

/**
 * Perpetual, bounded drift for the force simulation.
 *
 * A settled force layout stops moving on its own, so motion needs its own
 * source. Each node gets a small sinusoidal acceleration from a deterministic
 * per-node phase (two frequencies per axis). The acceleration is zero-mean
 * over its period, and a weak spring to the bound centre plus a stronger
 * bound past the bound ellipsoid (see DriftBounds) keep every node inside
 * a fixed area forever: the graph wanders gently but can neither expand
 * nor fly apart. The library's
 * velocity decay damps each tick, so a node moves a few world units a second
 * — visible, never jittery. Phases are precomputed once per node in
 * `initialize`; the per-tick path allocates nothing.
 */

export const DRIFT_AMPLITUDE = 0.06;
export const CENTER_SPRING = 0.00015;
export const BOUND_RADIUS = 450;
export const BOUND_STIFFNESS = 0.01;
/**
 * Many-body charge strength. The library default (-30) flings this graph
 * thousands of units wide so nodes render a couple of pixels across; a
 * gentle charge lets links hold a compact cluster that fills the canvas.
 */
export const CHARGE_STRENGTH = -2;

type ChargeForceLike = { strength: (value: number) => unknown };

function isChargeForceLike(value: unknown): value is ChargeForceLike {
  // d3 forces are functions with methods attached, not plain objects.
  if ((typeof value !== "object" || value === null) && typeof value !== "function") {
    return false;
  }
  return "strength" in value && typeof value.strength === "function";
}

/** Set the many-body charge strength on a library force, when it supports it. */
export function setChargeStrength(force: unknown, strength: number): boolean {
  if (!isChargeForceLike(force)) {
    return false;
  }
  force.strength(strength);
  return true;
}

/**
 * Elliptical drift bound: a centre plus per-axis radii. The old spherical
 * bound around the origin let the fitted cluster (whose centre is offset
 * into the safe rect, and whose radius is set by the fit) drift up behind
 * the top bar after a minute of motion. Anchoring the bound to the main
 * cluster's own centroid/extents keeps every framed node inside roughly
 * the framed area however long the drift runs.
 */
export type DriftBounds = {
  center: NodePosition;
  radiusX: number;
  radiusY: number;
  radiusZ: number;
};

export const DEFAULT_DRIFT_BOUNDS: DriftBounds = {
  center: { x: 0, y: 0, z: 0 },
  radiusX: BOUND_RADIUS,
  radiusY: BOUND_RADIUS,
  radiusZ: BOUND_RADIUS,
};

const MIN_CLUSTER_RADIUS = 60;

/**
 * Drift bound fitted to the main cluster (same framing mainClusterNodeIds
 * uses for Fit): centroid plus per-axis extents padded by 8% + 8 units and
 * clamped to [MIN_CLUSTER_RADIUS, BOUND_RADIUS]. Nodes outside the framed
 * cluster (trimmed outliers) may sit outside the ellipsoid; the bound only
 * pulls them back once the ellipse is exceeded, it does not crush them in.
 */
export function clusterDriftBounds({
  nodes,
  links,
}: {
  nodes: readonly ForceNode[];
  links: readonly ForceLink[];
}): DriftBounds {
  if (nodes.length === 0) {
    return DEFAULT_DRIFT_BOUNDS;
  }
  const framed = mainClusterNodeIds({ nodes, links });
  const members = nodes.filter((node) => framed.has(node.id));
  const effective = members.length > 0 ? members : nodes;
  const center = { x: 0, y: 0, z: 0 };
  for (const node of effective) {
    center.x += node.x;
    center.y += node.y;
    center.z += node.z;
  }
  center.x /= effective.length;
  center.y /= effective.length;
  center.z /= effective.length;
  let extentX = 0;
  let extentY = 0;
  let extentZ = 0;
  for (const node of effective) {
    extentX = Math.max(extentX, Math.abs(node.x - center.x));
    extentY = Math.max(extentY, Math.abs(node.y - center.y));
    extentZ = Math.max(extentZ, Math.abs(node.z - center.z));
  }
  const clampRadius = (extent: number): number =>
    Math.min(BOUND_RADIUS, Math.max(MIN_CLUSTER_RADIUS, extent * 1.08 + 8));
  return {
    center,
    radiusX: clampRadius(extentX),
    radiusY: clampRadius(extentY),
    radiusZ: clampRadius(extentZ),
  };
}

export type DriftPhase = {
  phaseX: number;
  phaseY: number;
  phaseZ: number;
  freqX: number;
  freqY: number;
  freqZ: number;
};

export type DriftAcceleration = NodePosition;

/** Deterministic drift phase/frequencies for a node id. */
export function driftPhaseForId(id: string): DriftPhase {
  let hash = fnv1aHash(id);
  const next = (): number => {
    hash = Math.imul(hash ^ (hash >>> 15), 2246822519);
    hash ^= hash >>> 13;
    return (hash >>> 0) / 4294967295;
  };
  const twoPi = Math.PI * 2;
  return {
    phaseX: next() * twoPi,
    phaseY: next() * twoPi,
    phaseZ: next() * twoPi,
    freqX: 0.008 + next() * 0.008,
    freqY: 0.008 + next() * 0.008,
    freqZ: 0.008 + next() * 0.008,
  };
}

/**
 * Acceleration for one node at one tick: sinusoidal drift plus the weak
 * centre spring plus the hard bound. `hasZ` is false in 2D, where the z
 * components come back zero and are never applied.
 */
export function boundedDriftAcceleration(args: {
  phase: DriftPhase;
  tick: number;
  position: NodePosition;
  hasZ: boolean;
  bounds?: DriftBounds;
}): DriftAcceleration {
  const out: DriftAcceleration = { x: 0, y: 0, z: 0 };
  writeBoundedDriftAcceleration({ ...args, out });
  return out;
}

/** Allocation-free form of boundedDriftAcceleration for the per-tick force. */
export function writeBoundedDriftAcceleration({
  phase,
  tick,
  position,
  hasZ,
  bounds = DEFAULT_DRIFT_BOUNDS,
  out,
}: {
  phase: DriftPhase;
  tick: number;
  position: NodePosition;
  hasZ: boolean;
  bounds?: DriftBounds;
  out: DriftAcceleration;
}): void {
  const driftX = DRIFT_AMPLITUDE * Math.sin(phase.phaseX + tick * phase.freqX);
  const driftY = DRIFT_AMPLITUDE * Math.sin(phase.phaseY + tick * phase.freqY);
  const driftZ = hasZ ? DRIFT_AMPLITUDE * Math.sin(phase.phaseZ + tick * phase.freqZ) : 0;

  const dx = position.x - bounds.center.x;
  const dy = position.y - bounds.center.y;
  const dz = hasZ ? position.z - bounds.center.z : 0;
  let boundX = 0;
  let boundY = 0;
  let boundZ = 0;
  const nx = dx / bounds.radiusX;
  const ny = dy / bounds.radiusY;
  const nz = hasZ ? dz / bounds.radiusZ : 0;
  const normalized = Math.hypot(nx, ny, nz);
  const worldDistance = Math.hypot(dx, dy, dz);
  if (normalized > 1 && worldDistance > 0) {
    // Overshoot past the ellipsoid, converted back to world units by the
    // mean radius so stiffness matches the old spherical bound's behaviour.
    const meanRadius = (bounds.radiusX + bounds.radiusY + bounds.radiusZ) / 3;
    const excess = (normalized - 1) * meanRadius * BOUND_STIFFNESS;
    boundX = (-dx / worldDistance) * excess;
    boundY = (-dy / worldDistance) * excess;
    boundZ = hasZ ? (-dz / worldDistance) * excess : 0;
  }

  out.x = driftX - dx * CENTER_SPRING + boundX;
  out.y = driftY - dy * CENTER_SPRING + boundY;
  out.z = driftZ - dz * CENTER_SPRING + boundZ;
}

export type DriftForce = ((alpha: number) => void) & {
  initialize?: (nodes: readonly ForceNode[]) => void;
  setBounds?: (bounds: DriftBounds) => void;
};

/**
 * A d3 force applying boundedDriftAcceleration to every node each tick.
 * Safe to register with both the 2D and 3D libraries: in 2D the nodes carry
 * no meaningful z, so z is left untouched.
 */
export function createDriftForce(): DriftForce {
  const phases = new Map<ForceNode, DriftPhase>();
  const scratch: DriftAcceleration = { x: 0, y: 0, z: 0 };
  let tick = 0;
  let bounds: DriftBounds = DEFAULT_DRIFT_BOUNDS;
  const force = ((alpha: number): void => {
    tick += 1;
    const scale = Math.min(1, Math.max(0.05, alpha));
    for (const [node, phase] of phases) {
      const hasZ = typeof node.z === "number" && Number.isFinite(node.z);
      scratch.x = node.x ?? 0;
      scratch.y = node.y ?? 0;
      scratch.z = hasZ ? node.z : 0;
      writeBoundedDriftAcceleration({ phase, tick, position: scratch, hasZ, bounds, out: scratch });
      node.vx = (node.vx ?? 0) + scratch.x * scale;
      node.vy = (node.vy ?? 0) + scratch.y * scale;
      if (hasZ) {
        node.vz = (node.vz ?? 0) + scratch.z * scale;
      }
    }
  }) as DriftForce;
  force.initialize = (nodes: readonly ForceNode[]): void => {
    phases.clear();
    for (const node of nodes) {
      phases.set(node, driftPhaseForId(typeof node.id === "string" ? node.id : String(node.id)));
    }
  };
  force.setBounds = (next: DriftBounds): void => {
    bounds = next;
  };
  return force;
}

/** Engine settings for a renderer: run forever in motion, freeze when off. */
export function engineSettingsForMotion(motion: boolean): {
  warmupTicks: number;
  cooldownTicks: number;
  cooldownTime: number;
  d3AlphaDecay: number;
} {
  if (!motion) {
    return { warmupTicks: 0, cooldownTicks: 0, cooldownTime: 0, d3AlphaDecay: 0.02 };
  }
  return {
    warmupTicks: 20,
    cooldownTicks: Number.POSITIVE_INFINITY,
    cooldownTime: Number.POSITIVE_INFINITY,
    d3AlphaDecay: 0,
  };
}
