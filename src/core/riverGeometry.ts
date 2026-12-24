import { edgeCornerIndices, hexCorners, hexToPixel, type Point } from './hex';
import type { HexMap } from './map';
import { smoothstep } from './math';

/**
 * Where rivers meet and cross tiles, shared by the drawn tile rivers and the
 * channels cut into the fine heightmap, so both put a river in the same place.
 */

/** Deterministic pseudo-random number in [0, 1) from two integers. */
export function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** How far a river's course wanders from the tile centres (share of the hex size), before smoothing. */
const WANDER = 1.1;
/** Size of the wandering's swings (in hex sizes): a few tiles, so straight rows of tiles don't give straight rivers. */
const WANDER_LENGTH = 4;
/** Rounds of smoothing along the river, and how far each moves a junction towards the midpoint of its neighbours. */
const SMOOTH_ROUNDS = 4;
const SMOOTH_SHARE = 0.5;
/** Junctions stay this close to their tile's centre (share of the hex size; the tile edge is at 0.87). */
const MAX_OFFSET = 0.6;
/** The same for tiles on a shore, whose shoreline cuts into them. */
const MAX_OFFSET_SHORE = 0.28;
/** Rivers keep this far from the ends of the edges they cross (share of the edge). */
const EDGE_MARGIN = 0.15;
/** The same at a shore, where the river must meet that edge's own stretch of shoreline. */
const SHORE_MARGIN = 0.3;

/**
 * The course of every river through the tiles: a point in each tile (its
 * junction, where its inflows meet) and where the river crosses each edge.
 * Water leaves a tile in one of six directions, so drawn from centre to centre
 * rivers would follow the grid. Instead the junctions wander off the centres
 * and are smoothed along the river, within their tiles, so the river still
 * passes through the same tiles.
 */
export class RiverCourse {
  /** Each tile's biggest inflow (the main stem), or -1. */
  readonly main: Int32Array;
  private readonly x: Float64Array;
  private readonly y: Float64Array;

  /** `size` is the hex centre-to-corner size. */
  constructor(
    private readonly map: HexMap,
    private readonly size: number,
  ) {
    const n = map.count;
    this.main = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      const j = map.downstream[i]!;
      if (j >= 0 && (this.main[j]! < 0 || map.flow[i]! > map.flow[this.main[j]!]!)) this.main[j] = i;
    }
    const x = (this.x = new Float64Array(n));
    const y = (this.y = new Float64Array(n));
    const onShore = (i: number) => {
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j >= 0 && map.isWater(j)) return true;
      }
      return false;
    };
    const limits = Float64Array.from({ length: n }, (_, i) => size * (onShore(i) ? MAX_OFFSET_SHORE : MAX_OFFSET));
    const place = (i: number, px: number, py: number) => {
      const c = hexToPixel(map.q[i]!, map.r[i]!, size);
      const d = Math.hypot(px - c.x, py - c.y);
      const k = d > limits[i]! ? limits[i]! / d : 1;
      x[i] = c.x + (px - c.x) * k;
      y[i] = c.y + (py - c.y) * k;
    };
    // Wander off the centres first (not in water), then smooth.
    for (let i = 0; i < n; i++) {
      const c = hexToPixel(map.q[i]!, map.r[i]!, size);
      const w = map.isWater(i) ? 0 : WANDER * size;
      const u = c.x / (WANDER_LENGTH * size);
      const v = c.y / (WANDER_LENGTH * size);
      place(i, c.x + w * wander(u, v, 1), c.y + w * wander(u, v, 2));
    }
    for (let round = 0; round < SMOOTH_ROUNDS; round++) {
      const px = x.slice();
      const py = y.slice();
      for (let i = 0; i < n; i++) {
        const up = this.main[i]!;
        const down = map.downstream[i]!;
        if (up < 0 || down < 0 || map.isWater(i)) continue;
        const mx = (px[up]! + px[down]!) / 2;
        const my = (py[up]! + py[down]!) / 2;
        place(i, px[i]! + (mx - px[i]!) * SMOOTH_SHARE, py[i]! + (my - py[i]!) * SMOOTH_SHARE);
      }
    }
  }

  /** Where tile i's inflows meet. */
  junction(i: number): Point {
    return { x: this.x[i]!, y: this.y[i]! };
  }

  /** Where the river from tile i to its neighbour j crosses their shared edge: on the line between their junctions. */
  crossing(i: number, j: number): Point {
    const { map, size } = this;
    const d = map.directionTo(i, j);
    if (d < 0) throw new Error(`tiles ${i} and ${j} are not neighbours`);
    const ci = hexToPixel(map.q[i]!, map.r[i]!, size);
    const corners = hexCorners(ci.x, ci.y, size);
    const [a, b] = edgeCornerIndices(d);
    const ax = corners[2 * a]!;
    const ay = corners[2 * a + 1]!;
    const ex = corners[2 * b]! - ax;
    const ey = corners[2 * b + 1]! - ay;
    const dx = this.x[j]! - this.x[i]!;
    const dy = this.y[j]! - this.y[i]!;
    // The junctions lie on either side of the edge, so the lines are never parallel.
    const t = ((this.x[i]! - ax) * dy - (this.y[i]! - ay) * dx) / (ex * dy - ey * dx);
    const margin = map.isWater(i) || map.isWater(j) ? SHORE_MARGIN : EDGE_MARGIN;
    const s = Math.min(1 - margin, Math.max(margin, t));
    return { x: ax + ex * s, y: ay + ey * s };
  }
}

/** Smooth noise in [-1, 1] with features about one unit across. */
function wander(u: number, v: number, channel: number): number {
  const u0 = Math.floor(u);
  const v0 = Math.floor(v);
  const fu = smoothstep(0, 1, u - u0);
  const fv = smoothstep(0, 1, v - v0);
  const at = (a: number, b: number) => 2 * hash(hash(a, channel) * 0x7fffffff, b) - 1;
  const top = at(u0, v0) + (at(u0 + 1, v0) - at(u0, v0)) * fu;
  const bottom = at(u0, v0 + 1) + (at(u0 + 1, v0 + 1) - at(u0, v0 + 1)) * fu;
  return top + (bottom - top) * fv;
}
