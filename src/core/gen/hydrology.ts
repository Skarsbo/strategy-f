import { MinHeap } from '../heap';
import { DRY, FIRST_LAKE, OCEAN, type HexMap } from '../map';

export interface HydrologyResult {
  lakeCount: number;
  /** Basins filled with sediment because they were too shallow to hold a lake. */
  filledBasins: number;
}

const EPS = 1e-3;

/**
 * Decides which tiles are under water and sets their water surface.
 *
 * 1. Ocean: every tile below sea level that connects to the map edge through
 *    tiles below sea level. Its surface is sea level (0 m).
 * 2. Spill levels by priority-flood: for each land tile, the lowest level water
 *    would have to rise to before it could drain to the sea.
 * 3. Wherever the spill level is above the ground there is a closed basin.
 *    Basins at least `minLakeDepthM` deep and at most `maxLakeTiles` in area
 *    become lakes with their surface at the spill level. The rest are filled in
 *    (ground raised to the spill level), leaving land that drains to the sea.
 */
export function applyHydrology(
  map: HexMap,
  lakes: { minLakeDepthM: number; maxLakeTiles: number },
  seaLevel = 0,
): HydrologyResult {
  const { count, ground, water, waterBody, neighbors } = map;
  waterBody.fill(DRY);
  water.fill(NaN);

  // 1. Ocean flood-fill from the edge.
  const stack: number[] = [];
  for (let i = 0; i < count; i++) {
    if (map.isEdge(i) && ground[i]! < seaLevel) {
      waterBody[i] = OCEAN;
      stack.push(i);
    }
  }
  while (stack.length > 0) {
    const i = stack.pop()!;
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      if (n >= 0 && waterBody[n] === DRY && ground[n]! < seaLevel) {
        waterBody[n] = OCEAN;
        stack.push(n);
      }
    }
  }
  for (let i = 0; i < count; i++) if (waterBody[i] === OCEAN) water[i] = seaLevel;

  // 2. Priority-flood. Seeds: the ocean, plus land on the map edge (drains off the map).
  const level = new Float32Array(count);
  const done = new Uint8Array(count);
  const heap = new MinHeap();
  for (let i = 0; i < count; i++) {
    if (waterBody[i] === OCEAN) level[i] = seaLevel;
    else if (map.isEdge(i)) level[i] = ground[i]!;
    else continue;
    done[i] = 1;
    heap.push(i, level[i]!);
  }
  while (heap.size > 0) {
    const i = heap.pop()!;
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      if (n < 0 || done[n]) continue;
      done[n] = 1;
      level[n] = Math.max(ground[n]!, level[i]!);
      heap.push(n, level[n]!);
    }
  }

  // 3. Basins: connected tiles where the spill level is above the ground.
  const inBasin = (i: number) => waterBody[i] === DRY && level[i]! > ground[i]! + EPS;
  const seen = new Uint8Array(count);
  let nextLake = FIRST_LAKE;
  let filledBasins = 0;

  for (let start = 0; start < count; start++) {
    if (seen[start] || !inBasin(start)) continue;
    const surface = level[start]!;
    const tiles: number[] = [start];
    seen[start] = 1;
    let deepest = 0;
    for (let k = 0; k < tiles.length; k++) {
      const i = tiles[k]!;
      deepest = Math.max(deepest, surface - ground[i]!);
      for (let d = 0; d < 6; d++) {
        const n = neighbors[i * 6 + d]!;
        if (n >= 0 && !seen[n] && inBasin(n) && Math.abs(level[n]! - surface) < EPS) {
          seen[n] = 1;
          tiles.push(n);
        }
      }
    }

    if (deepest >= lakes.minLakeDepthM && tiles.length <= lakes.maxLakeTiles) {
      const id = nextLake++;
      for (const i of tiles) {
        waterBody[i] = id;
        water[i] = surface;
      }
    } else {
      filledBasins++;
      for (const i of tiles) ground[i] = surface;
    }
  }

  return { lakeCount: nextLake - FIRST_LAKE, filledBasins };
}
