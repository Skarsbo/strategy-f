import { Biome } from '../gen/biome';
import { potentialEvaporation } from '../gen/climate';
import { SUN_WARMING_C } from '../gen/insolation';
import { mixMoraine, Soil, soilFertility } from '../gen/soil';
import { hexToPixel, pixelToHex, sizeForWidth } from '../hex';
import { DRY, HexMap, OCEAN } from '../map';
import { clamp01, smoothstep } from '../math';
import { forEachWithin, gradient } from '../neighbourhood';
import { SPECIES_BY_ID, type SpeciesId, type Wildlife } from '../wildlife';

/**
 * What the land can give people: food, fodder and wood per tile and year, and
 * how good each tile is for landing a ship or starting a farm. The basis for
 * where settlers go. Worked out once from the untouched land; clearing forest
 * and hunting out the game come with the settlers.
 *
 * The figures are rough, for small unimproved breeds and iron-age tools.
 */

export type LandValueId = 'farm' | 'landing' | 'grain' | 'hay' | 'grazing' | 'wood' | 'hunting' | 'fishing';
export type LandValueGroup = 'site' | 'farming' | 'wild';

export const LAND_VALUE_GROUPS: Record<LandValueGroup, string> = {
  site: 'Places to settle',
  farming: 'Farming',
  wild: 'Wild food and wood',
};

export interface LandValueInfo {
  id: LandValueId;
  group: LandValueGroup;
  name: string;
  note: string;
}

export const LAND_VALUES: readonly LandValueInfo[] = [
  { id: 'farm', group: 'site', name: 'farm sites', note: 'Where a first farm would do well: hay without clearing, soil for grain, fresh water, wild food and wood within an hour’s walk.' },
  { id: 'landing', group: 'site', name: 'landing places', note: 'Where a ship can be pulled ashore: sheltered from the open sea, low ground behind the beach, fresh water.' },
  { id: 'grain', group: 'farming', name: 'grain', note: 'Barley on the ground that could be ploughed, once cleared of trees.' },
  { id: 'hay', group: 'farming', name: 'hay', note: 'Winter fodder from ground that is open today: shore and river meadows, bogs, glades. A cow needs about 2 tonnes.' },
  { id: 'grazing', group: 'farming', name: 'summer grazing', note: 'Cattle the land can feed over the summer, in the woods and on open ground.' },
  { id: 'wood', group: 'wild', name: 'wood growth', note: 'Wood that grows back each year.' },
  { id: 'hunting', group: 'wild', name: 'hunting', note: 'Game and birds that can be taken year after year without thinning them out.' },
  { id: 'fishing', group: 'wild', name: 'fishing and shore', note: 'Fish, shellfish, seals and seabirds that can be taken year after year.' },
];

export const LAND_VALUE_BY_ID = Object.fromEntries(LAND_VALUES.map((v) => [v.id, v])) as Record<LandValueId, LandValueInfo>;

/** Farm sites and landing places below this aren't worth considering. */
const UNSUITABLE = 0.12;

/** How good a site is (0–1), in words. */
export function siteLabel(v: number): string {
  return v >= 0.6 ? 'excellent' : v >= 0.45 ? 'good' : v >= 0.3 ? 'fair' : v >= UNSUITABLE ? 'poor' : 'unsuitable';
}

/** Winter hay for one cow (t). */
export const HAY_PER_COW_T = 2;

/** Barley harvest on the best soil in a warm enough, not too wet summer (kg/ha, seed included). */
const BEST_GRAIN_KG_HA = 1100;
/**
 * Growing degree-days above 5 °C that barley needs: hopeless below the first,
 * safe above the second. (Orkney's bere has ~940, Lofoten's barley ~760; the
 * limit then falls near 600 m, as in southern Norway.)
 */
const GRAIN_DEGREE_DAYS: [number, number] = [700, 1050];
/** Yearly rain (mm) at which grain starts to suffer, and is at its worst (half). */
const GRAIN_TOO_WET_MM: [number, number] = [1200, 2500];
/** Grass and grain give less in dry country: in full from this moisture (precipitation / potential evaporation), none at 0. */
const ENOUGH_MOISTURE = 0.9;
/** Slopes (m/m) where ploughing gets hard, and where there is next to nothing level enough. */
const PLOUGH_SLOPE: [number, number] = [0.05, 0.25];
/** Share of the ground an ard can work, by soil: the rest is stones, wet or rock. */
const PLOUGH_SOIL: Partial<Record<number, number>> = {
  [Soil.ROCK]: 0.03,
  [Soil.TILL]: 0.45,
  [Soil.MORAINE]: 0.25,
  [Soil.OUTWASH]: 0.7,
  [Soil.LAKE_CLAY]: 0.65,
  [Soil.ALLUVIUM]: 0.7,
  [Soil.PEAT]: 0.03,
  [Soil.RESIDUAL]: 0.55,
  [Soil.MARINE_CLAY]: 0.7,
  [Soil.BEACH]: 0.6,
};

/** Hay (t/ha) and grazing (kg of fodder per ha and summer) of open ground, by what it is. */
const OPEN_GROUND: Partial<Record<number, { hay: number; graze: number }>> = {
  [Biome.ICE]: { hay: 0, graze: 0 },
  [Biome.BARREN]: { hay: 0, graze: 20 },
  [Biome.TUNDRA]: { hay: 0.15, graze: 250 },
  [Biome.HEATH]: { hay: 0.2, graze: 300 },
  [Biome.BOG]: { hay: 0.5, graze: 200 },
  [Biome.STEPPE]: { hay: 0.5, graze: 600 },
};
/** Thin woods and grassland. */
const GRASS = { hay: 0.8, graze: 900 };
/** Meadows in the forest: flooded river banks, seashores and glades (t/ha, kg/ha). */
const MEADOW = { hay: 1.1, graze: 1100 };
/** Meadow cleared from the forest gets no silt or seaweed as the natural ones do, and little manure: the grass soon grows thinner (t/ha at best). */
const CLEARED_HAY = 0.7;
/** Share of a wooded tile that is meadow: glades everywhere, more on flat shores and river flats. */
const GLADES = 0.01;
const SHORE_MEADOWS = 0.07;
const RIVER_MEADOWS = 0.1;
const LAKE_MEADOWS = 0.04;
/** River meadows: along streams from this flow (m³/s), where the valley floor is flatter than this (m/m). */
const MEADOW_FLOW = 0.5;
const MEADOW_SLOPE: [number, number] = [0.01, 0.06];
/** Too steep to mow (m/m). */
const MOW_SLOPE: [number, number] = [0.15, 0.4];
/** Grazing on the forest floor (kg/ha and summer): leaves and grass under birch and broadleaf, little under conifers. */
const GRAZE_LEAFY = 200;
const GRAZE_CONIFER = 80;
/** Fodder for a small cow over the summer (kg). */
const COW_SUMMER_KG = 1000;

/** Wood growth in full forest on good, warm ground (m³/ha and year). */
const WOOD_M3_HA = 5;

/** Food energy a person needs in a year (Mcal), about 2500 kcal a day. */
export const PERSON_MCAL = 900;
/** Food energy (Mcal) in one animal, or one tonne of fish or shellfish as caught. */
export const FOOD_MCAL: Partial<Record<SpeciesId, number>> = {
  hare: 2,
  deer: 60,
  moose: 280,
  boar: 90,
  reindeer: 70,
  beaver: 20,
  grouse: 1.5,
  ptarmigan: 0.5,
  duck: 1.2,
  goose: 5,
  eider: 2.5,
  seabird: 1.5,
  seal: 200,
  lakeFish: 700,
  salmon: 1000,
  seaFish: 700,
  shellfish: 160,
};
const SHORE_FOOD: ReadonlySet<SpeciesId> = new Set(['lakeFish', 'salmon', 'seaFish', 'shellfish', 'seal', 'seabird', 'eider']);

/** Open water longer than this (km) no longer makes the waves worse. */
const FETCH_KM = 30;
const FETCH_DIRECTIONS = 12;
/** Mean open water around a landing place (km): calm below the first, exposed above the second. */
const SHELTER_KM: [number, number] = [2, 14];
/** Streams this big (m³/s) are reliable drinking water. */
const DRINK_FLOW: [number, number] = [0.01, 0.1];
/** Land behind a landing place: easy below the first altitude (m), cliffs above the second. */
const BEACH_ALTITUDE_M: [number, number] = [20, 90];

/** How far a farm reaches for its daily work, and for wild food (km). */
export const FARM_REACH_KM = 2;
const WILD_REACH_KM = 5;

/** The figure that fills the colour scale, for each value (in the unit of its array). */
const FULL_SCALE: Record<LandValueId, number> = {
  farm: 0.75,
  landing: 1,
  grain: 0.5,
  hay: 60,
  grazing: 60,
  wood: 450,
  hunting: 0.15,
  fishing: 1.6,
};

export interface LandParams {
  tileSizeKm: number;
  windFromDeg: number;
}

/** Degree-days above `base` in a year whose temperature is mean + swing × cos. */
export function growingDegreeDays(meanC: number, swingC: number, baseC: number): number {
  const above = meanC - baseC;
  if (above >= swingC) return 365 * above;
  if (above <= -swingC) return 0;
  const half = Math.acos(-above / swingC); // half the season, as an angle
  return (365 / Math.PI) * (above * half + swingC * Math.sin(half));
}

export class LandValues {
  /** Barley on ploughed ground (kg/ha, seed included). */
  readonly grainKgHa: Float32Array;
  /** Share of the tile that could be ploughed once cleared. */
  readonly ploughable: Float32Array;
  /** Share of the tile that is open ground or meadow today. */
  readonly open: Float32Array;
  /** Fresh water at hand, 0–1. */
  readonly freshWater: Float32Array;
  /** Shelter from the sea on coastal land, 0–1; 0 elsewhere. */
  readonly shelter: Float32Array;
  /** Hay (t/ha) from meadow cleared from the forest and kept open. */
  readonly meadowTHa: Float32Array;
  /** Share of the tile that is wooded today, but could be cleared and mown. */
  readonly clearable: Float32Array;
  /** Hay (t) on all the open ground within a farm's reach. */
  readonly hayNearT: Float32Array;
  /**
   * Per tile: farm and landing 0–1; grain t/ha over the whole tile; the rest
   * per km² and year: hay in tonnes, grazing in cattle, wood in m³, hunting
   * and fishing in people fed.
   */
  readonly value: Record<LandValueId, Float32Array>;
  /** Where animals live, untouched (per km²). */
  readonly habitat: Wildlife['habitat'];
  /** Area of a tile (km²). */
  readonly tileKm2: number;

  constructor(map: HexMap, p: LandParams, wildlife: Wildlife) {
    const n = map.count;
    const array = () => new Float32Array(n);
    this.tileKm2 = HexMap.tileAreaM2(p.tileSizeKm) / 1e6;
    this.grainKgHa = array();
    this.ploughable = array();
    this.open = array();
    this.freshWater = array();
    this.shelter = array();
    this.meadowTHa = array();
    this.clearable = array();
    this.hayNearT = array();
    this.value = { farm: array(), landing: array(), grain: array(), hay: array(), grazing: array(), wood: array(), hunting: array(), fishing: array() };

    this.habitat = wildlife.habitat;
    this.wildFood(wildlife);
    for (let i = 0; i < n; i++) if (map.waterBody[i] === DRY) this.landTile(map, i, p);
    const exposure = new Map<number, number>();
    for (let i = 0; i < n; i++) if (map.waterBody[i] === DRY) this.landing(map, i, p, exposure);
    this.farmSites(map, p);
  }

  /** A value on the 0–1 colour scale. */
  relative(id: LandValueId, i: number): number {
    const from = id === 'farm' ? UNSUITABLE : 0;
    return clamp01((this.value[id][i]! - from) / (FULL_SCALE[id] - from));
  }

  /** What can be taken every year: about a quarter of the yearly growth rate × the untouched population. */
  private wildFood(wildlife: Wildlife): void {
    for (const [id, mcal] of Object.entries(FOOD_MCAL) as [SpeciesId, number][]) {
      const out = SHORE_FOOD.has(id) ? this.value.fishing : this.value.hunting;
      const capacity = wildlife.habitat[id];
      const people = ((SPECIES_BY_ID[id].growth / 4) * mcal) / PERSON_MCAL;
      for (let i = 0; i < out.length; i++) out[i]! += capacity[i]! * people;
    }
  }

  private landTile(map: HexMap, i: number, p: LandParams): void {
    const g = gradient(map, i, p.tileSizeKm, (j) => map.surface(j));
    const slope = Math.hypot(g.x, g.y);
    const soil = map.soil[i]!;
    const biome = map.biome[i]!;
    const trees = map.treeCover[i]!;
    // Sunny slopes have warmer summers, but not warmer winters.
    const sun = 0.5 * SUN_WARMING_C * (map.insolation[i]! - 1);
    const mean = map.temperature[i]! + sun;
    const swing = map.seasonality[i]! + sun;
    const degreeDays = growingDegreeDays(mean, swing, 5);
    /** Growth of grass and trees with the length and warmth of the summer. */
    const growth = smoothstep(100, 1300, degreeDays);
    const fertility = soilFertility(map, i);
    const moist = Math.min(1, map.precipitation[i]! / potentialEvaporation(map.temperature[i]!) / ENOUGH_MOISTURE);

    const wet = 1 - 0.5 * smoothstep(GRAIN_TOO_WET_MM[0], GRAIN_TOO_WET_MM[1], map.precipitation[i]!);
    this.grainKgHa[i] = BEST_GRAIN_KG_HA * (0.3 + 0.7 * fertility) * wet * moist * smoothstep(GRAIN_DEGREE_DAYS[0], GRAIN_DEGREE_DAYS[1], degreeDays);
    this.ploughable[i] = mixMoraine(map, i, PLOUGH_SOIL[soil] ?? 0, PLOUGH_SOIL[Soil.MORAINE]!) * (1 - smoothstep(PLOUGH_SLOPE[0], PLOUGH_SLOPE[1], slope));
    this.value.grain[i] = (this.grainKgHa[i]! / 1000) * this.ploughable[i]!;

    // Meadows within the woods.
    const flat = 1 - smoothstep(MEADOW_SLOPE[0], MEADOW_SLOPE[1], slope);
    const soft = soil === Soil.ROCK ? 0.2 : 1;
    let meadow = GLADES;
    if (map.hasNeighbour(i, (j) => map.waterBody[j] === OCEAN)) meadow += SHORE_MEADOWS * flat * soft;
    if (map.hasNeighbour(i, (j) => map.isLake(j))) meadow += LAKE_MEADOWS * flat * soft;
    meadow += RIVER_MEADOWS * flat * smoothstep(MEADOW_FLOW / 2, MEADOW_FLOW * 2, map.flow[i]!);
    meadow *= trees;
    const open = OPEN_GROUND[biome] ?? GRASS;
    const bare = 1 - trees;
    this.open[i] = bare + meadow;
    const mow = 1 - smoothstep(MOW_SLOPE[0], MOW_SLOPE[1], slope);
    this.value.hay[i] = 100 * mow * growth * (bare * open.hay * moist + meadow * MEADOW.hay);
    this.meadowTHa[i] = CLEARED_HAY * growth * moist * (0.5 + 0.5 * fertility);
    this.clearable[i] = Math.max(0, trees - meadow) * mow * soft;
    const underTrees = GRAZE_CONIFER * map.conifer[i]! + GRAZE_LEAFY * (1 - map.conifer[i]!);
    this.value.grazing[i] = ((100 * growth) / COW_SUMMER_KG) * (bare * open.graze * moist + meadow * MEADOW.graze + (trees - meadow) * underTrees);

    this.value.wood[i] = 100 * WOOD_M3_HA * trees * growth * (0.4 + 0.6 * fertility);

    // Drinking water: a stream here or next door, or a lake.
    let flow = map.flow[i]!;
    let lake = false;
    for (let d = 0; d < 6; d++) {
      const j = map.neighbors[i * 6 + d]!;
      if (j < 0) continue;
      if (map.waterBody[j] === DRY) flow = Math.max(flow, 0.5 * map.flow[j]!);
      else if (map.isLake(j)) lake = true;
    }
    this.freshWater[i] = lake ? 1 : smoothstep(DRINK_FLOW[0], DRINK_FLOW[1], flow);
  }

  private landing(map: HexMap, i: number, p: LandParams, exposure: Map<number, number>): void {
    // The calmest water next to the tile.
    let fetch = Infinity;
    for (let d = 0; d < 6; d++) {
      const j = map.neighbors[i * 6 + d]!;
      if (j < 0 || map.waterBody[j] !== OCEAN) continue;
      let f = exposure.get(j);
      if (f === undefined) exposure.set(j, (f = meanFetch(map, j, p)));
      fetch = Math.min(fetch, f);
    }
    if (fetch === Infinity) return;
    this.shelter[i] = 1 - smoothstep(SHELTER_KM[0], SHELTER_KM[1], fetch);
    const beach = (1 - smoothstep(BEACH_ALTITUDE_M[0], BEACH_ALTITUDE_M[1], map.ground[i]!)) * (map.soil[i] === Soil.ROCK ? 0.5 : 1);
    this.value.landing[i] = this.shelter[i]! * beach * (0.3 + 0.7 * this.freshWater[i]!);
  }

  /** How well a first household would do here, from what lies within reach. */
  private farmSites(map: HexMap, p: LandParams): void {
    const near = Math.max(1, Math.round(FARM_REACH_KM / p.tileSizeKm));
    const far = Math.max(1, Math.round(WILD_REACH_KM / p.tileSizeKm));
    const { hay, wood, hunting, fishing } = this.value;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
      let hayT = 0;
      let woodM3 = 0;
      let wild = 0;
      forEachWithin(map, i, far, (j, dist) => {
        const km = dist * p.tileSizeKm;
        wild += (hunting[j]! + fishing[j]!) * this.tileKm2 * (1 - 0.8 * Math.min(1, km / WILD_REACH_KM));
        if (dist > near) return;
        const w = 1 - 0.6 * Math.min(1, km / FARM_REACH_KM);
        hayT += hay[j]! * this.tileKm2 * w;
        this.hayNearT[i]! += hay[j]! * this.tileKm2;
        woodM3 += wood[j]! * this.tileKm2 * w;
      });
      // Fields lie by the house, a few hectares: what counts is how much they yield, if there is room for them.
      const roomHa = 100 * this.tileKm2 * this.ploughable[i]!;
      const fields = clamp01(this.grainKgHa[i]! / 900) * smoothstep(0, 15, roomHa);
      // Multiplied, so that a farm short of any one thing is a poor farm; each stops mattering once there is enough.
      const enough = (x: number, scale: number) => 0.05 + 0.95 * (1 - Math.exp(-x / scale));
      this.value.farm[i] =
        (0.05 + 0.95 * fields) ** 0.35 *
        enough(hayT, 20) ** 0.35 *
        enough(wild, 12) ** 0.2 *
        enough(woodM3, 300) ** 0.1 *
        (0.4 + 0.6 * this.freshWater[i]!);
    }
  }
}

/** Mean open water (km) around a sea tile, the side the wind comes from counting most. */
function meanFetch(map: HexMap, sea: number, p: LandParams): number {
  const size = sizeForWidth(p.tileSizeKm);
  const from = hexToPixel(map.q[sea]!, map.r[sea]!, size);
  const wind = (p.windFromDeg * Math.PI) / 180;
  let sum = 0;
  let weights = 0;
  for (let k = 0; k < FETCH_DIRECTIONS; k++) {
    const a = (2 * Math.PI * k) / FETCH_DIRECTIONS;
    const w = 1 + 0.6 * Math.cos(a - wind);
    let km = 0;
    while (km < FETCH_KM) {
      const h = pixelToHex(from.x + (km + p.tileSizeKm) * Math.sin(a), from.y - (km + p.tileSizeKm) * Math.cos(a), size);
      const j = map.indexOf(h.q, h.r);
      // Past the edge of the map lies the open sea.
      if (j < 0) km = FETCH_KM;
      else if (map.waterBody[j] !== OCEAN) break;
      else km += p.tileSizeKm;
    }
    sum += w * Math.min(km, FETCH_KM);
    weights += w;
  }
  return sum / weights;
}
