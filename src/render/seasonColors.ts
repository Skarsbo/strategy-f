import { Biome } from '../core/gen/biome';
import type { HexMap } from '../core/map';
import type { SeasonSim } from '../core/season';
import { BIOME_COLORS, lerpColor, shade } from './palette';

/** Fresh snow on open ground. */
const SNOW = 0xf2f5f8;
/** Snow seen over forest: trees stand out of it. */
const FOREST_SNOW = 0xb9c2c6;
const LAKE_ICE = 0xb4c3cf;
/** Summer canopy colours of the three tree groups. */
const BROADLEAF = 0x5d8343;
const CONIFER = 0x3f5b3d;
const BIRCH = 0x6f9150;
/** Bare broadleaf forest in winter. */
const BARE_TREES = 0x6f6553;
/** Bare birch: pale bark and purple-brown twigs. */
const BARE_BIRCH = 0x7f7468;
/** Autumn colours of broadleaf forest and of birch. */
const AUTUMN_LEAVES = 0xb27a2c;
const AUTUMN_BIRCH = 0xc4a23c;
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
 * The vegetation's colour from the air: the open ground (grass, tundra, heath,
 * bog) under the tile's tree cover, the trees a mix of broadleaf, conifer and
 * birch by their shares. With a season, in that week's state (leaf-out,
 * autumn colours, dormancy, drought); without one, in summer. Snow is added
 * separately (`snowOn`).
 */
export function vegetationColor(map: HexMap, sim: SeasonSim | null, i: number): number {
  const biome = map.biome[i]!;
  const growth = sim ? sim.growth[i]! : 1000;
  const chill = sim ? sim.chill[i]! : 0;

  let open: number;
  switch (biome) {
    case Biome.ICE:
    case Biome.BARREN:
      return BIOME_COLORS[biome]!;
    case Biome.TUNDRA:
    case Biome.HEATH:
    case Biome.BOG: {
      const growing = sim ? smoothstep(20, 100, growth) * (1 - smoothstep(40, 140, chill)) : 1;
      open = lerpColor(DORMANT_LOW, BIOME_COLORS[biome]!, growing);
      break;
    }
    default: {
      // Grass under and between the trees: green while warm and watered, straw-coloured otherwise.
      const steppe = biome === Biome.STEPPE;
      const growing = sim ? smoothstep(40, 150, growth) * (1 - smoothstep(80, 220, chill)) : 1;
      const watered = sim ? smoothstep(20, 90, sim.soilWater[i]!) : 1;
      const green = BIOME_COLORS[steppe ? Biome.STEPPE : Biome.GRASSLAND]!;
      open = lerpColor(steppe ? DORMANT_STEPPE : DORMANT_GRASS, green, growing * watered);
    }
  }
  const cover = map.treeCover[i]!;
  if (cover < 0.01) return open;

  // Broadleaf leaves out with spring warmth and turns with autumn chill; birch a
  // little earlier on both; conifers are evergreen, duller outside the growing season.
  const leaves = sim ? smoothstep(80, 250, growth) * (1 - smoothstep(170, 330, chill)) : 1;
  const broad = lerpColor(BARE_TREES, lerpColor(BROADLEAF, AUTUMN_LEAVES, smoothstep(40, 150, chill)), leaves);
  const birchLeaves = sim ? smoothstep(60, 200, growth) * (1 - smoothstep(140, 300, chill)) : 1;
  const birch = lerpColor(BARE_BIRCH, lerpColor(BIRCH, AUTUMN_BIRCH, smoothstep(30, 120, chill)), birchLeaves);
  const active = sim ? smoothstep(30, 150, growth) * (1 - smoothstep(150, 350, chill)) : 1;
  const conifer = lerpColor(shade(CONIFER, 0.85), CONIFER, active);

  const b = map.broadleaf[i]!;
  const c = map.conifer[i]!;
  const trees = lerpColor(lerpColor(conifer, broad, b + c > 0 ? b / (b + c) : 0), birch, map.birch[i]!);
  return lerpColor(open, trees, cover);
}

/** Snow on a land tile this week: white on open ground, grey-white where trees stand out of it. */
export function snowOn(map: HexMap, sim: SeasonSim, i: number, c: number): number {
  const cover = sim.snowCover[i]!;
  if (cover <= 0.01) return c;
  const trees = map.treeCover[i]!;
  return lerpColor(c, lerpColor(SNOW, FOREST_SNOW, trees), cover * (1 - 0.2 * trees));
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
