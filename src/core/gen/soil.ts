import { DRY, type HexMap } from '../map';
import { gradient } from '../neighbourhood';

/** Soil classes. 0 is reserved for water. */
export const Soil = {
  NONE: 0,
  /** Bare or thinly covered bedrock: cliffs, and ground scoured by fast ice. */
  ROCK: 1,
  /** Ground moraine: stony clay left under the ice sheet near its edge. */
  TILL: 2,
  /** End moraine: ridges of sand, gravel and boulders at the old ice fronts. */
  MORAINE: 3,
  /** Outwash: sand and gravel laid down by meltwater rivers beyond the ice. */
  OUTWASH: 4,
  /** Silt and clay settled in a former lake or filled basin. */
  LAKE_CLAY: 5,
  /** River sediments on valley floors. */
  ALLUVIUM: 6,
  /** Waterlogged organic soil: bogs and mires. */
  PEAT: 7,
  /** Soil weathered in place from the bedrock, where there was no ice. */
  RESIDUAL: 8,
  /** Silt and clay laid down on the sea floor after the ice age, now raised above the sea. */
  MARINE_CLAY: 9,
  /** Sand and gravel of the old shores, washed by the waves as the land rose. */
  BEACH: 10,
} as const;
export type SoilClass = (typeof Soil)[keyof typeof Soil];

export interface SoilInfo {
  name: string;
  /** Typical depth to bedrock (m). */
  depthM: number;
  /** Rough agricultural fertility, 0–1. */
  fertility: number;
}

export const SOIL_INFO: Record<SoilClass, SoilInfo> = {
  [Soil.NONE]: { name: 'none', depthM: 0, fertility: 0 },
  [Soil.ROCK]: { name: 'thin soil on rock', depthM: 0.3, fertility: 0.1 },
  [Soil.TILL]: { name: 'till', depthM: 4, fertility: 0.55 },
  [Soil.MORAINE]: { name: 'moraine gravel', depthM: 20, fertility: 0.3 },
  [Soil.OUTWASH]: { name: 'outwash sand', depthM: 15, fertility: 0.3 },
  [Soil.LAKE_CLAY]: { name: 'lake clay', depthM: 20, fertility: 0.9 },
  [Soil.ALLUVIUM]: { name: 'river alluvium', depthM: 10, fertility: 0.85 },
  [Soil.PEAT]: { name: 'peat', depthM: 3, fertility: 0.15 },
  [Soil.RESIDUAL]: { name: 'weathered soil', depthM: 2, fertility: 0.5 },
  [Soil.MARINE_CLAY]: { name: 'marine clay', depthM: 20, fertility: 0.85 },
  [Soil.BEACH]: { name: 'old beach sand', depthM: 4, fertility: 0.25 },
};

export interface SoilParams {
  tileSizeKm: number;
  riverMinFlow: number;
}

/** Slopes steeper than this (m/m, ~19°) hold only thin soil. */
const STEEP = 0.35;
/** Ice this far (km) inside its margin scoured the bed rather than leaving till. */
const SCOUR_KM = 25;
/** …if it also carved at least this deep (m). */
const SCOUR_MIN_CARVE_M = 100;
/** Below the old shoreline: ground that was under less than this much sea (m) is beach sand… */
const BEACH_DEPTH_M = 10;
/** …deeper ground marine clay, unless steeper than this (m/m): waves and slides kept slopes bare. */
const MARINE_CLAY_MAX_SLOPE = 0.08;
/** Meltwater laid outwash this far (km) down the rivers from the ice fronts. */
const OUTWASH_KM = 30;
/** Rivers flatter than this (m/m) build floodplains. */
const FLOODPLAIN_GRADIENT = 0.004;
/** Flat enough for bogs (m/m). */
const FLAT = 0.012;
/** Bogs need a water table within this depth (m)… */
const BOG_WATER_TABLE_M = 1.5;
/** …and this much runoff (mm/yr), in a cool climate. */
const BOG_MIN_RUNOFF_MM = 500;
const BOG_MAX_TEMP_C = 8;
/** Blanket bog: on gentle slopes too where it is wet and cool enough. */
const BLANKET_BOG_RUNOFF_MM = 1500;
const BLANKET_BOG_SLOPE = 0.05;
const BLANKET_BOG_MAX_TEMP_C = 6;

/**
 * Soil class and depth for each land tile, from the glacial history, the
 * drainage, the old shorelines and the climate. Run after climate and shorelines.
 */
export function applySoil(map: HexMap, p: SoilParams, fineSlope: Float32Array | null = null): void {
  const { count, soil, soilDepth } = map;
  const iced = (i: number) => map.iceFlux[i]! > 0;
  const marginKm = distanceInsideIce(map, p.tileSizeKm);
  const outwash = outwashTiles(map, p.tileSizeKm);

  for (let i = 0; i < count; i++) {
    if (map.waterBody[i] !== DRY) {
      soil[i] = Soil.NONE;
      soilDepth[i] = 0;
      continue;
    }
    let slope: number;
    if (fineSlope) slope = fineSlope[i]!;
    else {
      const g = gradient(map, i, p.tileSizeKm, (j) => map.surface(j));
      slope = Math.hypot(g.x, g.y);
    }
    const river = map.flow[i]! >= p.riverMinFlow;
    // Gradient along the river, for floodplains.
    const down = map.downstream[i]!;
    const riverSlope = down >= 0 ? (map.ground[i]! - map.surface(down)) / (p.tileSizeKm * 1000) : 0;
    const waterTable = map.ground[i]! - map.water[i]!;
    const t = map.temperature[i]!;
    const wet = map.runoff[i]!;

    let c: SoilClass;
    if (slope > STEEP) c = Soil.ROCK;
    else if (map.glacialErosion[i]! < 0) c = Soil.MORAINE;
    else if (slope < FLAT && waterTable < BOG_WATER_TABLE_M && !river && wet > BOG_MIN_RUNOFF_MM && t < BOG_MAX_TEMP_C)
      c = Soil.PEAT;
    else if (slope < BLANKET_BOG_SLOPE && wet > BLANKET_BOG_RUNOFF_MM && t < BLANKET_BOG_MAX_TEMP_C) c = Soil.PEAT;
    else if (river && riverSlope < FLOODPLAIN_GRADIENT) c = Soil.ALLUVIUM;
    else if (map.postglacialSea[i] && map.marineLimit[i]! - map.ground[i]! < BEACH_DEPTH_M) c = Soil.BEACH;
    else if (map.postglacialSea[i] && slope < MARINE_CLAY_MAX_SLOPE) c = Soil.MARINE_CLAY;
    else if (map.sediment[i]! > 0) c = Soil.LAKE_CLAY;
    else if (outwash[i]) c = Soil.OUTWASH;
    else if (iced(i)) c = marginKm[i]! > SCOUR_KM && map.glacialErosion[i]! > SCOUR_MIN_CARVE_M ? Soil.ROCK : Soil.TILL;
    else c = Soil.RESIDUAL;
    soil[i] = c;
    // Thinner on slopes.
    soilDepth[i] = SOIL_INFO[c].depthM * Math.max(0.1, 1 - slope / STEEP);
  }
}

/**
 * Agricultural fertility, 0–1: the soil class's, richer or poorer by the lime
 * and nutrients of the rock it was made from. Run after geology.
 */
export function soilFertility(map: HexMap, i: number): number {
  return Math.min(1, SOIL_INFO[map.soil[i] as SoilClass].fertility * (0.5 + map.soilBase[i]!));
}

/** For glaciated tiles: distance (km) in from the edge of the ice. 0 elsewhere. */
function distanceInsideIce(map: HexMap, tileSizeKm: number): Float32Array {
  const dist = new Float32Array(map.count).fill(Infinity);
  const queue: number[] = [];
  for (let i = 0; i < map.count; i++) {
    if (map.iceFlux[i]! <= 0) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!;
    for (let d = 0; d < 6; d++) {
      const n = map.neighbors[i * 6 + d]!;
      if (n >= 0 && dist[n] === Infinity) {
        dist[n] = dist[i]! + tileSizeKm;
        queue.push(n);
      }
    }
  }
  for (let i = 0; i < map.count; i++) if (dist[i] === Infinity) dist[i] = 1e4;
  return dist;
}

/** Ice-free land along the rivers leading away from the ice fronts. */
function outwashTiles(map: HexMap, tileSizeKm: number): Uint8Array {
  const out = new Uint8Array(map.count);
  const steps = Math.max(1, Math.round(OUTWASH_KM / tileSizeKm));
  for (let i = 0; i < map.count; i++) {
    if (map.iceFlux[i]! <= 0) continue;
    let j = map.downstream[i]!;
    if (j < 0 || map.iceFlux[j]! > 0) continue;
    for (let k = 0; k < steps && j >= 0 && map.waterBody[j] === DRY && map.iceFlux[j]! <= 0; k++) {
      out[j] = 1;
      j = map.downstream[j]!;
    }
  }
  return out;
}
