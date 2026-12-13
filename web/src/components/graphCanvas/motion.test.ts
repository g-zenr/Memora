import { describe, expect, it } from "vitest";
import {
  BOUND_RADIUS,
  boundedDriftAcceleration,
  clusterDriftBounds,
  createDriftForce,
  driftPhaseForId,
  engineSettingsForMotion,
} from "./motion.js";
import type { ForceNode } from "./graphData.js";

function makeNode(id: string, x: number, y: number, z = 0): ForceNode {
  return {
    id,
    title: id,
    source: id,
    group: "docs",
    snippet: "",
    stale: false,
    ghost: false,
    degree: 1,
    color: "#ffffff",
    val: 1,
    x,
    y,
    z,
    vx: 0,
    vy: 0,
    vz: 0,
  };
}

describe("boundedDriftAcceleration", () => {
  it("is deterministic per node id and differs across ids", () => {
    expect(driftPhaseForId("docs/a.md")).toEqual(driftPhaseForId("docs/a.md"));
    expect(driftPhaseForId("docs/b.md")).not.toEqual(driftPhaseForId("docs/a.md"));
  });

  it("keeps drifting at every tick (zero-mean over a period, never constant)", () => {
    const phase = driftPhaseForId("docs/a.md");
    const origin = { x: 0, y: 0, z: 0 };
    const samples = [0, 100, 200, 300].map((tick) =>
      boundedDriftAcceleration({ phase, tick, position: origin, hasZ: true }),
    );
    const magnitudes = samples.map((s) => Math.hypot(s.x, s.y, s.z));
    expect(Math.max(...magnitudes)).toBeGreaterThan(0.01);
    expect(new Set(magnitudes.map((m) => m.toFixed(6))).size).toBeGreaterThan(1);
  });

  it("pulls a far outlier back toward the centre", () => {
    const phase = driftPhaseForId("docs/far.md");
    const far = boundedDriftAcceleration({
      phase,
      tick: 10,
      position: { x: BOUND_RADIUS + 400, y: 0, z: 0 },
      hasZ: true,
    });
    expect(far.x).toBeLessThan(0);
  });

  it("stays bounded over a long simulated wander with velocity decay", () => {
    const phase = driftPhaseForId("docs/wander.md");
    const position = { x: 300, y: -200, z: 150 };
    const velocity = { x: 0, y: 0, z: 0 };
    let maxRadius = 0;
    for (let tick = 0; tick < 20000; tick += 1) {
      const a = boundedDriftAcceleration({ phase, tick, position, hasZ: true });
      velocity.x = (velocity.x + a.x) * 0.55;
      velocity.y = (velocity.y + a.y) * 0.55;
      velocity.z = (velocity.z + a.z) * 0.55;
      position.x += velocity.x;
      position.y += velocity.y;
      position.z += velocity.z;
      maxRadius = Math.max(maxRadius, Math.hypot(position.x, position.y, position.z));
    }
    expect(maxRadius).toBeLessThan(BOUND_RADIUS + 250);
  });

  it("ignores z in 2D", () => {
    const phase = driftPhaseForId("docs/a.md");
    const a = boundedDriftAcceleration({
      phase,
      tick: 5,
      position: { x: 10, y: 20, z: 9999 },
      hasZ: false,
    });
    expect(a.z).toBe(0);
  });
});

describe("createDriftForce", () => {
  it("moves nodes every tick without reallocating phases", () => {
    const nodes = [makeNode("a", 0, 0), makeNode("b", 50, -30, 20), makeNode("c", -80, 40, -10)];
    const force = createDriftForce();
    force.initialize?.(nodes);
    const before = nodes.map((n) => ({ x: n.x, y: n.y, z: n.z }));
    for (let tick = 0; tick < 120; tick += 1) {
      force(1);
      for (const node of nodes) {
        node.x += node.vx * 0.55;
        node.y += node.vy * 0.55;
        node.z += node.vz * 0.55;
      }
    }
    nodes.forEach((node, i) => {
      const start = before[i];
      if (start === undefined) {
        throw new Error("missing snapshot");
      }
      expect(Math.hypot(node.x - start.x, node.y - start.y)).toBeGreaterThan(0.5);
    });
  });

  it("still moves after 45 s worth of ticks (2700 ticks)", () => {
    const node = makeNode("late", 10, 10, 10);
    const force = createDriftForce();
    force.initialize?.([node]);
    for (let tick = 0; tick < 2700; tick += 1) {
      force(1);
      node.x += node.vx * 0.55;
      node.y += node.vy * 0.55;
      node.z += node.vz * 0.55;
    }
    const snapshot = { x: node.x, y: node.y, z: node.z };
    for (let tick = 0; tick < 180; tick += 1) {
      force(1);
      node.x += node.vx * 0.55;
      node.y += node.vy * 0.55;
      node.z += node.vz * 0.55;
    }
    expect(
      Math.hypot(node.x - snapshot.x, node.y - snapshot.y, node.z - snapshot.z),
    ).toBeGreaterThan(0.5);
  });
});

describe("cluster drift bounds (safe-rect framing)", () => {
  const cluster = [
    makeNode("c0", 100, 50, 10),
    makeNode("c1", 160, -30, -20),
    makeNode("c2", 60, 90, 40),
    makeNode("alone", 900, 900, 0),
  ];
  const [c0, c1, c2] = cluster;
  if (c0 === undefined || c1 === undefined || c2 === undefined) {
    throw new Error("fixture cluster missing nodes");
  }
  const links = [
    { source: c0, target: c1, type: "explicit" as const },
    { source: c1, target: c2, type: "explicit" as const },
  ];

  it("anchors the bound to the main cluster centroid and extents, ignoring outliers", () => {
    const bounds = clusterDriftBounds({ nodes: cluster, links });
    // Centroid of c0..c2 only (mainClusterNodeIds trims "alone").
    expect(bounds.center.x).toBeCloseTo((100 + 160 + 60) / 3);
    expect(bounds.center.y).toBeCloseTo((50 - 30 + 90) / 3);
    expect(bounds.radiusX).toBeGreaterThan(50);
    expect(bounds.radiusX).toBeLessThan(120);
    expect(bounds.radiusX).toBeLessThanOrEqual(BOUND_RADIUS);
    expect(bounds.radiusY).toBeLessThanOrEqual(BOUND_RADIUS);
  });

  it("falls back to the origin bound for an empty graph", () => {
    const bounds = clusterDriftBounds({ nodes: [], links: [] });
    expect(bounds.center).toEqual({ x: 0, y: 0, z: 0 });
    expect(bounds.radiusX).toBe(BOUND_RADIUS);
  });

  it("pulls a node beyond the ellipse back toward the cluster centre", () => {
    const bounds = clusterDriftBounds({ nodes: cluster, links });
    const phase = driftPhaseForId("c0");
    const east = boundedDriftAcceleration({
      phase,
      tick: 7,
      position: { x: bounds.center.x + bounds.radiusX * 3, y: bounds.center.y, z: bounds.center.z },
      hasZ: true,
      bounds,
    });
    expect(east.x).toBeLessThan(0);
    const north = boundedDriftAcceleration({
      phase,
      tick: 7,
      position: { x: bounds.center.x, y: bounds.center.y - bounds.radiusY * 3, z: bounds.center.z },
      hasZ: true,
      bounds,
    });
    expect(north.y).toBeGreaterThan(0);
  });

  it("keeps a wandering node inside the cluster ellipse over a long run", () => {
    const bounds = clusterDriftBounds({ nodes: cluster, links });
    const phase = driftPhaseForId("c1");
    const position = { x: bounds.center.x + 20, y: bounds.center.y - 10, z: bounds.center.z };
    const velocity = { x: 0, y: 0, z: 0 };
    let maxNormalized = 0;
    for (let tick = 0; tick < 20000; tick += 1) {
      const a = boundedDriftAcceleration({ phase, tick, position, hasZ: true, bounds });
      velocity.x = (velocity.x + a.x) * 0.55;
      velocity.y = (velocity.y + a.y) * 0.55;
      velocity.z = (velocity.z + a.z) * 0.55;
      position.x += velocity.x;
      position.y += velocity.y;
      position.z += velocity.z;
      const normalized = Math.hypot(
        (position.x - bounds.center.x) / bounds.radiusX,
        (position.y - bounds.center.y) / bounds.radiusY,
        (position.z - bounds.center.z) / bounds.radiusZ,
      );
      maxNormalized = Math.max(maxNormalized, normalized);
    }
    // The bound is soft (it fights the drift/velocity, it is not a clamp):
    // a node may overshoot the ellipse, but not by multiples of its size —
    // under the old origin bound this wander could reach far above the
    // framed cluster and behind the top bar.
    expect(maxNormalized).toBeLessThan(2.2);
  });

  it("createDriftForce applies setBounds bounds on later ticks", () => {
    const node = makeNode("east", 500, 0, 0);
    const force = createDriftForce();
    force.initialize?.([node]);
    force.setBounds?.({
      center: { x: 100, y: 0, z: 0 },
      radiusX: 60,
      radiusY: 60,
      radiusZ: 60,
    });
    force(1);
    expect(node.vx).toBeLessThan(0);
  });
});

describe("engineSettingsForMotion", () => {
  it("never cools down while motion is on", () => {
    const on = engineSettingsForMotion(true);
    expect(on.cooldownTime).toBe(Number.POSITIVE_INFINITY);
    expect(on.cooldownTicks).toBe(Number.POSITIVE_INFINITY);
    expect(on.d3AlphaDecay).toBe(0);
  });

  it("stops the engine immediately when motion is off", () => {
    const off = engineSettingsForMotion(false);
    expect(off.cooldownTicks).toBe(0);
    expect(off.cooldownTime).toBe(0);
    expect(off.warmupTicks).toBe(0);
  });
});
