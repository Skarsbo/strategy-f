/**
 * Hex grid math. Tiles are POINTY-TOP and addressed with axial coordinates (q, r).
 * The third cube coordinate is s = -q - r.
 *
 * A hexagon-shaped map of pointy-top tiles has a flat-top outline.
 *
 * Reference: https://www.redblobgames.com/grids/hexagons/
 */

export interface Axial {
  q: number;
  r: number;
}

export interface Point {
  x: number;
  y: number;
}

export const SQRT3 = Math.sqrt(3);

/** The six neighbour offsets, counter-clockwise starting east. */
export const DIRECTIONS: readonly Axial[] = [
  { q: 1, r: 0 }, // E
  { q: 1, r: -1 }, // NE
  { q: 0, r: -1 }, // NW
  { q: -1, r: 0 }, // W
  { q: -1, r: 1 }, // SW
  { q: 0, r: 1 }, // SE
];

/** Distance in tiles from the origin. */
export function hexLength(q: number, r: number): number {
  return (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;
}

/** Distance in tiles between two hexes. */
export function hexDistance(a: Axial, b: Axial): number {
  return hexLength(a.q - b.q, a.r - b.r);
}

/** Round fractional axial coordinates to the containing hex. */
export function hexRound(fq: number, fr: number): Axial {
  const fs = -fq - fr;
  let q = Math.round(fq);
  let r = Math.round(fr);
  const s = Math.round(fs);
  const dq = Math.abs(q - fq);
  const dr = Math.abs(r - fr);
  const ds = Math.abs(s - fs);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  // Normalise -0 to 0 so results compare cleanly.
  return { q: q + 0, r: r + 0 };
}

/**
 * Centre of a hex in world units. `size` is the centre-to-corner distance;
 * a tile is √3·size wide (flat side to flat side) and rows are 1.5·size apart.
 */
export function hexToPixel(q: number, r: number, size: number): Point {
  return {
    x: size * (SQRT3 * q + (SQRT3 / 2) * r),
    y: size * 1.5 * r,
  };
}

/** The hex containing a world-space point. */
export function pixelToHex(x: number, y: number, size: number): Axial {
  const fq = ((SQRT3 / 3) * x - (1 / 3) * y) / size;
  const fr = ((2 / 3) * y) / size;
  return hexRound(fq, fr);
}

/** The six corners as a flat [x0, y0, x1, y1, …] array, starting at the upper-right corner. */
export function hexCorners(cx: number, cy: number, size: number): number[] {
  const pts: number[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    pts.push(cx + size * Math.cos(a), cy + size * Math.sin(a));
  }
  return pts;
}

/** Centre-to-corner size for tiles of the given width (flat side to flat side). */
export function sizeForWidth(width: number): number {
  return width / SQRT3;
}

/**
 * Half the width and height (world units) of a hexagon-shaped map of this
 * radius, including its outer tiles: the map's flat-top outline is widest
 * through its left and right corner tiles.
 */
export function mapHalfExtent(radius: number, size: number): { halfW: number; halfH: number } {
  return {
    halfW: hexToPixel(radius, 0, size).x + (size * SQRT3) / 2,
    halfH: hexToPixel(0, radius, size).y + size,
  };
}

/** Map radius for a requested number of tiles across (rounded down to an odd count). */
export function radiusForTilesAcross(tilesAcross: number): number {
  return Math.max(0, Math.floor((tilesAcross - 1) / 2));
}

/** Number of tiles in a hexagon of the given radius. */
export function hexagonTileCount(radius: number): number {
  return 3 * radius * radius + 3 * radius + 1;
}

/**
 * Indices (into hexCorners) of the two corners of the edge shared with the
 * neighbour in direction `d` (DIRECTIONS order).
 */
export function edgeCornerIndices(d: number): [number, number] {
  return [(6 - d) % 6, (7 - d) % 6];
}
