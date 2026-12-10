import { DIRECTIONS, hexToPixel } from '../core/hex';
import type { HexMap } from '../core/map';

/** Sun from the north-west (screen y points south), 45° above the horizon. */
const SUN_AZIMUTH = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };
const SUN_ELEVATION = Math.PI / 4;
/** Vertical exaggeration, so moderate hills still read at map scale. */
const EXAGGERATION = 3;
/** Brightness factor limits. */
const MIN_LIGHT = 0.6;
const MAX_LIGHT = 1.3;

/**
 * Lambertian hill shading for land tile `i`: a brightness factor, 1 on flat ground,
 * above 1 on slopes facing the sun and below 1 on slopes facing away.
 *
 * The slope is the least-squares plane through the heights of all neighbours
 * (water counts at its surface), divided by the distance between tile centres,
 * so the same hillside gets the same shade at any tile size.
 * `height` gives the surface to shade (m); by default the present land or water surface.
 */
export function hillshade(
  map: HexMap,
  i: number,
  size: number,
  height: (j: number) => number = (j) => map.surface(j),
): number {
  const h0 = height(i);
  // Normal equations for dh = gx·dx + gy·dy over the available neighbours.
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxh = 0;
  let syh = 0;
  for (let d = 0; d < 6; d++) {
    const n = map.neighbors[i * 6 + d]!;
    if (n < 0) continue;
    const { x, y } = OFFSETS[d]!;
    const dx = x * size * 1000; // metres
    const dy = y * size * 1000;
    const dh = height(n) - h0;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
    sxh += dx * dh;
    syh += dy * dh;
  }
  const det = sxx * syy - sxy * sxy;
  if (det <= 0) return 1;
  const gx = (EXAGGERATION * (syy * sxh - sxy * syh)) / det;
  const gy = (EXAGGERATION * (sxx * syh - sxy * sxh)) / det;

  // Surface normal (−gx, −gy, 1), normalised, dotted with the sun direction.
  const cosE = Math.cos(SUN_ELEVATION);
  const sinE = Math.sin(SUN_ELEVATION);
  const lit = (-gx * SUN_AZIMUTH.x * cosE - gy * SUN_AZIMUTH.y * cosE + sinE) / Math.hypot(gx, gy, 1);
  return Math.min(MAX_LIGHT, Math.max(MIN_LIGHT, lit / sinE));
}

/** Neighbour offsets in units of hex size, in DIRECTIONS order. */
const OFFSETS = DIRECTIONS.map((d) => hexToPixel(d.q, d.r, 1));
