import { Soil } from './gen/soil';
import { edgeCornerIndices, hexCorners, hexToPixel, pixelToHex } from './hex';
import type { HexMap } from './map';
import { hash } from './riverGeometry';
import { smoothstep } from './math';

/**
 * Drawn shorelines. A tile is land or water, but the water's edge is drawn as a
 * straightened version of the zig-zag hex boundary: each corner on the boundary
 * moves part of the way towards the midpoint of its neighbours along the coast,
 * and a little inland, so the shore mostly lies just inside the land tiles (a
 * boat pulled up on the shore is on a land tile) but cuts slightly into the
 * water tile at the coast's inward corners. Shores are straight segments, a
 * little jagged on rocky, steep coasts.
 *
 * Every boundary corner is shared by exactly two shore edges, which both end at
 * its moved point, so the shoreline runs on unbroken.
 */

/** How far each boundary corner moves towards the midpoint of its two neighbours along the coast (share). */
const STRAIGHTEN = 0.4;
/** And how far inland after that (share of the centre-to-corner size)… */
const INSET = 0.11;
/** …varying by this much either way from corner to corner. */
const INSET_SPREAD = 0.04;
/** Jagged points per edge: none on smooth coasts, up to this many on rugged. */
const MAX_JAGS = 2;
/** Jag amplitude (share of the centre-to-edge distance): on smooth and on rugged coasts. */
const JAG_SMOOTH = 0.05;
const JAG_RUGGED = 0.16;
/** Jagged points stay between this far into the water tile and this far into the land tile (share of the centre-to-edge distance). */
const MIN_DEPTH = -0.15;
const MAX_DEPTH = 0.42;

/** How rough each soil makes a shore, 0–1. */
const SOIL_ROUGHNESS: Record<number, number> = {
  [Soil.ROCK]: 1,
  [Soil.MORAINE]: 0.8,
  [Soil.TILL]: 0.6,
  [Soil.RESIDUAL]: 0.5,
  [Soil.OUTWASH]: 0.3,
  [Soil.PEAT]: 0.2,
  [Soil.LAKE_CLAY]: 0.15,
  [Soil.MARINE_CLAY]: 0.15,
  [Soil.ALLUVIUM]: 0.1,
  [Soil.BEACH]: 0.1,
};
/** Rise from the water to the tile (m per km) at which slope alone makes a shore fully rugged. */
const STEEP_M_PER_KM = 60;
const GENTLE_M_PER_KM = 5;

/** One land tile's edge facing water: the edge itself and the shoreline inside it. */
export interface ShoreEdge {
  /** The land tile and the direction (DIRECTIONS order) of the water tile. */
  tile: number;
  dir: number;
  water: number;
  /** Points along the tile edge, flat x,y pairs, from corner to corner. */
  outer: number[];
  /** The shoreline in full detail, as many points as `outer`, each inland of its partner. */
  inner: number[];
  /** The same without the jagged points: a straight line between its ends. */
  base: number[];
  /** Unit normal of the tile edge, pointing into the land tile. */
  normal: { x: number; y: number };
  /** Whether each end of the shoreline lies in a water tile (the shore cuts into the water there). */
  seaward: [boolean, boolean];
  /** Order in which each point's jag appears as detail grows (0 first); -1 for the two ends. */
  rank: number[];
}

/**
 * The shoreline drawn at a level of detail: `inset` (0–1) moves it from the
 * tile edge to its place inside the tile, and `jag(rank)` (0–1) brings in each
 * jagged point by its rank. With inset 0 the shore is the tile edge itself.
 */
export function shoreLine(e: ShoreEdge, inset: number, jag: (rank: number) => number): number[] {
  const out = new Array<number>(e.inner.length);
  for (let k = 0; k < e.inner.length; k += 2) {
    const r = e.rank[k / 2]!;
    const m = r < 0 ? 1 : jag(r);
    const x = e.base[k]! + (e.inner[k]! - e.base[k]!) * m;
    const y = e.base[k + 1]! + (e.inner[k + 1]! - e.base[k + 1]!) * m;
    out[k] = e.outer[k]! + (x - e.outer[k]!) * inset;
    out[k + 1] = e.outer[k + 1]! + (y - e.outer[k + 1]!) * inset;
  }
  return out;
}

/**
 * How rugged a land tile's ground is, 0–1: rocky and steep is 1, flat clay and
 * sand near 0. Shapes shorelines and how much drawn rivers wind.
 */
export function ruggedness(map: HexMap, i: number, tileSizeKm: number): number {
  let rise = 0;
  for (let d = 0; d < 6; d++) {
    const n = map.neighbors[i * 6 + d]!;
    if (n >= 0) rise = Math.max(rise, Math.abs(map.ground[i]! - map.surface(n)));
  }
  const slope = smoothstep(GENTLE_M_PER_KM, STEEP_M_PER_KM, rise / tileSizeKm);
  return 0.5 * (SOIL_ROUGHNESS[map.soil[i]!] ?? 0.5) + 0.5 * slope;
}

/** Every shore edge of the map (`size` is the hex centre-to-corner size in world units). */
export function shoreEdges(map: HexMap, size: number, tileSizeKm: number): ShoreEdge[] {
  const water = (n: number) => n >= 0 && map.isWater(n);
  const key = (x: number, y: number) => `${Math.round((x / size) * 1000)},${Math.round((y / size) * 1000)}`;
  interface Corner {
    x: number;
    y: number;
    /** The corners next to it along the coast. */
    next: Corner[];
    /** Sum of the centres of the land tiles at it, and how many. */
    lx: number;
    ly: number;
    ln: number;
    shore: [number, number];
  }
  const corners = new Map<string, Corner>();
  const corner = (x: number, y: number, c: { x: number; y: number }): Corner => {
    const k = key(x, y);
    let v = corners.get(k);
    if (!v) corners.set(k, (v = { x, y, next: [], lx: 0, ly: 0, ln: 0, shore: [x, y] }));
    v.lx += c.x;
    v.ly += c.y;
    v.ln++;
    return v;
  };

  // The boundary: every land tile's edge facing water, from corner a to corner b.
  const found: { tile: number; dir: number; water: number; a: Corner; b: Corner; ka: number; kb: number; hex: number[]; c: { x: number; y: number } }[] = [];
  for (let i = 0; i < map.count; i++) {
    if (map.isWater(i)) continue;
    if (!map.hasNeighbour(i, water)) continue;
    const c = hexToPixel(map.q[i]!, map.r[i]!, size);
    const hex = hexCorners(c.x, c.y, size);
    for (let d = 0; d < 6; d++) {
      const w = map.neighbors[i * 6 + d]!;
      if (!water(w)) continue;
      const [ka, kb] = edgeCornerIndices(d);
      const a = corner(hex[2 * ka]!, hex[2 * ka + 1]!, c);
      const b = corner(hex[2 * kb]!, hex[2 * kb + 1]!, c);
      a.next.push(b);
      b.next.push(a);
      found.push({ tile: i, dir: d, water: w, a, b, ka, kb, hex, c });
    }
  }

  // Straighten the boundary: each corner towards the midpoint of its neighbours, then inland.
  for (const v of corners.values()) {
    const lx = v.lx / v.ln - v.x;
    const ly = v.ly / v.ln - v.y;
    let mx = 0;
    let my = 0;
    let nx = lx;
    let ny = ly;
    if (v.next.length === 2) {
      const [p, q] = v.next as [Corner, Corner];
      mx = ((p.x + q.x) / 2 - v.x) * STRAIGHTEN;
      my = ((p.y + q.y) / 2 - v.y) * STRAIGHTEN;
      // Inland: across the coast here, towards the land.
      nx = -(q.y - p.y);
      ny = q.x - p.x;
      if (nx * lx + ny * ly < 0) {
        nx = -nx;
        ny = -ny;
      }
    }
    const len = Math.hypot(nx, ny) || 1;
    const f = (INSET + INSET_SPREAD * (2 * hash(Math.round((v.x / size) * 4), Math.round((v.y / size) * 4) + 1013) - 1)) * size;
    v.shore = [v.x + mx + (nx / len) * f, v.y + my + (ny / len) * f];
  }

  const inWater = ([x, y]: [number, number]) => {
    const h = pixelToHex(x, y, size);
    const i = map.indexOf(h.q, h.r);
    return i >= 0 && map.isWater(i);
  };
  return found.map(({ tile, dir, water: w, a, b, ka, kb, hex, c }) => ({
    tile,
    dir,
    water: w,
    ...edgeStrip(hex, ka, kb, a.shore, b.shore, tile, dir, ruggedness(map, tile, tileSizeKm), c.x, c.y),
    seaward: [inWater(a.shore), inWater(b.shore)] as [boolean, boolean],
  }));
}

/** The edge from corner a to b and its shoreline from ia to ib, with jagged points between. */
function edgeStrip(
  corners: number[],
  a: number,
  b: number,
  ia: [number, number],
  ib: [number, number],
  tile: number,
  dir: number,
  rug: number,
  cx: number,
  cy: number,
): Omit<ShoreEdge, 'tile' | 'dir' | 'water' | 'seaward'> {
  const ax = corners[2 * a]!;
  const ay = corners[2 * a + 1]!;
  const bx = corners[2 * b]!;
  const by = corners[2 * b + 1]!;
  // Inward normal of the edge.
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const apothem = Math.hypot(cx - mx, cy - my);
  const nx = (cx - mx) / apothem;
  const ny = (cy - my) / apothem;
  const between = Math.round(MAX_JAGS * rug);
  const jag = (JAG_SMOOTH + (JAG_RUGGED - JAG_SMOOTH) * rug) * apothem;
  const outer = [ax, ay];
  const inner = [ia[0], ia[1]];
  const straight = [ia[0], ia[1]];
  const seed = tile * 6 + dir;
  for (let k = 1; k <= between; k++) {
    const t = (k + 0.6 * (hash(seed, 2 * k) - 0.5)) / (between + 1);
    const ox = ax + (bx - ax) * t;
    const oy = ay + (by - ay) * t;
    const px = ia[0] + (ib[0] - ia[0]) * t;
    const py = ia[1] + (ib[1] - ia[1]) * t;
    // Depth of the straight shore here, then jagged in or out, kept near the edge.
    const baseDepth = (px - ox) * nx + (py - oy) * ny;
    const depth = Math.min(MAX_DEPTH * apothem, Math.max(MIN_DEPTH * apothem, baseDepth + jag * (2 * hash(seed, 2 * k + 1) - 1)));
    outer.push(ox, oy);
    inner.push(ox + nx * depth, oy + ny * depth);
    straight.push(px, py);
  }
  outer.push(bx, by);
  inner.push(ib[0], ib[1]);
  straight.push(ib[0], ib[1]);
  // Jags appear in a shuffled order, so detail doesn't sweep along the edge.
  const order = Array.from({ length: between }, (_, k) => k).sort((p, q) => hash(seed, 100 + p) - hash(seed, 100 + q));
  const rank = new Array<number>(between + 2).fill(-1);
  order.forEach((k, r) => (rank[k + 1] = r));
  return { outer, inner, base: straight, rank, normal: { x: nx, y: ny } };
}

/**
 * Calls `mark(x, y)` for every point of a square grid (`step` apart, from x0, y0; x and y count
 * its columns and rows) that lies between a tile edge and the shore drawn inside it, at any
 * level of detail: ground of a land tile that is drawn as water.
 */
export function beyondShore(edges: Iterable<ShoreEdge>, x0: number, y0: number, step: number, mark: (x: number, y: number) => void): void {
  for (const e of edges) {
    for (const line of e.inner.length > 4 ? [e.base, e.inner] : [e.inner]) {
      // The strip between edge and shore: along the edge and back along the shore.
      const ring: [number, number][] = [];
      for (let k = 0; k < e.outer.length; k += 2) ring.push([(e.outer[k]! - x0) / step, (e.outer[k + 1]! - y0) / step]);
      for (let k = line.length - 2; k >= 0; k -= 2) ring.push([(line[k]! - x0) / step, (line[k + 1]! - y0) / step]);
      const ys = ring.map((p) => p[1]);
      for (let y = Math.ceil(Math.min(...ys)); y <= Math.max(...ys); y++) {
        const cuts: number[] = [];
        ring.forEach(([ax, ay], k) => {
          const [bx, by] = ring[(k + 1) % ring.length]!;
          if (ay <= y !== by <= y) cuts.push(ax + ((bx - ax) * (y - ay)) / (by - ay));
        });
        cuts.sort((a, b) => a - b);
        for (let k = 0; k + 1 < cuts.length; k += 2) for (let x = Math.ceil(cuts[k]!); x <= cuts[k + 1]!; x++) mark(x, y);
      }
    }
  }
}

/**
 * Where a line from (x0, y0) to (x1, y1) first crosses a polyline (flat x,y
 * pairs), as a share of the way along the line; or -1 if it doesn't.
 */
export function firstCrossing(x0: number, y0: number, x1: number, y1: number, line: number[]): number {
  let best = -1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  for (let k = 0; k + 3 < line.length; k += 2) {
    const ex = line[k + 2]! - line[k]!;
    const ey = line[k + 3]! - line[k + 1]!;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const fx = line[k]! - x0;
    const fy = line[k + 1]! - y0;
    const t = (fx * ey - fy * ex) / den;
    const u = (fx * dy - fy * dx) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && (best < 0 || t < best)) best = t;
  }
  return best;
}
