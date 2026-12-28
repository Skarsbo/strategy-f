import { hexToPixel } from '../core/hex';
import type { HexMap } from '../core/map';
import type { GroundGrid } from '../core/people/ground';

/** How often the corners are evened out. */
const ROUNDS = 6;
/** Boats are drawn at least this far from the middle of any land tile, in tile widths. Between two water tiles with land on both sides it is 0.87. */
const OFF_LAND = 0.86;

/**
 * The way of a link (squares of ground, and above those water tiles) as a smooth line (x, y, x, y, …)
 * with a point for each. On the water it is kept clear of the land, as cutting the corners would
 * take it over headlands.
 */
export function wayLine(way: ArrayLike<number>, grid: GroundGrid, map: HexMap, size: number, tileKm: number): Float32Array {
  const water = grid.width * grid.height;
  const n = way.length;
  const pts = new Float32Array(2 * n);
  /** Middles of the land tiles around each water tile. */
  const land: number[][] = [];
  for (let k = 0; k < n; k++) {
    const id = way[k]!;
    if (id < water) {
      pts[2 * k] = grid.x0 + (id % grid.width) * grid.cellKm;
      pts[2 * k + 1] = grid.y0 + Math.floor(id / grid.width) * grid.cellKm;
      land.push([]);
      continue;
    }
    const tile = id - water;
    const p = hexToPixel(map.q[tile]!, map.r[tile]!, size);
    pts[2 * k] = p.x;
    pts[2 * k + 1] = p.y;
    const around: number[] = [];
    for (let d = 0; d < 6; d++) {
      const j = map.neighbors[tile * 6 + d]!;
      if (j < 0 || map.isWater(j)) continue;
      const c = hexToPixel(map.q[j]!, map.r[j]!, size);
      around.push(c.x, c.y);
    }
    land.push(around);
  }
  const off = OFF_LAND * tileKm;
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 2; i + 2 < pts.length; i++) pts[i] = (pts[i - 2]! + 2 * pts[i]! + pts[i + 2]!) / 4;
    // Off the land again; twice, for land on both sides.
    for (let k = 1; k + 1 < n; k++) {
      const around = land[k]!;
      for (let i = 0; i < 2 * around.length; i += 2) {
        const [cx, cy] = [around[i % around.length]!, around[(i + 1) % around.length]!];
        const [dx, dy] = [pts[2 * k]! - cx, pts[2 * k + 1]! - cy];
        const d = Math.hypot(dx, dy);
        if (d >= off || d === 0) continue;
        pts[2 * k] = cx + (dx * off) / d;
        pts[2 * k + 1] = cy + (dy * off) / d;
      }
    }
  }
  return pts;
}
