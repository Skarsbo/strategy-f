import { MinHeap } from '../heap';
import { DRY, FIRST_LAKE, HexMap, OCEAN } from '../map';
import { SECONDS_PER_YEAR } from '../math';

export interface HydrologyParams {
  /** Closed basins become lakes only if at least this deep (m)… */
  minLakeDepthM: number;
  /** …and at most this large (km²), unless carved by glaciers; others fill with sediment. */
  maxLakeAreaKm2: number;
  /** Runoff (mm/year) on every non-ocean tile, unless `useMapRunoff` takes it from map.runoff. */
  precipitationMm: number;
  /** Tile width (km), for tile area. */
  tileSizeKm: number;
  /**
   * Water-table model: depth below ground = factor × (drop to the downstream tile
   * + that tile's water-table depth). 0 puts the water table at the surface.
   */
  waterTableDepthFactor: number;
  /** Flow (m³/s) from which surface water counts as a river; rivers keep the water table at the surface. */
  riverMinFlow: number;
}

export interface HydrologyResult {
  lakeCount: number;
  /** Basins filled with sediment instead of becoming lakes. */
  filledBasins: number;
  /** Tiles carrying at least `riverMinFlow`. */
  riverTiles: number;
  /**
   * Every non-ocean tile, ordered so that each tile's `downstream` comes before it
   * (iterate backwards to go from sources to the sea).
   */
  order: number[];
}

/** A basin counts as glacial if ice carved at least this deep somewhere in it (m). */
const GLACIAL_BASIN_MIN_CARVE = 100;

const EPS = 1e-3;

/** The result of a priority flood: see priorityFlood. */
export interface Flood {
  /** The lowest level water at each tile would have to rise to before it could drain away. */
  level: Float32Array;
  /** The tile each one was reached from (its way out); -1 for the seeds. */
  parent: Int32Array;
  /** Every non-ocean tile, in the order flooded: non-decreasing in level, so each tile's parent comes first. */
  order: number[];
}

/**
 * Priority flood over `height` from the sea (at `seaLevel`) and from land on the
 * map edge (which drains off the map).
 */
export function priorityFlood(map: HexMap, height: ArrayLike<number>, seaLevel = 0): Flood {
  const { count, neighbors, waterBody } = map;
  const level = new Float32Array(count);
  const parent = new Int32Array(count).fill(-1);
  const done = new Uint8Array(count);
  const order: number[] = [];
  const heap = new MinHeap();
  for (let i = 0; i < count; i++) {
    if (waterBody[i] === OCEAN) level[i] = seaLevel;
    else if (map.isEdge(i)) level[i] = height[i]!;
    else continue;
    done[i] = 1;
    heap.push(i, level[i]!);
  }
  while (heap.size > 0) {
    const i = heap.pop()!;
    if (waterBody[i] !== OCEAN) order.push(i);
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      if (n < 0 || done[n]) continue;
      done[n] = 1;
      parent[n] = i;
      level[n] = Math.max(height[n]!, level[i]!);
      heap.push(n, level[n]!);
    }
  }
  return { level, parent, order };
}

/**
 * Everything about water on the map:
 *
 * 1. Ocean: tiles below sea level connected to the map edge through tiles below
 *    sea level. Surface at sea level (0 m).
 * 2. Priority-flood from the sea: for each tile, the lowest level water would
 *    have to rise to before it could drain to the sea (its spill level).
 * 3. Closed basins (spill level above ground) become lakes with their surface at
 *    the spill level if deep and small enough, otherwise they fill with sediment.
 * 4. Drainage: each land tile sends its water to its lowest neighbour. On flats
 *    and in lakes, where no neighbour is lower, water follows the priority-flood
 *    path, which always leads to the sea.
 * 5. Runoff: every non-ocean tile contributes a fixed precipitation that
 *    accumulates downstream.
 * 6. Water table: under rivers and lakes it is at the surface; elsewhere it lies
 *    below ground by a fraction of the local relief.
 */
export function applyHydrology(
  map: HexMap,
  p: HydrologyParams,
  options: { seaLevel?: number; useMapRunoff?: boolean } = {},
): HydrologyResult {
  const seaLevel = options.seaLevel ?? 0;
  const { count, ground, water, waterBody, neighbors, downstream, flow } = map;
  waterBody.fill(DRY);
  water.fill(0);
  downstream.fill(-1);
  flow.fill(0);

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

  // 2. Priority-flood from the sea and the map edge.
  const { level, parent, order } = priorityFlood(map, ground, seaLevel);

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
    const areaKm2 = (tiles.length * HexMap.tileAreaM2(p.tileSizeKm)) / 1e6;
    const glacial = tiles.some((i) => map.glacialErosion[i]! >= GLACIAL_BASIN_MIN_CARVE);
    if (deepest >= p.minLakeDepthM && (areaKm2 <= p.maxLakeAreaKm2 || glacial)) {
      const id = nextLake++;
      for (const i of tiles) {
        waterBody[i] = id;
        water[i] = surface;
      }
    } else {
      filledBasins++;
      for (const i of tiles) {
        map.sediment[i] = map.sediment[i]! + (surface - ground[i]!);
        ground[i] = surface;
      }
    }
  }
  // From here on, every non-ocean tile's visible surface equals its spill level,
  // so moving to a strictly lower neighbour, or to the priority-flood parent,
  // always moves earlier in `order`: drainage can't loop.

  // 4. Drainage direction.
  for (const i of order) {
    let best = -1;
    let bestH = waterBody[i] === DRY ? ground[i]! - EPS : -Infinity;
    if (waterBody[i] === DRY) {
      for (let d = 0; d < 6; d++) {
        const n = neighbors[i * 6 + d]!;
        if (n < 0) continue;
        const h = map.surface(n);
        if (h < bestH) {
          bestH = h;
          best = n;
        }
      }
    }
    downstream[i] = best >= 0 ? best : parent[i]!;
  }

  // 5. Runoff accumulation, upstream to downstream.
  const tileAreaM2 = HexMap.tileAreaM2(p.tileSizeKm);
  const toM3s = tileAreaM2 / 1000 / SECONDS_PER_YEAR;
  const uniform = p.precipitationMm * toM3s;
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k]!;
    flow[i] = flow[i]! + (options.useMapRunoff ? map.runoff[i]! * toM3s : uniform);
    const j = downstream[i]!;
    if (j >= 0 && waterBody[j] !== OCEAN) flow[j] = flow[j]! + flow[i]!;
  }

  // 6. Water table, downstream to upstream.
  let riverTiles = 0;
  for (const i of order) {
    if (waterBody[i] !== DRY) continue;
    const g = ground[i]!;
    const j = downstream[i]!;
    if (flow[i]! >= p.riverMinFlow) riverTiles++;
    if (j < 0 || flow[i]! >= p.riverMinFlow) {
      water[i] = g;
    } else {
      water[i] = g - p.waterTableDepthFactor * (g - water[j]!);
    }
  }

  return { lakeCount: nextLake - FIRST_LAKE, filledBasins, riverTiles, order };
}
