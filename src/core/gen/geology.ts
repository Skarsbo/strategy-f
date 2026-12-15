import { hexToPixel, sizeForWidth } from '../hex';
import { DRY, type HexMap } from '../map';
import { blurField } from '../neighbourhood';
import { makeFbm, makeRidged } from '../noise';
import type { Rng } from '../rng';
import { Soil } from './soil';
import type { IslandSeed, TerrainFields } from './terrain';

/** Bedrock types. */
export const Rock = {
  /** Old, hard basement rock of the shield. */
  GNEISS: 0,
  /** Bodies of once-molten rock that cooled deep underground. */
  GRANITE: 1,
  /** Mudstones squeezed and cooked in a mountain belt. */
  SCHIST: 2,
  /** Old lavas, altered to green rock: belts within the shield and mountain belt. */
  GREENSTONE: 3,
  /** Slivers of the mantle caught up in a mountain belt, altered to serpentinite and soapstone. */
  SOAPSTONE: 4,
  /** Sedimentary cover, bottom layer: old beach and river sands. */
  SANDSTONE: 5,
  SHALE: 6,
  LIMESTONE: 7,
  /** Sedimentary cover, top layer: soft limestone with flint. */
  CHALK: 8,
  /** Lava: volcanic islands and the ocean floor. */
  BASALT: 9,
} as const;
export type RockType = (typeof Rock)[keyof typeof Rock];
export const ROCK_COUNT = 10;

export interface RockInfo {
  name: string;
  /** How much lime and plant nutrients soils made from it hold, 0–1. */
  base: number;
  note: string;
}

export const ROCK_INFO: Record<RockType, RockInfo> = {
  [Rock.GNEISS]: { name: 'gneiss', base: 0.3, note: 'Hard basement rock. Poor, acid soils.' },
  [Rock.GRANITE]: { name: 'granite', base: 0.15, note: 'Building stone. Poor, sandy soils.' },
  [Rock.SCHIST]: { name: 'mica schist', base: 0.5, note: 'Splits into slabs. Whetstones, quernstones.' },
  [Rock.GREENSTONE]: { name: 'greenstone', base: 0.7, note: 'Old lava. Copper ores, fair soils.' },
  [Rock.SOAPSTONE]: { name: 'soapstone', base: 0.2, note: 'Soft stone for pots, moulds and weights.' },
  [Rock.SANDSTONE]: { name: 'sandstone', base: 0.15, note: 'Building and grinding stone. Sandy soils.' },
  [Rock.SHALE]: { name: 'shale', base: 0.7, note: 'Layered mudstone. Heavy, fertile soils.' },
  [Rock.LIMESTONE]: { name: 'limestone', base: 1, note: 'Lime-rich, fertile soils.' },
  [Rock.CHALK]: { name: 'chalk', base: 0.9, note: 'Soft limestone with flint nodules.' },
  [Rock.BASALT]: { name: 'basalt', base: 0.8, note: 'Dark lava. Fertile soils.' },
};

export interface GeologyParams {
  tileSizeKm: number;
  shelfDepthM: number;
}

// Mountain belts: where the terrain's mountain-range noise is high, smoothed
// so a belt is wider than the crest lines.
const BELT_SMOOTHING_KM = 6;
const BELT_RIDGE: [number, number] = [0.52, 0.68];
/** The deeply eroded core of a belt exposes gneiss. */
const BELT_CORE = 0.97;

// Sedimentary cover: thickest in broad basins, stripped from high and
// mountainous ground, and further where the ice carved.
const BASIN_KM = 260;
/** Cover thickness (m) per unit of basin noise, and the noise value where it starts. */
const COVER_M = 2200;
const BASIN_START = -0.25;
/** Cover lost per metre of pre-glacial altitude above COVER_ALTITUDE_M (m/m). */
const COVER_ALTITUDE_M = 150;
const COVER_LOSS_PER_M = 1.5;
/** Cover lost across a full mountain belt (m). */
const COVER_BELT_LOSS_M = 2500;
/** Tops of the layers (m above the base of the cover): sandstone, shale, limestone; chalk above. */
const LAYER_TOPS_M = [150, 400, 1000];

// Granite plutons: blobs about 10–30 km across.
const PLUTON_KM = 45;
const PLUTON_THRESHOLD = 0.36;
// Greenstone and soapstone: narrow lenses (ridged noise crests).
const GREENSTONE_KM = 70;
const GREENSTONE_BELT = 0.68;
const GREENSTONE_SHIELD = 0.8;
const SOAPSTONE_KM = 40;
const SOAPSTONE_THRESHOLD = 0.86;
/** Share of outlying islands that are volcanic. */
const VOLCANIC_ISLAND_SHARE = 0.4;
/** Below the shelf edge by this much (m), the seabed is oceanic basalt. */
const OCEAN_FLOOR_BELOW_SHELF_M = 300;

/** Ice carries till this far (km) before the local rock makes up 1 − 1/e of it. */
const TILL_TRANSPORT_KM = 15;

/**
 * Bedrock for every tile, and what the soil was made from: local rock, rock
 * carried by the ice from up-glacier, or sediment washed down the rivers.
 * Run after soil, before biomes.
 */
export function applyGeology(map: HexMap, p: GeologyParams, rng: Rng, fields: TerrainFields, islands: IslandSeed[]): void {
  assignBedrock(map, p, rng, fields, islands);
  assignParentMaterial(map, p.tileSizeKm);
}

function assignBedrock(map: HexMap, p: GeologyParams, rng: Rng, fields: TerrainFields, islands: IslandSeed[]): void {
  const size = sizeForWidth(p.tileSizeKm);
  const basin = makeFbm(rng.fork('basin'), { octaves: 4 });
  const pluton = makeFbm(rng.fork('pluton'), { octaves: 3 });
  const green = makeRidged(rng.fork('greenstone'), { octaves: 3 });
  const soap = makeRidged(rng.fork('soapstone'), { octaves: 2 });
  const volcanicRng = rng.fork('volcanic');
  const volcanic = islands.map(() => volcanicRng.next() < VOLCANIC_ISLAND_SHARE);
  const belt = blurField(map, fields.ridge, BELT_SMOOTHING_KM, p.tileSizeKm);

  for (let i = 0; i < map.count; i++) {
    const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
    const b = smoothstep(BELT_RIDGE[0], BELT_RIDGE[1], belt[i]!);
    const k = fields.landmass[i]!;
    // The landscape before the ice carved it.
    const preglacial = map.ground[i]! + Math.max(0, map.glacialErosion[i]!);
    let cover = COVER_M * (basin(x / BASIN_KM, y / BASIN_KM) - BASIN_START);
    cover -= COVER_LOSS_PER_M * Math.max(0, preglacial - COVER_ALTITUDE_M);
    cover -= COVER_BELT_LOSS_M * b;
    cover -= Math.max(0, map.glacialErosion[i]!);

    let rock: RockType;
    if (map.ground[i]! < -(p.shelfDepthM + OCEAN_FLOOR_BELOW_SHELF_M)) rock = Rock.BASALT;
    else if (k >= 0 && volcanic[k]) rock = Rock.BASALT;
    else if (cover > 0) {
      rock = cover < LAYER_TOPS_M[0]! ? Rock.SANDSTONE : cover < LAYER_TOPS_M[1]! ? Rock.SHALE : cover < LAYER_TOPS_M[2]! ? Rock.LIMESTONE : Rock.CHALK;
    } else if (pluton(x / PLUTON_KM, y / PLUTON_KM) > PLUTON_THRESHOLD) rock = Rock.GRANITE;
    else if (b > 0.3 && soap(x / SOAPSTONE_KM + 17.3, y / SOAPSTONE_KM - 4.1) > SOAPSTONE_THRESHOLD) rock = Rock.SOAPSTONE;
    else if (green(x / GREENSTONE_KM - 9.7, y / GREENSTONE_KM + 2.9) > GREENSTONE_SHIELD - (GREENSTONE_SHIELD - GREENSTONE_BELT) * b)
      rock = Rock.GREENSTONE;
    else if (b > 0 && belt[i]! < BELT_CORE) rock = Rock.SCHIST;
    else rock = Rock.GNEISS;
    map.bedrock[i] = rock;
  }
}

/**
 * Glacial till is mostly rock carried a few tens of km by the ice; river
 * sediments are a mix of their catchment. The dominant rock and the
 * richness of that mix go into `parentRock` and `soilBase`.
 */
function assignParentMaterial(map: HexMap, tileSizeKm: number): void {
  const n = map.count;
  const K = ROCK_COUNT;
  const iced = (i: number) => map.iceThickness[i]! > 0;

  // Ice: each tile's debris is part local rock, part what the ice brought in.
  // Upstream tiles first (highest ice surface), passing debris to the steepest
  // lower neighbour; the tiles just beyond the ice front receive it as moraine.
  const ice = new Float32Array(n * K);
  const received = new Float32Array(n);
  const keep = 1 - Math.exp(-tileSizeKm / TILL_TRANSPORT_KM);
  const order: number[] = [];
  for (let i = 0; i < n; i++) if (iced(i)) order.push(i);
  order.sort((a, b) => map.iceSurface[b]! - map.iceSurface[a]!);
  const height = (j: number) => (iced(j) ? map.iceSurface[j]! : map.surface(j));
  for (const i of order) {
    const o = i * K;
    if (received[i]! > 0) {
      for (let k = 0; k < K; k++) ice[o + k] = (ice[o + k]! / received[i]!) * (1 - keep);
      ice[o + map.bedrock[i]!] += keep;
    } else ice[o + map.bedrock[i]!] = 1;
    let to = -1;
    let lowest = map.iceSurface[i]!;
    for (let d = 0; d < 6; d++) {
      const j = map.neighbors[i * 6 + d]!;
      if (j >= 0 && height(j) < lowest) {
        lowest = height(j);
        to = j;
      }
    }
    if (to < 0) continue;
    const w = Math.max(1, map.iceFlux[i]!);
    for (let k = 0; k < K; k++) ice[to * K + k] += w * ice[o + k]!;
    received[to] += w;
  }
  // Tiles beyond the front: pure ice-carried debris.
  for (let i = 0; i < n; i++) {
    if (iced(i) || received[i]! <= 0) continue;
    for (let k = 0; k < K; k++) ice[i * K + k] = ice[i * K + k]! / received[i]!;
  }
  const hasIce = (i: number) => iced(i) || received[i]! > 0;

  // Rivers: the mean of the ground material over the catchment, upstream first.
  const ground = (i: number, k: number) => (hasIce(i) ? ice[i * K + k]! : map.bedrock[i] === k ? 1 : 0);
  const river = new Float32Array(n * K);
  const area = new Float32Array(n);
  const inflow = new Int32Array(n);
  for (let i = 0; i < n; i++) if (map.downstream[i]! >= 0) inflow[map.downstream[i]!]++;
  const queue: number[] = [];
  for (let i = 0; i < n; i++) if (inflow[i] === 0) queue.push(i);
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!;
    area[i] += 1;
    for (let k = 0; k < K; k++) river[i * K + k] += ground(i, k);
    const j = map.downstream[i]!;
    if (j < 0) continue;
    area[j] += area[i]!;
    for (let k = 0; k < K; k++) river[j * K + k] += river[i * K + k]!;
    if (--inflow[j] === 0) queue.push(j);
  }

  const mix = new Float32Array(K);
  for (let i = 0; i < n; i++) {
    const s = map.soil[i]!;
    if (map.waterBody[i] !== DRY || s === Soil.ROCK || s === Soil.RESIDUAL) {
      mix.fill(0);
      mix[map.bedrock[i]!] = 1;
    } else if (s === Soil.OUTWASH || s === Soil.ALLUVIUM || s === Soil.LAKE_CLAY || s === Soil.MARINE_CLAY) {
      for (let k = 0; k < K; k++) mix[k] = area[i]! > 0 ? river[i * K + k]! / area[i]! : ground(i, k);
    } else {
      for (let k = 0; k < K; k++) mix[k] = ground(i, k);
    }
    let best = 0;
    let base = 0;
    for (let k = 0; k < K; k++) {
      if (mix[k]! > mix[best]!) best = k;
      base += mix[k]! * ROCK_INFO[k as RockType].base;
    }
    map.parentRock[i] = best;
    map.soilBase[i] = base;
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
