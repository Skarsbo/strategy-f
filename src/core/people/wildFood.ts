import { Biome } from '../gen/biome';
import { DRY, type HexMap, OCEAN } from '../map';
import { smoothstep } from '../math';
import type { SeasonSim } from '../season';
import { SPECIES_BY_ID, type SpeciesId, type Wildlife } from '../wildlife';
import { FOOD_MCAL } from './land';
import type { Reach, Travel } from './travel';

/**
 * Living off the wild: what people can bring home this week from the land and
 * water around their camp, and from which tile.
 *
 * The rates are kcal per hour out there for a skilled adult where the animals
 * are as dense as they get, cleaning and carrying home included; they fall in
 * proportion to the density. Sources and guesses are in PLAN.md (step C).
 */

export type FoodSource = 'sea' | 'lake' | 'salmon' | 'shellfish' | 'seal' | 'game' | 'eggs' | 'plants';

export const FOOD_SOURCE_NAMES: Record<FoodSource, string> = {
  sea: 'sea fish',
  lake: 'lake fish',
  salmon: 'salmon',
  shellfish: 'shellfish',
  seal: 'seals',
  game: 'game and birds',
  eggs: 'eggs',
  plants: 'berries and nuts',
};

/** One way to get food this week. */
export interface FoodOption {
  source: FoodSource;
  /** Where; for shore food, the water tile next to the shore. */
  tile: number;
  /** Hours there from the camp. */
  hoursAway: number;
  /** Needs a seat in a rowing boat. */
  boat: boolean;
  /** kcal per hour at the place, and over a working day with the way there and back. */
  kcalHour: number;
  net: number;
  /** What it is taken from: species, and how much of the kcal from each. */
  prey: { id: SpeciesId; kcalHour: number }[];
}

/** Sea fish with hand lines: 3 kg an hour at best, 27 kg in a long day. */
const SEA_FISH = 2100;
/** From the shore or the ice instead of a boat. */
const FROM_SHORE = 0.3;
const THROUGH_ICE = 0.4;
/** Cod come to the coast to spawn from February to April: this many times the catch. */
const SPAWNING = 1.8;
/** Nets and traps in lakes; spears and weirs while salmon run. */
const LAKE_FISH = 1100;
const SALMON = 3500;
const SHELLFISH = 900;
const SEAL = 1600;

/** Hunting with bow, spear and snares (kcal an hour at the species' highest density). */
const HUNT: Partial<Record<SpeciesId, number>> = {
  deer: 650,
  moose: 650,
  boar: 500,
  reindeer: 650,
  hare: 250,
  beaver: 200,
  grouse: 150,
  ptarmigan: 200,
  duck: 200,
  goose: 300,
};
/** Eggs and nestlings (kcal an hour at the highest density), from late April to June. */
const EGGS: Partial<Record<SpeciesId, number>> = { seabird: 2500, eider: 900, duck: 400 };
const EGG_WEEKS: [number, number, number, number] = [16, 19, 24, 27];
/** Berries (bilberry, lingonberry, cloudberry) and hazelnuts, by ground (kcal an hour in a good spot). */
const BERRIES: Partial<Record<number, number>> = { [Biome.HEATH]: 450, [Biome.BOG]: 350, [Biome.TUNDRA]: 300 };
const BERRIES_CONIFER = 450;
const BERRIES_BIRCH = 350;
const NUTS_BROADLEAF = 900;
const BERRY_WEEKS: [number, number, number, number] = [29, 32, 38, 41];
const NUT_WEEKS: [number, number, number, number] = [35, 37, 40, 43];

/** Nobody walks or rows further than this for a day's work (h). */
const FURTHEST_H = 3;

function during(week: number, w: readonly [number, number, number, number]): number {
  return smoothstep(w[0], w[1], week + 0.5) - smoothstep(w[2], w[3], week + 0.5);
}

export interface FoodSearch {
  map: HexMap;
  wildlife: Wildlife;
  travel: Travel;
  season: SeasonSim;
  known: Uint8Array;
  /** How far one gets from the camp in a day, on foot and by rowing boat. */
  onFoot: Reach;
  byBoat: Reach | null;
  /** Hours of work in a day. */
  hours: number;
  /** Share of the days a small boat can go out. */
  seaDays: number;
  /** Share of the days good for hunting. */
  huntDays: number;
  /** How well they know the fishing grounds and the game here (0–1). */
  skill: number;
}

/** The best place for each kind of food within a day's work of the camp, the best kind first. */
export function foodOptions(s: FoodSearch): FoodOption[] {
  const { map, wildlife, season } = s;
  const week = season.shownWeek;
  const best = new Map<string, FoodOption>();
  const offer = (source: FoodSource, tile: number, hoursAway: number, boat: boolean, prey: FoodOption['prey'], kcalHour: number) => {
    if (kcalHour <= 0) return;
    const net = (kcalHour * Math.max(0, s.hours - 2 * hoursAway)) / s.hours;
    const key = boat ? `${source}-boat` : source;
    const b = best.get(key);
    if (net > 20 && (!b || net > b.net)) best.set(key, { source, tile, hoursAway, boat, kcalHour, net, prey });
  };
  const single = (id: SpeciesId, kcalHour: number) => [{ id, kcalHour }];
  const rel = (id: SpeciesId, i: number) => Math.min(1.5, wildlife.densityOf(id, i, week) / SPECIES_BY_ID[id].maxDensity);

  const spawning = 1 + (SPAWNING - 1) * during(week, [3, 6, 14, 18]);
  const eggs = during(week, EGG_WEEKS);
  const berries = during(week, BERRY_WEEKS);
  const nuts = during(week, NUT_WEEKS);

  const hunting = s.skill * s.huntDays;

  /** Shore food is reached from the land next to it. */
  const shore = new Map<number, number>();
  const footHours = s.travel.hoursPerDay('foot');
  for (let i = 0; i < map.count; i++) {
    const h = s.onFoot.days[i]! * footHours;
    if (h > FURTHEST_H || !s.known[i] || map.waterBody[i] !== DRY) continue;
    for (let d = 0; d < 6; d++) {
      const j = map.neighbors[i * 6 + d]!;
      if (j >= 0 && map.isWater(j) && h < (shore.get(j) ?? Infinity)) shore.set(j, h);
    }

    const prey: FoodOption['prey'] = [];
    let sum = 0;
    for (const id in HUNT) {
      const k = HUNT[id as SpeciesId]! * rel(id as SpeciesId, i) * hunting;
      if (k < 1) continue;
      prey.push({ id: id as SpeciesId, kcalHour: k });
      sum += k;
    }
    offer('game', i, h, false, prey, sum);
    const run = SALMON * rel('salmon', i) * s.skill;
    if (run > 0) offer('salmon', i, h, false, single('salmon', run), run);
    if (berries > 0 || nuts > 0) {
      const trees = map.treeCover[i]!;
      const snowFree = 1 - season.snowCover[i]!;
      const k =
        berries * ((1 - trees) * (BERRIES[map.biome[i]!] ?? 100) + trees * (map.conifer[i]! * BERRIES_CONIFER + map.birch[i]! * BERRIES_BIRCH)) +
        nuts * trees * map.broadleaf[i]! * NUTS_BROADLEAF;
      offer('plants', i, h, false, [], k * snowFree);
    }
  }

  for (const [j, h] of shore) {
    const ice = s.travel.iceShare(j);
    const open = 1 - ice;
    if (map.waterBody[j] === OCEAN) {
      const fish = SEA_FISH * rel('seaFish', j) * spawning * s.skill * FROM_SHORE * open;
      offer('sea', j, h, false, single('seaFish', fish), fish);
      const shells = SHELLFISH * rel('shellfish', j) * open;
      offer('shellfish', j, h, false, single('shellfish', shells), shells);
      const seals = SEAL * rel('seal', j) * hunting;
      offer('seal', j, h, false, single('seal', seals), seals);
      if (eggs > 0) {
        const prey: FoodOption['prey'] = [];
        let sum = 0;
        for (const id in EGGS) {
          const k = eggs * EGGS[id as SpeciesId]! * rel(id as SpeciesId, j);
          if (k < 1) continue;
          prey.push({ id: id as SpeciesId, kcalHour: k });
          sum += k;
        }
        offer('eggs', j, h, false, prey, sum);
      }
    } else {
      const fish = LAKE_FISH * rel('lakeFish', j) * s.skill * (s.travel.iceBears(j) ? THROUGH_ICE : 0.7);
      offer('lake', j, h, false, single('lakeFish', fish), fish);
    }
  }

  if (s.byBoat && s.seaDays > 0) {
    const boatHours = s.travel.hoursPerDay('boat');
    for (let i = 0; i < map.count; i++) {
      const h = s.byBoat.days[i]! * boatHours;
      if (h > FURTHEST_H || !s.known[i] || !map.isWater(i) || s.travel.iceShare(i) > 0.3) continue;
      if (map.waterBody[i] === OCEAN) {
        const fish = SEA_FISH * rel('seaFish', i) * spawning * s.skill * s.seaDays;
        offer('sea', i, h, true, single('seaFish', fish), fish);
      } else {
        const fish = LAKE_FISH * rel('lakeFish', i) * s.skill;
        offer('lake', i, h, true, single('lakeFish', fish), fish);
      }
    }
  }
  return [...best.values()].sort((a, b) => b.net - a.net);
}

/** Animals this big come one at a time, or not at all (Mcal). */
const BIG_GAME_MCAL = 50;

export interface Catch {
  mcal: number;
  /** Big animals brought down. */
  kills: { id: SpeciesId; count: number }[];
}

/**
 * Bring home what `hours` of work at an option give (already worked out for the
 * skill of the person), with luck, taking it from the wildlife there.
 */
export function takeFood(o: FoodOption, hours: number, wildlife: Wildlife, week: number, random: () => number): Catch {
  const out: Catch = { mcal: 0, kills: [] };
  const luck = 0.5 + random();
  if (!o.prey.length) return { mcal: (o.kcalHour * hours * luck) / 1000, kills: [] };
  for (const { id, kcalHour } of o.prey) {
    const each = FOOD_MCAL[id]!;
    const expected = (kcalHour * hours) / 1000 / each;
    // Eggs and nestlings are the year's young, not the birds that breed.
    if (o.source === 'eggs') {
      out.mcal += expected * each * luck;
      continue;
    }
    const big = each >= BIG_GAME_MCAL && SPECIES_BY_ID[id].unit === 'animals';
    const wanted = big ? poisson(expected, random) : expected * luck;
    if (wanted <= 0) continue;
    const taken = wildlife.take(id, o.tile, wanted, week);
    out.mcal += taken * each;
    if (big && taken > 0.5) out.kills.push({ id, count: Math.round(taken) });
  }
  return out;
}

function poisson(mean: number, random: () => number): number {
  const limit = Math.exp(-mean);
  let k = 0;
  let p = random();
  while (p > limit && k < 50) {
    k++;
    p *= random();
  }
  return k;
}
