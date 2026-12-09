import type { Graphics } from 'pixi.js';
import { edgeCornerIndices, hexCorners, hexToPixel } from '../core/hex';
import { DRY, type HexMap } from '../core/map';

const RIVER_COLOR = 0x4f86b8;

interface Vec {
  x: number;
  y: number;
}

interface Segment {
  from: Vec;
  fromDir: Vec;
  to: Vec;
  toDir: Vec;
  flow: number;
}

/**
 * Draws rivers: every dry tile whose outflow is at least `minFlow` (m³/s).
 *
 * Within a tile a river runs from where it enters (a point on the shared edge)
 * to a junction near the tile centre, then out across the edge towards its
 * downstream tile. Junctions and edge crossings are nudged by a per-tile hash,
 * and each piece is a cubic curve whose end tangents match its neighbours', so
 * the river winds smoothly instead of zig-zagging between tile centres.
 * Width grows with the square root of flow.
 */
export function drawRivers(g: Graphics, map: HexMap, size: number, minFlow: number): void {
  const isRiver = (i: number) => map.waterBody[i] === DRY && map.flow[i]! >= minFlow;
  const center = (i: number) => hexToPixel(map.q[i]!, map.r[i]!, size);

  const junction = (i: number): Vec => {
    const c = center(i);
    const a = hash(i, 1) * Math.PI * 2;
    const r = hash(i, 2) * 0.28 * size;
    return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
  };

  /** Where the river from i to its neighbour j crosses their shared edge, and its direction there. */
  const crossing = (i: number, j: number): { p: Vec; dir: Vec } => {
    const d = directionTo(map, i, j);
    const ci = center(i);
    const cj = center(j);
    const corners = hexCorners(ci.x, ci.y, size);
    const [a, b] = edgeCornerIndices(d);
    // Between 30% and 70% of the way along the edge.
    const t = 0.3 + 0.4 * hash(Math.min(i, j), Math.max(i, j) + 7);
    return {
      p: {
        x: corners[2 * a]! + (corners[2 * b]! - corners[2 * a]!) * t,
        y: corners[2 * a + 1]! + (corners[2 * b + 1]! - corners[2 * a + 1]!) * t,
      },
      dir: unit({ x: cj.x - ci.x, y: cj.y - ci.y }),
    };
  };

  // Upstream river tiles (dry or lake) feeding each tile; the largest is the main stem.
  const inflows = new Map<number, number[]>();
  for (let i = 0; i < map.count; i++) {
    const j = map.downstream[i]!;
    if (j < 0 || map.flow[i]! < minFlow || !isRiver(j)) continue;
    let list = inflows.get(j);
    if (!list) inflows.set(j, (list = []));
    list.push(i);
  }

  const segments: Segment[] = [];
  const falls: { at: Vec; width: number }[] = [];
  for (let j = 0; j < map.count; j++) {
    if (!isRiver(j)) continue;
    const J = junction(j);
    const k = map.downstream[j]!;
    const out = k >= 0 ? crossing(j, k) : null;
    const ins = (inflows.get(j) ?? []).sort((a, b) => map.flow[b]! - map.flow[a]!);
    const main = ins.length > 0 ? crossing(ins[0]!, j) : null;

    // Direction of flow through the junction.
    let dirJ: Vec;
    if (main && out) dirJ = unit({ x: out.p.x - main.p.x, y: out.p.y - main.p.y });
    else if (out) dirJ = unit({ x: out.p.x - J.x, y: out.p.y - J.y });
    else if (main) dirJ = unit({ x: J.x - main.p.x, y: J.y - main.p.y });
    else continue;

    for (const i of ins) {
      const c = crossing(i, j);
      segments.push({ from: c.p, fromDir: c.dir, to: J, toDir: dirJ, flow: map.flow[i]! });
    }
    if (out) segments.push({ from: J, fromDir: dirJ, to: out.p, toDir: out.dir, flow: map.flow[j]! });
    if (out && map.waterfall[j]! > 0) falls.push({ at: out.p, width: riverWidth(map.flow[j]!, minFlow, size) });
  }

  // Small rivers first so larger ones are drawn on top at confluences.
  segments.sort((a, b) => a.flow - b.flow);
  for (const s of segments) {
    const len = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y) / 3;
    const c1 = { x: s.from.x + s.fromDir.x * len, y: s.from.y + s.fromDir.y * len };
    const c2 = { x: s.to.x - s.toDir.x * len, y: s.to.y - s.toDir.y * len };
    // Sample the curve ourselves: Pixi's adaptive tessellation is tuned for pixel
    // units and gives visibly straight pieces at our km scale when zoomed in.
    g.moveTo(s.from.x, s.from.y);
    for (let k = 1; k <= CURVE_STEPS; k++) {
      const p = cubic(s.from, c1, c2, s.to, k / CURVE_STEPS);
      g.lineTo(p.x, p.y);
    }
    g.stroke({ width: riverWidth(s.flow, minFlow, size), color: RIVER_COLOR, cap: 'round', join: 'round' });
  }

  // Waterfalls: a white-water mark where the river leaves a hanging valley.
  for (const f of falls) {
    const r = Math.max(f.width * 1.1, size * 0.12);
    g.circle(f.at.x, f.at.y, r).fill(0xffffff).stroke({ width: r * 0.35, color: RIVER_COLOR });
  }
}

const CURVE_STEPS = 16;

function cubic(a: Vec, b: Vec, c: Vec, d: Vec, t: number): Vec {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * a.x + w1 * b.x + w2 * c.x + w3 * d.x,
    y: w0 * a.y + w1 * b.y + w2 * c.y + w3 * d.y,
  };
}

/** World-space width: thin for small rivers, growing with √flow, capped at a quarter tile. */
function riverWidth(flow: number, minFlow: number, size: number): number {
  return Math.min(0.45 * size, size * (0.06 + 0.05 * Math.sqrt(flow / minFlow)));
}

function directionTo(map: HexMap, i: number, j: number): number {
  for (let d = 0; d < 6; d++) if (map.neighbors[i * 6 + d] === j) return d;
  throw new Error(`tiles ${i} and ${j} are not neighbours`);
}

function unit(v: Vec): Vec {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
}

/** Deterministic pseudo-random number in [0, 1) from two integers. */
function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
