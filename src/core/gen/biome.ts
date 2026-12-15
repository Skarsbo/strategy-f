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
  /** Boreal conifer forest (spruce, pine, birch). */
  BOREAL: 6,
  /** Pine forest on poor, dry or sandy ground. */
  PINE: 7,
  /** Mixed forest. */
  MIXED: 8,
  /** Broadleaf deciduous forest. */
  DECIDUOUS: 9,
  /** Meadow and parkland, too dry for closed forest. */
  GRASSLAND: 10,
  /** Dry grass steppe. */
  STEPPE: 11,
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
};

/** Warmest-month mean (°C) below which snow lasts all year… */
const ICE_SUMMER_C = 0;
/** …plants barely grow… */
const BARREN_SUMMER_C = 4;
/** …and trees don't grow (the tree line). */
const TREE_LINE_SUMMER_C = 10;
/** Below this warmest-month mean, forest is boreal. */
const BOREAL_SUMMER_C = 14;
/** At and above this warmest-month mean, broadleaf forest takes over on good soil. */
const DECIDUOUS_SUMMER_C = 17;
/** Precipitation / potential evaporation below which there is steppe… */
const STEPPE_MOISTURE = 0.5;
/** …or open grassland instead of forest. */
const GRASSLAND_MOISTURE = 0.8;
/** Coastal heath: within this distance of the sea where summers are cool. */
const HEATH_MAX_SUMMER_C = 15;
const HEATH_MAX_SWING_C = 8;

/** Soils poorer than this in lime and nutrients (soilBase) carry pine forest. */
const POOR_BASE = 0.2;

/** Classifies each land tile into a biome from climate and soil. Run after soil and geology. */
export function applyBiomes(map: HexMap): void {
  for (let i = 0; i < map.count; i++) {
    if (map.waterBody[i] !== DRY) {
      map.biome[i] = Biome.NONE;
      continue;
    }
    map.biome[i] = classify(map, i);
  }
}

function classify(map: HexMap, i: number): BiomeClass {
  const t = map.temperature[i]!;
  // Sunny slopes are warmer for plants, shady ones cooler: the treeline climbs higher facing the sun.
  const summer = t + map.seasonality[i]! + SUN_WARMING_C * (map.insolation[i]! - 1);
  const soil = map.soil[i]!;
  const moisture = map.precipitation[i]! / potentialEvaporation(t);

  if (summer < ICE_SUMMER_C) return Biome.ICE;
  if (summer < BARREN_SUMMER_C) return Biome.BARREN;
  if (summer < TREE_LINE_SUMMER_C) return Biome.TUNDRA;
  if (soil === Soil.PEAT) return Biome.BOG;
  if (moisture < STEPPE_MOISTURE) return Biome.STEPPE;
  if (moisture < GRASSLAND_MOISTURE) return Biome.GRASSLAND;
  if (soil === Soil.ROCK && summer < HEATH_MAX_SUMMER_C && map.seasonality[i]! < HEATH_MAX_SWING_C) return Biome.HEATH;
  if (summer < BOREAL_SUMMER_C) return Biome.BOREAL;
  if (soil === Soil.ROCK || soil === Soil.OUTWASH || soil === Soil.MORAINE || soil === Soil.BEACH) return Biome.PINE;
  // Pine also takes the sandy, acid soils of granite and sandstone.
  if (map.soilBase[i]! < POOR_BASE && soil !== Soil.ALLUVIUM && soil !== Soil.LAKE_CLAY && soil !== Soil.MARINE_CLAY) return Biome.PINE;
  if (summer >= DECIDUOUS_SUMMER_C) return Biome.DECIDUOUS;
  return Biome.MIXED;
}
