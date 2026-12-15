import { OCEAN, type HexMap } from '../map';
import { smoothWide } from '../neighbourhood';

export interface ShorelineParams {
  tileSizeKm: number;
}

/** Mantle density over ice density: ice of thickness H pushes the crust down 0.28 H at equilibrium. */
const ICE_TO_MANTLE_DENSITY = 917 / 3300;
/** The crust bends under the ice over this distance (km, standard deviation): the load is felt well beyond it. */
const FLEXURE_KM = 35;
/**
 * Share of the full depression still left when the ice melted away and the sea
 * flowed in; the rest had already rebounded, or rebounded too late.
 */
const DEPRESSION_LEFT = 0.6;
/** Sea level then, relative to today's (m): the world's ice sheets were still melting. */
const SEA_LEVEL_THEN_M = -20;

/**
 * The highest shoreline after the ice age. Ice sheets pushed the land down, and
 * when they melted the sea flooded it before it slowly rose again: everything
 * below the old shoreline that the sea could reach was sea floor for a while,
 * and is covered in marine clay or, near the old shore, beach sand.
 *
 * Fills `marineLimit` (today's altitude of the highest shoreline, m; ≤ 0 where
 * the land was never pushed down enough) and `postglacialSea` (1 for tiles the
 * sea reached). Run after the final hydrology, before soil.
 */
export function applyShorelines(map: HexMap, p: ShorelineParams): void {
  const { count, neighbors, marineLimit, postglacialSea } = map;
  const depression = smoothWide(map, map.iceThickness, FLEXURE_KM, p.tileSizeKm);
  for (let i = 0; i < count; i++) {
    marineLimit[i] = ICE_TO_MANTLE_DENSITY * DEPRESSION_LEFT * depression[i]! + SEA_LEVEL_THEN_M;
  }
  // Flood from today's sea through everything below the old shoreline.
  postglacialSea.fill(0);
  const below = (i: number) => map.surface(i) < marineLimit[i]!;
  const queue: number[] = [];
  for (let i = 0; i < count; i++) {
    if (map.waterBody[i] !== OCEAN) continue;
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      if (n >= 0 && map.waterBody[n] !== OCEAN && !postglacialSea[n] && below(n)) {
        postglacialSea[n] = 1;
        queue.push(n);
      }
    }
  }
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!;
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      if (n >= 0 && map.waterBody[n] !== OCEAN && !postglacialSea[n] && below(n)) {
        postglacialSea[n] = 1;
        queue.push(n);
      }
    }
  }
}
