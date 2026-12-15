import { DRY, type HexMap } from '../map';
import { potentialEvaporation } from './climate';
import { SUN_WARMING_C } from './insolation';
import { Soil } from './soil';

/** Biomes. 0 is reserved for water. */
export const Biome = {
  NONE: 0,
  /** Permanent snow and present-day glaciers. */
  ICE: 1,
  /** High-alpine rock and scree with patchy plants. */
  BARREN: 2,
  /** Alpine tundra and heath above the tree line. */
  TUNDRA: 3,
  /** Treeless coastal heath and moor on poor, wet, windy ground. */
  HEATH: 4,
  /** Bog and mire. */
  BOG: 5,
  /** Conifer forest (spruce and pine) on ordinary ground. */
  BOREAL: 6,
  /** Pine forest on poor, dry or sandy ground. */
  PINE: 7,
  /** Mixed forest: no tree group dominates. */
  MIXED: 8,
  /** Broadleaf deciduous forest. */
  DECIDUOUS: 9,
  /** Meadow and parkland, too dry for closed forest. */
  GRASSLAND: 10,
  /** Dry grass steppe. */
  STEPPE: 11,
  /** Birch forest: the belt below the tree line, and wet ground in the north. */
  BIRCH: 12,
} as const;
export type BiomeClass = (typeof Biome)[keyof typeof Biome];

export const BIOME_NAMES: Record<BiomeClass, string> = {
  [Biome.NONE]: 'water',
  [Biome.ICE]: 'snow and ice',
  [Biome.BARREN]: 'alpine rock',
  [Biome.TUNDRA]: 'alpine tundra',
  [Biome.HEATH]: 'heath',
  [Biome.BOG]: 'bog',
  [Biome.BOREAL]: 'boreal forest',
  [Biome.PINE]: 'pine forest',
  [Biome.MIXED]: 'mixed forest',
  [Biome.DECIDUOUS]: 'deciduous forest',
  [Biome.GRASSLAND]: 'grassland',
  [Biome.STEPPE]: 'steppe',
  [Biome.BIRCH]: 'birch forest',
};

/** Warmest-month mean (°C) below which snow lasts all year… */
const ICE_SUMMER_C = 0;
/** …plants barely grow… */
const BARREN_SUMMER_C = 4;
/** Trees thin out over this range of warmest-month mean (°C): the tree line is at its middle. */
const TREE_LINE_C: [number, number] = [9, 11];
/** Tree cover over this range of moisture (precipitation / potential evaporation): forest from its middle up. */
const FOREST_MOISTURE: [number, number] = [0.55, 0.95];
/** Below this moisture, open land is steppe rather than grassland. */
const STEPPE_MOISTURE = 0.5;
/** A water table this shallow (m) gives trees the most extra water (riverside woods); none below the deeper. */
const GROUNDWATER_M: [number, number] = [1, 5];
const GROUNDWATER_MOISTURE = 0.4;
/** Coastal heath: on rock where summers are cool and the climate oceanic. */
const HEATH_MAX_SUMMER_C = 15;
const HEATH_MAX_SWING_C = 8;
/** Scattered trees on bogs and heath. */
const BOG_TREES = 0.15;
const HEATH_TREES = 0.05;
/** A tree group with at least this share of the trees names the forest. */
const DOMINANT = 0.55;
/** Soils poorer than this in lime and nutrients (soilBase) favour pine. */
const POOR_BASE = 0.2;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Vegetation for each land tile: tree cover and its make-up (broadleaf,
 * conifer, birch), both changing smoothly with climate and sharply only where
 * the ground does, and the biome that names it. Run after soil and geology.
 */
export function applyBiomes(map: HexMap): void {
  for (let i = 0; i < map.count; i++) {
    if (map.waterBody[i] !== DRY) {
      map.biome[i] = Biome.NONE;
      map.treeCover[i] = 0;
      map.broadleaf[i] = 0;
      map.conifer[i] = 0;
      map.birch[i] = 0;
      continue;
    }
    map.biome[i] = classify(map, i);
  }
}

/** Ground that only pine does well on: rock, gravel, sand, or acid granite and sandstone soils. */
function poorGround(map: HexMap, i: number): boolean {
  const soil = map.soil[i]!;
  if (soil === Soil.ROCK || soil === Soil.OUTWASH || soil === Soil.MORAINE || soil === Soil.BEACH) return true;
  return map.soilBase[i]! < POOR_BASE && soil !== Soil.ALLUVIUM && soil !== Soil.LAKE_CLAY && soil !== Soil.MARINE_CLAY;
}

function classify(map: HexMap, i: number): BiomeClass {
  const t = map.temperature[i]!;
  // Sunny slopes are warmer for plants, shady ones cooler: the treeline climbs higher facing the sun.
  const summer = t + map.seasonality[i]! + SUN_WARMING_C * (map.insolation[i]! - 1);
  const soil = map.soil[i]!;
  const moisture = map.precipitation[i]! / potentialEvaporation(t);
  // Trees reach groundwater that grass can't: woods along rivers and in damp hollows.
  const waterTable = map.ground[i]! - map.water[i]!;
  const rooted = moisture + GROUNDWATER_MOISTURE * (1 - smoothstep(GROUNDWATER_M[0], GROUNDWATER_M[1], waterTable));
  const warmEnough = smoothstep(TREE_LINE_C[0], TREE_LINE_C[1], summer);
  const wetEnough = smoothstep(FOREST_MOISTURE[0], FOREST_MOISTURE[1], rooted);
  let trees = warmEnough * wetEnough;

  let biome: BiomeClass;
  if (summer < ICE_SUMMER_C) biome = Biome.ICE;
  else if (summer < BARREN_SUMMER_C) biome = Biome.BARREN;
  else if (warmEnough < 0.5) biome = Biome.TUNDRA;
  else if (soil === Soil.PEAT) biome = Biome.BOG;
  else if (wetEnough < 0.5) biome = rooted < STEPPE_MOISTURE ? Biome.STEPPE : Biome.GRASSLAND;
  else if (soil === Soil.ROCK && summer < HEATH_MAX_SUMMER_C && map.seasonality[i]! < HEATH_MAX_SWING_C) biome = Biome.HEATH;
  else biome = Biome.MIXED; // named by its trees below
  if (biome === Biome.ICE || biome === Biome.BARREN) trees = 0;
  else if (biome === Biome.BOG) trees = Math.min(trees, BOG_TREES);
  else if (biome === Biome.HEATH) trees = Math.min(trees, HEATH_TREES);
  map.treeCover[i] = trees;

  // The make-up of the trees. Broadleaf (oak, ash, elm, lime) needs warm summers
  // and does best on rich soil; conifers (pine, spruce) take poor ground and cool
  // summers; birch forms the belt at the tree line and grows on wet ground.
  const poor = poorGround(map, i) ? 1 : 0;
  const rich = Math.min(1, map.soilBase[i]!);
  const wet = soil === Soil.PEAT || waterTable < 1 ? 1 : 0;
  const wBroad = 1.6 * smoothstep(12.5, 17, summer) * (0.35 + 0.65 * rich) * (1 - 0.5 * poor);
  const wConifer = (0.5 + 0.7 * poor + 0.4 * (1 - rich)) * (1 - 0.6 * smoothstep(15, 19, summer)) * smoothstep(10.5, 12.5, summer);
  const wBirch = 0.2 + (1 - smoothstep(10.5, 12.5, summer)) + 0.3 * wet;
  const sum = wBroad + wConifer + wBirch;
  map.broadleaf[i] = wBroad / sum;
  map.conifer[i] = wConifer / sum;
  map.birch[i] = wBirch / sum;

  if (biome !== Biome.MIXED) return biome;
  if (map.birch[i]! >= 0.5) return Biome.BIRCH;
  if (map.broadleaf[i]! >= DOMINANT) return Biome.DECIDUOUS;
  if (map.conifer[i]! >= DOMINANT) return poor ? Biome.PINE : Biome.BOREAL;
  return Biome.MIXED;
}
