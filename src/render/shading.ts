import type { HexMap } from '../core/map';
import { gradient } from '../core/neighbourhood';

/** Sun from the north-west (screen y points south), 45° above the horizon. */
const SUN_AZIMUTH = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };
const SUN_ELEVATION = Math.PI / 4;
/** Vertical exaggeration, so moderate hills still read at map scale. */
const EXAGGERATION = 3;
/** Brightness factor limits. */
const MIN_LIGHT = 0.6;
const MAX_LIGHT = 1.3;

/**
 * Lambertian hill shading for tile `i`: a brightness factor, 1 on flat ground,
 * above 1 on slopes facing the sun and below 1 on slopes facing away.
 *
 * The slope is the least-squares plane through the heights of all neighbours
 * (water counts at its surface), in metres per metre, so the same hillside gets
 * the same shade at any tile size. `tileSizeKm` is the tile width.
 * `height` gives the surface to shade (m); by default the present land or water surface.
 */
export function hillshade(
  map: HexMap,
  i: number,
  tileSizeKm: number,
  height: (j: number) => number = (j) => map.surface(j),
): number {
  const g = gradient(map, i, tileSizeKm, height);
  return lightFromGradient(g.x, g.y);
}

/** Brightness factor for a surface with this gradient (m/m; x east, y south). */
export function lightFromGradient(slopeX: number, slopeY: number): number {
  const gx = EXAGGERATION * slopeX;
  const gy = EXAGGERATION * slopeY;
  // Surface normal (−gx, −gy, 1), normalised, dotted with the sun direction.
  const cosE = Math.cos(SUN_ELEVATION);
  const sinE = Math.sin(SUN_ELEVATION);
  const lit = (-gx * SUN_AZIMUTH.x * cosE - gy * SUN_AZIMUTH.y * cosE + sinE) / Math.hypot(gx, gy, 1);
  return Math.min(MAX_LIGHT, Math.max(MIN_LIGHT, lit / sinE));
}
