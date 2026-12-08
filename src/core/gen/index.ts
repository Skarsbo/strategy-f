import { radiusForTilesAcross } from '../hex';
import { DRY, HexMap, OCEAN } from '../map';
import { MAX_TILES_ACROSS, MIN_TILES_ACROSS, type MapParams } from '../params';
import { createRng } from '../rng';
import { applyHydrology } from './hydrology';
import { generateTerrain } from './terrain';

export interface MapStats {
  tiles: number;
  landTiles: number;
  oceanTiles: number;
  lakeTiles: number;
  lakeCount: number;
  riverTiles: number;
  /** Separate landmasses (connected dry-land regions). */
  landmasses: number;
  highestM: number;
  deepestM: number;
  generationMs: number;
}

export interface GeneratedMap {
  map: HexMap;
  params: MapParams;
  stats: MapStats;
}

export function generateMap(params: MapParams): GeneratedMap {
  const t0 = performance.now();
  const across = Math.min(MAX_TILES_ACROSS, Math.max(MIN_TILES_ACROSS, params.tilesAcross));
  const map = new HexMap(radiusForTilesAcross(across));
  const rng = createRng(params.seed);

  generateTerrain(map, params, rng.fork('terrain'));
  const hydro = applyHydrology(map, params);

  const stats = computeStats(map, hydro.lakeCount, hydro.riverTiles);
  stats.generationMs = performance.now() - t0;
  return { map, params, stats };
}

function computeStats(map: HexMap, lakeCount: number, riverTiles: number): MapStats {
  let land = 0;
  let ocean = 0;
  let lake = 0;
  let highest = -Infinity;
  let deepest = Infinity;
  for (let i = 0; i < map.count; i++) {
    const wb = map.waterBody[i];
    if (wb === DRY) land++;
    else if (wb === OCEAN) ocean++;
    else lake++;
    highest = Math.max(highest, map.ground[i]!);
    deepest = Math.min(deepest, map.ground[i]!);
  }
  return {
    tiles: map.count,
    landTiles: land,
    oceanTiles: ocean,
    lakeTiles: lake,
    lakeCount,
    riverTiles,
    landmasses: countLandmasses(map),
    highestM: highest,
    deepestM: deepest,
    generationMs: 0,
  };
}

/** Connected regions of non-ocean tiles (lakes count as part of their landmass). */
export function countLandmasses(map: HexMap): number {
  const seen = new Uint8Array(map.count);
  let n = 0;
  for (let s = 0; s < map.count; s++) {
    if (seen[s] || map.waterBody[s] === OCEAN) continue;
    n++;
    const stack = [s];
    seen[s] = 1;
    while (stack.length > 0) {
      const i = stack.pop()!;
      for (let d = 0; d < 6; d++) {
        const nb = map.neighbors[i * 6 + d]!;
        if (nb >= 0 && !seen[nb] && map.waterBody[nb] !== OCEAN) {
          seen[nb] = 1;
          stack.push(nb);
        }
      }
    }
  }
  return n;
}
