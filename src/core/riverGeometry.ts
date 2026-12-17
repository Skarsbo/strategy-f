import { edgeCornerIndices, hexCorners, hexToPixel, type Point } from './hex';
import type { HexMap } from './map';

/**
 * Where rivers meet and cross tiles, shared by the drawn tile rivers and the
 * channels cut into the fine heightmap, so both put a river in the same place.
 * Points are nudged by a per-tile hash so rivers don't run centre to centre.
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

/** Where a river tile's inflows meet: near the tile centre. `size` is the hex centre-to-corner size. */
export function riverJunction(map: HexMap, i: number, size: number): Point {
  const c = hexToPixel(map.q[i]!, map.r[i]!, size);
  const a = hash(i, 1) * Math.PI * 2;
  const r = hash(i, 2) * 0.28 * size;
  return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
}

/** Where the river from tile i to its neighbour j crosses their shared edge (30–70 % along it). */
export function riverCrossing(map: HexMap, i: number, j: number, size: number): Point {
  let d = -1;
  for (let k = 0; k < 6; k++) if (map.neighbors[i * 6 + k] === j) d = k;
  if (d < 0) throw new Error(`tiles ${i} and ${j} are not neighbours`);
  const ci = hexToPixel(map.q[i]!, map.r[i]!, size);
  const corners = hexCorners(ci.x, ci.y, size);
  const [a, b] = edgeCornerIndices(d);
  const t = 0.3 + 0.4 * hash(Math.min(i, j), Math.max(i, j) + 7);
  return {
    x: corners[2 * a]! + (corners[2 * b]! - corners[2 * a]!) * t,
    y: corners[2 * a + 1]! + (corners[2 * b + 1]! - corners[2 * a + 1]!) * t,
  };
}
