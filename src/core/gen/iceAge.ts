import { hexToPixel, pixelToHex, sizeForWidth } from '../hex';
import { HexMap, OCEAN } from '../map';
import { gradient } from '../neighbourhood';
import type { MapParams } from '../params';
import type { Rng } from '../rng';
import { applyGlaciation, type GlaciationResult } from './glaciation';
import { applyHydrology } from './hydrology';
import { generateTerrain, type IslandSeed, type TerrainFields } from './terrain';

/**
 * Glaciers carve troughs a few km wide, narrower than a coarse tile, and an ice
 * sheet's discharge through a tile grows with the tile's width. So the ice age
 * is always modelled on tiles of at most this size (km); coarser maps average
 * the result. Without this a 10 km map carved more than twice as deep as a
 * 2 km map of the same world, with five times the fjords.
 */
const ICE_AGE_TILE_KM = 2;
/** Cap on the fine grid (tiles across), to bound time and memory on huge worlds. */
const MAX_FINE_ACROSS = 701;
/**
 * A map tile counts as a filled basin if at least half of it is, and as end
 * moraine if at least this share of it is (moraine ridges are narrow).
 */
const MORAINE_SHARE = 0.25;

export interface IceAgeLandscape {
  fields: TerrainFields;
  islands: IslandSeed[];
  ice: GlaciationResult;
  /**
   * For coarse maps: the mean slope (m/m) of the land in each tile, measured on
   * the fine tiles (a coarse tile's own slope is smoothed over its width). Null
   * when the map was modelled at its own resolution.
   */
  slope: Float32Array | null;
}

/** How many fine tiles across one map tile the ice age is modelled with. */
export function iceAgeSubdivision(radius: number, tileSizeKm: number): number {
  const wanted = Math.ceil(tileSizeKm / ICE_AGE_TILE_KM - 1e-9);
  const allowed = Math.floor((MAX_FINE_ACROSS - 1) / (2 * Math.max(1, radius)));
  return Math.max(1, Math.min(wanted, allowed));
}

/**
 * Terrain, a first hydrology pass (to find the sea) and the ice age, on `map`.
 * For tiles coarser than ICE_AGE_TILE_KM this runs on a finer grid of the same
 * world, and each map tile gets the mean of the fine tiles inside it.
 */
export function generateIceAgeLandscape(map: HexMap, params: MapParams, rng: Rng): IceAgeLandscape {
  const k = iceAgeSubdivision(map.radius, params.tileSizeKm);
  const fine = k === 1 ? map : new HexMap(map.radius * k);
  const fineParams: MapParams = { ...params, tileSizeKm: params.tileSizeKm / k, tilesAcross: 2 * fine.radius + 1 };
  const fineFields: TerrainFields = { ridge: new Float32Array(fine.count), landmass: new Int16Array(fine.count) };
  const islands = generateTerrain(fine, fineParams, rng, fineFields);
  applyHydrology(fine, fineParams);
  const ice = applyGlaciation(fine, fineParams);
  if (k === 1) return { fields: fineFields, islands, ice, slope: null };

  const slope = new Float32Array(map.count);
  const fields = aggregate(fine, map, fineParams.tileSizeKm, params.tileSizeKm, fineFields, slope);
  let glaciated = 0;
  for (let i = 0; i < map.count; i++) if (map.iceFlux[i]! > 0) glaciated++;
  return { fields, islands, ice: { ...ice, glaciatedTiles: glaciated }, slope };
}

/**
 * Averages the fine map onto the coarse one: ground and carving by area; the
 * sediment of a filled basin and the height of an end moraine if enough of the
 * tile is one (they decide its soil); a tile is glaciated if most of it was, with the mean ice surface of its
 * glaciated part, and the ice discharge through it (the fine tiles' discharge
 * summed over the area and divided by the distance across the tile).
 */
function aggregate(
  fine: HexMap,
  map: HexMap,
  fineKm: number,
  tileKm: number,
  fineFields: TerrainFields,
  slope: Float32Array,
): TerrainFields {
  const n = map.count;
  const fineSize = sizeForWidth(fineKm);
  const size = sizeForWidth(tileKm);
  const tiles = new Int32Array(n);
  const iced = new Int32Array(n);
  const ground = new Float64Array(n);
  const sediment = new Float64Array(n);
  const filled = new Int32Array(n);
  const carved = new Float64Array(n);
  const moraine = new Float64Array(n);
  const moraineTiles = new Int32Array(n);
  const flux = new Float64Array(n);
  const surface = new Float64Array(n);
  const ridge = new Float64Array(n);
  const landmass = new Int16Array(n).fill(-1);
  const nearest = new Float64Array(n).fill(Infinity);
  const slopeSum = new Float64Array(n);
  const landTiles = new Int32Array(n);

  for (let f = 0; f < fine.count; f++) {
    const { x, y } = hexToPixel(fine.q[f]!, fine.r[f]!, fineSize);
    const h = pixelToHex(x, y, size);
    const c = map.indexOf(h.q, h.r);
    if (c < 0) continue;
    tiles[c]++;
    ground[c] += fine.ground[f]!;
    if (fine.sediment[f]! > 0) {
      filled[c]++;
      sediment[c] += fine.sediment[f]!;
    }
    const e = fine.glacialErosion[f]!;
    if (e >= 0) carved[c] += e;
    else {
      moraineTiles[c]++;
      moraine[c] -= e;
    }
    ridge[c] += fineFields.ridge[f]!;
    if (fine.waterBody[f] !== OCEAN) {
      const g = gradient(fine, f, fineKm, (j) => fine.ground[j]!);
      slopeSum[c] += Math.hypot(g.x, g.y);
      landTiles[c]++;
    }
    if (fine.iceFlux[f]! > 0) {
      iced[c]++;
      flux[c] += fine.iceFlux[f]!;
      surface[c] += fine.iceSurface[f]!;
    }
    const centre = hexToPixel(h.q, h.r, size);
    const d = Math.hypot(x - centre.x, y - centre.y);
    if (d < nearest[c]!) {
      nearest[c] = d;
      landmass[c] = fineFields.landmass[f]!;
    }
  }

  const fields: TerrainFields = { ridge: new Float32Array(n), landmass };
  for (let c = 0; c < n; c++) {
    const m = tiles[c]!;
    map.ground[c] = ground[c]! / m;
    map.sediment[c] = 2 * filled[c]! >= m ? sediment[c]! / filled[c]! : 0;
    // Moraine wins over carving: it is what lies on the surface.
    map.glacialErosion[c] = moraineTiles[c]! >= MORAINE_SHARE * m ? -moraine[c]! / moraineTiles[c]! : carved[c]! / m;
    fields.ridge[c] = ridge[c]! / m;
    slope[c] = landTiles[c]! > 0 ? slopeSum[c]! / landTiles[c]! : 0;
    if (2 * iced[c]! >= m) {
      map.iceFlux[c] = (flux[c]! * fineKm) / tileKm;
      const s = Math.max(surface[c]! / iced[c]!, map.ground[c]! + 1);
      map.iceSurface[c] = s;
      map.iceThickness[c] = s - map.ground[c]!;
    } else {
      map.iceFlux[c] = 0;
      map.iceSurface[c] = 0;
      map.iceThickness[c] = 0;
    }
  }
  return fields;
}
