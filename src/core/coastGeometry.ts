import { Soil } from './gen/soil';
import { edgeCornerIndices, hexCorners, hexToPixel } from './hex';
import type { HexMap } from './map';
import { hash } from './riverGeometry';

/**
 * Drawn shorelines. A tile is land or water, but the water's edge is drawn a
 * little inside the land tile: a strip along each of its edges that face water
 * belongs to the water picture, so a boat pulled up on the shore is on a land
 * tile. Shores are straight segments, more jagged on rocky, steep coasts than
 * on clay and sand.
 *
 * Where two land tiles meet the water at a corner, both shores reach their
 * shared edge at the same point, so the shoreline runs on unbroken; where a land
 * tile's corner has water on both sides, the shore cuts across it.
 */

/** How far the shore lies inside the land tile at a corner (share of the centre-to-corner size). */
const INSET = 0.16;
/** Corners vary by this much either way. */
const INSET_SPREAD = 0.06;
/** Shore points never come closer to the tile edge than this (share of the base inset)… */
const MIN_DEPTH = 0.3;
/** …nor further in than this (share of the centre-to-edge distance). */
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
  const edges: ShoreEdge[] = [];
  const water = (n: number) => n >= 0 && map.isWater(n);
  for (let i = 0; i < map.count; i++) {
    if (map.isWater(i)) continue;
    let any = false;
    for (let d = 0; d < 6; d++) any ||= water(map.neighbors[i * 6 + d]!);
    if (!any) continue;
    const c = hexToPixel(map.q[i]!, map.r[i]!, size);
    const corners = hexCorners(c.x, c.y, size);
    const rug = ruggedness(map, i, tileSizeKm);
    for (let d = 0; d < 6; d++) {
      const w = map.neighbors[i * 6 + d]!;
      if (!water(w)) continue;
      const [a, b] = edgeCornerIndices(d);
      // The tile's other edge at each corner: towards the neighbour in d + 1 at corner a, d − 1 at corner b.
      const ia = shoreCorner(corners, a, (a + 5) % 6, water(map.neighbors[i * 6 + ((d + 1) % 6)]!), c.x, c.y, size);
      const ib = shoreCorner(corners, b, (b + 1) % 6, water(map.neighbors[i * 6 + ((d + 5) % 6)]!), c.x, c.y, size);
      edges.push({ tile: i, dir: d, water: w, ...edgeStrip(corners, a, b, ia, ib, i, d, rug, c.x, c.y) });
    }
  }
  return edges;
}

/**
 * Where the shore meets corner k of a land tile (whose other edge there runs to
 * corner `other`): pulled in towards the centre if there is water on both sides
 * of the corner, otherwise on the edge to the neighbouring land tile, the same
 * distance from the corner as that tile's own shore will be.
 */
function shoreCorner(corners: number[], k: number, other: number, waterBeyond: boolean, cx: number, cy: number, size: number): [number, number] {
  const x = corners[2 * k]!;
  const y = corners[2 * k + 1]!;
  const f = INSET + INSET_SPREAD * (2 * cornerHash(x, y, size) - 1);
  if (waterBeyond) return [x + (cx - x) * f, y + (cy - y) * f];
  return [x + (corners[2 * other]! - x) * f, y + (corners[2 * other + 1]! - y) * f];
}

/** Deterministic number in [0, 1) for a map corner, the same from every tile that shares it. */
function cornerHash(x: number, y: number, size: number): number {
  return hash(Math.round((x / size) * 4), Math.round((y / size) * 4) + 1013);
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
): { outer: number[]; inner: number[]; base: number[]; rank: number[] } {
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
  const base = INSET * apothem;
  const between = 1 + Math.round(3 * rug);
  const jag = (0.25 + 0.75 * rug) * base;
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
    // Depth of the base line here, then jagged in or out, kept off the edge and short of the middle.
    const baseDepth = (px - ox) * nx + (py - oy) * ny;
    const depth = Math.min(MAX_DEPTH * apothem, Math.max(MIN_DEPTH * base, baseDepth + jag * (2 * hash(seed, 2 * k + 1) - 1)));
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
  return { outer, inner, base: straight, rank };
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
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
