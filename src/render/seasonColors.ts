import { Biome } from '../core/gen/biome';
import type { HexMap } from '../core/map';
import type { SeasonSim } from '../core/season';
import { lerpColor, shade } from './palette';

/** Fresh snow on open ground. */
const SNOW = 0xf2f5f8;
/** Snow seen over forest: trees stand out of it. */
const FOREST_SNOW = 0xb9c2c6;
const LAKE_ICE = 0xb4c3cf;
/** Bare broadleaf forest in winter. */
const BARE_TREES = 0x6f6553;
/** Autumn colours of broadleaf forest. */
const AUTUMN_LEAVES = 0xb27a2c;
/** Dormant grass and steppe. */
const DORMANT_GRASS = 0xa99c6c;
const DORMANT_STEPPE = 0xbeae7c;
/** Tundra, heath and bog outside the growing season. */
const DORMANT_LOW = 0x7a6d56;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * A land tile's colour this week: the summer colour `base` of its biome,
 * changed by the growing season (leaf-out, autumn colours, dormancy, drought)
 * and covered by snow.
 */
export function seasonalLand(map: HexMap, sim: SeasonSim, i: number, base: number, vegetation: boolean): number {
  let c = base;
  const growth = sim.growth[i]!;
  const chill = sim.chill[i]!;
  const biome = map.biome[i]!;
  let forest = false;
  if (vegetation) {
    switch (biome) {
      case Biome.DECIDUOUS:
      case Biome.MIXED: {
        forest = true;
        // Leaves out with spring warmth, turning with autumn chill, then falling.
        const leaves = smoothstep(80, 250, growth) * (1 - smoothstep(170, 330, chill));
        const turn = smoothstep(40, 150, chill);
        const broadleaf = biome === Biome.DECIDUOUS ? 1 : 0.5;
        const autumn = lerpColor(base, AUTUMN_LEAVES, turn * broadleaf);
        const bare = lerpColor(base, BARE_TREES, broadleaf);
        c = lerpColor(bare, autumn, leaves);
        break;
      }
      case Biome.BOREAL:
      case Biome.PINE: {
        forest = true;
        // Evergreen, a little duller outside the growing season.
        const active = smoothstep(30, 150, growth) * (1 - smoothstep(150, 350, chill));
        c = lerpColor(shade(base, 0.85), base, active);
        break;
      }
      case Biome.GRASSLAND:
      case Biome.STEPPE: {
        // Green while it is warm enough and the soil holds water; straw-coloured otherwise.
        const growing = smoothstep(40, 150, growth) * (1 - smoothstep(80, 220, chill));
        const watered = smoothstep(20, 90, sim.soilWater[i]!);
        c = lerpColor(biome === Biome.STEPPE ? DORMANT_STEPPE : DORMANT_GRASS, base, growing * watered);
        break;
      }
      case Biome.TUNDRA:
      case Biome.HEATH:
      case Biome.BOG: {
        const growing = smoothstep(20, 100, growth) * (1 - smoothstep(40, 140, chill));
        c = lerpColor(DORMANT_LOW, base, growing);
        break;
      }
    }
  } else {
    forest = biome === Biome.BOREAL || biome === Biome.PINE || biome === Biome.MIXED || biome === Biome.DECIDUOUS;
  }
  const cover = sim.snowCover[i]!;
  if (cover > 0.01) c = lerpColor(c, forest ? FOREST_SNOW : SNOW, cover * (forest ? 0.8 : 1));
  return c;
}

/** Sea ice: lighter and greyer than lake ice, snow-covered and broken. */
const SEA_ICE = 0xd9e1e7;

/** A sea tile's colour this week: open water or sea ice. */
export function seasonalSea(sim: SeasonSim, i: number, water: number): number {
  const ice = sim.seaIce[i]!;
  return ice <= 0.01 ? water : lerpColor(water, SEA_ICE, ice);
}

/** A lake's colour this week: open water, or ice (with snow on it). */
export function seasonalLake(sim: SeasonSim, i: number, water: number): number {
  const ice = sim.lakeIce[i]!;
  if (ice <= 0.01) return water;
  return lerpColor(water, lerpColor(LAKE_ICE, SNOW, sim.snowCover[i]!), ice);
}
