import { DRY, type HexMap, OCEAN } from '../map';
import { clamp, clamp01, smoothstep } from '../math';
import { forEachWithin } from '../neighbourhood';
import type { Resources } from '../resources';
import type { Rng } from '../rng';
import type { SeasonSim } from '../season';
import { SquareGrid, type TileCentres, tileCentres } from '../squareGrid';
import { HAY_PER_COW_T, PERSON_MCAL, type LandValues } from './land';
import { ADULT_AGE, ageOf, CHILDBIRTH_DEATH, describe, needKcal, newborn, type Person, shipload, SMALL_CHILD_AGE, workShare, yearlyBirths, yearlyDeathRisk } from './person';
import type { GroundParams } from './ground';
import { CRAFTS, DAYS_A_HOUSEHOLD } from './crafts';
import { FISHING, type Outpost, SUMMER } from './outposts';
import { FOOD_A_DAY, type Harvest, type Place, RANKS, rankOf, Trade, type TradeState, UPKEEP_ALONE } from './trade';
import type { Travel } from './travel';

/**
 * Farms: where they are founded, what they grow, and how the people on them
 * live, marry, have children and die.
 *
 * Everybody is still a person of their own, but the farms go through a year in
 * four steps, not week by week, so that centuries take seconds:
 * spring (ships come, couples marry and found farms), summer, autumn (hay,
 * harvest, slaughter, clearing for next year) and midwinter.
 *
 * Land is counted in hectares and tonnes of hay per tile, and each farm holds
 * its share, so good tiles carry several farms. Livestock is counted as cows:
 * one stands for a cow, or about six sheep or goats. Food is in Mcal. Figures
 * and sources are in PLAN.md (step D).
 */

/** Land a farm holds in a tile. */
export interface Plot {
  tile: number;
  /** Natural grass it mows (t of hay a year). */
  hay: number;
  /** Cleared land: ploughed, and mown (ha). */
  field: number;
  meadow: number;
}

/** A household and what it lives by: a farm, or a craft in a village or town. */
export interface Farm {
  id: number;
  tile: number;
  /** The craft they live by (place in CRAFTS); -1: farming. */
  craft: number;
  /** The place a craftsman works for (id); -1 for farms. */
  place: number;
  /** The farmhouse: place on the ground's grid (Ground; -1: unknown). */
  at: number;
  founded: number;
  /** The person who runs it. */
  head: number;
  plots: Plot[];
  /** Livestock over the winter (cows). */
  herd: number;
  /** Food in store (Mcal). */
  stores: number;
  /** Food made last year (Mcal): barley; butter, cheese, meat and game; fish. */
  grain: number;
  meat: number;
  fish: number;
  /** What the last year gave, against what they needed. */
  plenty: number;
  /** Share of their needs they went short of since the harvest. */
  hunger: number;
  /** Whether the fishing and hunting near home gives too little. */
  wantsFish: boolean;
  /** Lean years in a row. */
  lean: number;
  /** Paid work last year (days), for craftsmen. */
  paid: number;
  /** Work left on the house and the barn (days). */
  building: number;
  /** The summer farm and the fishing station they use (outpost ids; -1: none), and the hours there. */
  out: [number, number];
  outH: [number, number];
}

/** A farm nobody lives on any more. Whoever settles in the tile moves into the house, until it has fallen down. */
export interface EmptyFarm {
  /** The id it had as a farm. */
  id: number;
  tile: number;
  at: number;
  founded: number;
  /** The year it was left, and the land that belonged to it then. */
  left: number;
  plots: Plot[];
}

/** The island at the end of a year. */
export interface YearRecord {
  year: number;
  people: number;
  farms: number;
  /** People living by crafts and trade. */
  town: number;
  born: number;
  died: number;
  came: number;
}

export interface FarmingState {
  farms: Farm[];
  nextFarm: number;
  /** Farms that have been left, the last one last; replaced, never edited in place. */
  empty: readonly EmptyFarm[];
  /** Per tile: hay on open ground nobody mows yet (t), cleared land nobody uses (ha), cleared land in all (ha), ploughed land in use (ha). */
  hayFree: Float32Array;
  idle: Float32Array;
  cleared: Float32Array;
  ploughed: Float32Array;
  /** Farmhouses per tile. */
  homes: Uint8Array;
  /** Meeting places, goods and roads. */
  trade: TradeState;
  /** Livestock for sale. */
  market: number;
  /** Wild food taken in the last years, on the grid of fishing and hunting grounds (Mcal). */
  taken: Float64Array;
  /** Share of the food people usually go short of after the harvest. */
  usualShort: number;
  ships: number;
  years: YearRecord[];
  /** This year so far. */
  born: number;
  died: number;
  came: number;
}

/** Weeks of the year of the four steps: spring, summer, autumn, midwinter. */
export const STEP_WEEKS = [17, 28, 39, 51] as const;

/** What the farms need from the simulation they are part of. */
export interface Community {
  people: Person[];
  byId: Map<number, Person>;
  known: Uint8Array;
  farming: FarmingState;
  now: number;
  tell(kind: 'news' | 'good' | 'bad' | 'death', text: string, tile: number): void;
}

// ---- Work and food --------------------------------------------------------------

/** Days of work a grown person does in a year. */
const WORK_DAYS = 270;
/** Of which cooking and repairs, for each farm; clothes, tools, fuel and so on are counted for each person (Trade). */
const HOUSE_DAYS = 50;
/** Mowing, drying and bringing in a tonne of hay; keeping a cow for a year; a hectare of barley from plough to flour (days). */
export const HAY_DAYS = 4.5;
const COW_DAYS = 11;
const FIELD_DAYS = 35;
/** Clearing a hectare: open ground, dense forest, and land that has been cleared before (days). */
const CLEAR_OPEN_DAYS = 12;
const CLEAR_FOREST_DAYS = 55;
const CLEAR_IDLE_DAYS = 6;
/** Milk, butter and the meat of the young from a cow in a year (Mcal); a slaughtered one. */
export const COW_MCAL = 400;
export const SLAUGHTER_MCAL = 130;
/** Barley: seed (kg/ha), what's left after threshing and mice, and its food value (Mcal/kg). */
const SEED_KG = 180;
const GRAIN_KEPT = 0.85;
const GRAIN_MCAL = 3.3;
/** Fields one cow manures (ha); without manure the soil is soon worn out. */
const MANURE_HA = 0.6;
/** Fishing and hunting for a farm (Mcal a day), where the grounds are good. */
const FISH_MCAL_DAY = 11;
const HUNT_MCAL_DAY = 5;
/** People the fish and game within reach must be able to feed for grounds to count as good. */
const GOOD_FISHING = 40;
const GOOD_HUNTING = 8;
/** They fish and hunt over an area some twice this across (km). */
const WILD_CELL_KM = 8;
/** How far people and animals from one square of that grid use the next. */
const NEARBY = [0.25, 0.5, 0.25];
/** Weight of the last year's catch in how thinned out the grounds are; with much more, good and bad years would take turns. */
const FRESH_CATCH = 0.2;
/** Share of the summer grazing in the woods and on open ground that the animals get at (the rest is too far off, or for deer and moose). */
const PASTURE_USED = 0.6;
/** A herd grows by at most this share in a year, slaughter aside. */
const HERD_GROWTH = 0.22;
/** A cow sold is paid with this much food (Mcal). */
const COW_PRICE = 200;

/** Farms with more than this in store (years) give this share of it to hungry neighbours. */
const KEEP_STORES = 0.25;
const HELPFUL = 0.5;
/** It is a bad year when people go short of this much more of their food than usual. */
const BAD_YEAR = 0.05;

/** Farms want land enough for this many times their needs in an average year, to come through the bad ones. */
const SAFETY = 1.3;
/** Fields for each person (ha), if the ground is good for grain. */
const FIELD_EACH = 0.35;
/** Clearing in a year (ha), at most. */
const CLEAR_MOST = 2;

// ---- Summer farms and fishing stations -----------------------------------------------

/** Farms with so many animals want a summer farm (cows). It saves grass for more hay at home and gives more milk (shares), and takes days of work and going to and fro. */
const SUMMER_HERD = 4;
const SUMMER_HAY = 0.12;
const SUMMER_MILK = 0.08;
const SUMMER_DAYS = 6;
const OUTPOST_TRIPS_H = 12;
/** Grazing on open ground that counts as good (cattle a km²). */
const SUMMER_GRASS = 6;
/** The hills begin at about this height (m). */
const SUMMER_HEIGHT_M = [100, 450] as const;
/** People want to go to a fishing station when a day near home gives less than this (Mcal), and one is worth having where it gives as much as the second. */
const WANTS_STATION = 5;
const STATION_DAY = 7;
/** They fish there for this share of their days, go there so many times, and lose some of the catch and the time. */
const STATION_SEASON = 0.4;
const STATION_TRIPS = 2;
const STATION_KEPT = 0.85;

// ---- Craftsmen ------------------------------------------------------------------------

/** Somebody takes up a craft where there is paid work for so much of another household. */
const OPENING = 0.8;
/** At most so many new households for a craft and place in a year. */
const OPENINGS_A_YEAR = 4;
/** People move so far for work in a town (km); from a hungry home as if it were half as far. */
const TO_TOWN_KM = 60;
/** Craftsmen can work for others in at most this share of their days. */
const PAID_MOST = 0.9;
/** They want food for so much of the year in store. */
const TOWN_STORE = 0.2;
/** Craftsmen's children stay at home up to this many in the house. */
const CROWDED_HOUSE = 8;
/** Craftsmen with less paid work than this share of a full year's look for another craft. */
const IDLE_CRAFT = 0.5;
/** Towns and villages told of in the log, at most. */
const RANKS_TOLD = 8;

/** A place where another craftsman could live. */
interface Opening {
  place: Place;
  craft: number;
  left: number;
}

// ---- Sites and settlers -----------------------------------------------------------

/** How far a farm's land reaches (km), and its fishing and hunting. */
const LAND_KM = 2;
/** Farmhouses in one tile, at most. */
const HOMES_PER_TILE = 3;
/** The farms this near (km) share the woods and rough pasture; ha for each: with less, a site is worth less. */
const OUTFIELD_KM = 1.1;
const OUTFIELD_HA = 80;
/** Neighbours in the same tile count as this many. */
const CLOSE_NEIGHBOUR = 3;
/** Nobody founds a farm on a worse site than this; people coming by ship are choosier. */
const POOREST_SITE = 0.36;
const NEWCOMERS_SITE = 0.42;
/** Sites this far away (km) count half: for the children of a farm, and for people off a ship from the landing place. */
const NEAR_HOME_KM = 30;
const NEAR_LANDING_KM = 12;
/** Land is looked through in squares this wide (km). */
const BLOCK_KM = 10;
/** Judging a site: right to within this share. */
const SITE_ERROR = 0.1;
/** They like a site by a trail better, by up to this share. */
const ROADSIDE = 0.15;
/** Farmhouses in the tiles this near (km) are kept away from. */
const NEXT_DOOR_KM = 1.1;
/** They look for a new place after so many lean years, and move if it is this much better than what they have. */
const LEAN_YEARS = 3;
const WORTH_MOVING = 1.15;

/** Building a house and a barn (days), and the most of a year's work that goes to it. */
const BUILD_DAYS = 150;
const BUILD_SHARE = 0.4;
/** An empty house stands this long (years); it takes the more work to mend the longer it has been empty. */
export const RUIN_YEARS = 25;
/** People like a site with a house on it better, by up to this share. */
const HOUSE_THERE = 0.2;
/** Fields and meadows of an empty farm can be used as they are for some years, less and less; after that they must be cleared again. */
const FIELDS_LAST = 10;
/** Share of the cleared land nobody uses that goes back to forest or heath in a year. */
const REGROWTH = 0.04;

/** Ships: at most this many a year, once word has spread (it takes about WORD_YEARS). */
const SHIPS_A_YEAR = 2.2;
const WORD_YEARS = 10;
const FIRST_YEARS_ALONE = 2;
/** Free land on which ships come at full strength (good sites, as a share of what there was). */
const LAND_HO = 0.8;
/** Livestock on a later ship (cows). */
export const SHIP_HERD = 7;

/** Couples marry within this distance (km). */
const COURTING_KM = 30;
/** Chance that a single person of the right age marries in a year, if there is somebody and somewhere to live. */
const MARRY = 0.45;
/** A married couple can live with parents if the farm gives this much more than it needs. */
const ROOM_FOR_ANOTHER = 1.15;
const CROWDED = 14;
/** From this age on the head of a farm wants a married child to stay and take over. */
const HEIR_AGE = 45;

/** Drowning, falling, sleighs, fights: a year, for grown people, on top of illness and age. */
const ACCIDENTS = 0.003;
/** Hungry women have fewer children: none to speak of when they go without a fifth of their food. */
const HUNGER_BARREN = 4.5;
/** How much hunger adds to the risk of dying: this many times for people without any food. */
const HUNGER_KILLS = 25;

/** Illness spreads where people live close: this much more dying from the first to the second number of people per km² around. */
const CROWD_ILLNESS = 0.6;
const CROWDED_KM2: [number, number] = [3, 15];

/** New land seen in a year (km): on foot, and along the coast. */
const SEE_INLAND_KM = 3;
const SEE_COAST_KM = 10;

const MILESTONES = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];

export class Farms {
  private readonly pos: TileCentres;
  private readonly dry: number[] = [];
  private readonly tileHa: number;
  private readonly rings: number;
  /** Tiles a farm's land may lie in, for each tile: itself first, then ring by ring (-1: off the map), and how far they are (tiles). */
  private readonly near: Int32Array;
  private readonly nearDist: number[] = [];
  /** Land tiles by squares of BLOCK_KM, to look for sites outwards from a place. */
  private readonly blocks: number[][];
  private readonly blockCols: number;
  private readonly blockRows: number;
  private readonly blockOf: Int32Array;
  /** The best site in each square; NaN: to be worked out again. */
  private readonly blockBest: Float32Array;
  /** Food the wild gives in reach of each tile, for a day's work (Mcal), and in a year on the grid (Mcal). */
  private readonly wildDay: Float32Array;
  private readonly wildGrid: SquareGrid;
  private readonly wildYear: Float64Array;
  /** On the same grid: cattle that find summer grazing, and land (km²). */
  private readonly pasture: Float64Array;
  private readonly landKm2: Float64Array;
  /** What a site is worth now (0–1); NaN: to be worked out again. */
  private readonly score: Float32Array;
  private readonly judgement: Float32Array;
  /** Good sites there were in the beginning. */
  private readonly goodSites: number;
  private scoredFor: FarmingState | null = null;
  /** Tiles with an empty house, and the list they were taken from. */
  private houses = new Set<number>();
  private housesFor: readonly EmptyFarm[] | null = null;
  /** Whether fish rather than game is what the wild gives here. */
  private readonly fishing: Uint8Array;
  readonly trade: Trade;
  /** Summer farms and fishing stations by id, for the harvest at hand. */
  private outposts = new Map<number, Outpost>();
  /** Everybody by farm, for the step at hand. */
  private households = new Map<number, Person[]>();

  constructor(
    private readonly map: HexMap,
    private readonly tileKm: number,
    private readonly land: LandValues,
    private readonly season: SeasonSim,
    resources: Resources,
    travel: Travel,
    private readonly rng: Rng,
    ground: GroundParams,
    squareKm?: number,
  ) {
    const n = map.count;
    this.pos = tileCentres(map, tileKm);
    this.trade = new Trade(map, land, resources, travel, this.pos, rng.fork('trade'), ground, squareKm);
    this.fishing = new Uint8Array(n);
    this.tileHa = 100 * land.tileKm2;
    this.rings = Math.max(1, Math.round(LAND_KM / tileKm));
    for (let i = 0; i < n; i++) if (map.waterBody[i] === DRY) this.dry.push(i);

    const offsets: { dq: number; dr: number; dist: number }[] = [];
    for (let dq = -this.rings; dq <= this.rings; dq++) {
      for (let dr = Math.max(-this.rings, -dq - this.rings); dr <= Math.min(this.rings, -dq + this.rings); dr++) {
        offsets.push({ dq, dr, dist: Math.sqrt(dq * dq + dr * dr + dq * dr) });
      }
    }
    offsets.sort((a, b) => a.dist - b.dist);
    this.nearDist = offsets.map((o) => o.dist);
    this.near = new Int32Array(n * offsets.length).fill(-1);
    for (const i of this.dry) offsets.forEach(({ dq, dr }, k) => (this.near[i * offsets.length + k] = map.indexOf(map.q[i]! + dq, map.r[i]! + dr)));
    const { xs, ys, minX, minY, maxX, maxY } = this.pos;
    this.blockCols = Math.floor((maxX - minX) / BLOCK_KM) + 1;
    this.blockRows = Math.floor((maxY - minY) / BLOCK_KM) + 1;
    this.blocks = Array.from({ length: this.blockCols * this.blockRows }, () => []);
    this.blockBest = new Float32Array(this.blocks.length).fill(NaN);
    this.blockOf = new Int32Array(n);
    for (const i of this.dry) {
      this.blockOf[i] = Math.floor((ys[i]! - minY) / BLOCK_KM) * this.blockCols + Math.floor((xs[i]! - minX) / BLOCK_KM);
      this.blocks[this.blockOf[i]!]!.push(i);
    }

    this.wildGrid = new SquareGrid(this.pos, Math.max(WILD_CELL_KM, tileKm), 1, 4);
    const fish = new Float64Array(this.wildGrid.nodes);
    const game = new Float64Array(this.wildGrid.nodes);
    for (let i = 0; i < n; i++) {
      const c = this.wildGrid.nearest[i]!;
      fish[c]! += land.value.fishing[i]! * land.tileKm2;
      game[c]! += land.value.hunting[i]! * land.tileKm2;
    }
    this.wildGrid.blur(fish, NEARBY);
    this.wildGrid.blur(game, NEARBY);
    this.pasture = this.aroundTiles(this.dry, (i) => PASTURE_USED * land.value.grazing[i]! * land.tileKm2);
    this.landKm2 = this.aroundTiles(this.dry, () => land.tileKm2);
    this.wildYear = fish.map((f, c) => (f + game[c]!) * PERSON_MCAL);
    this.wildDay = new Float32Array(n);
    this.score = new Float32Array(n).fill(NaN);
    this.judgement = new Float32Array(n);
    const eye = rng.fork('sites');
    for (const i of this.dry) {
      // Four grid cells lie within a day's work.
      const f = 2 * this.wildGrid.at(fish, i);
      const g = 2 * this.wildGrid.at(game, i);
      const fishDay = FISH_MCAL_DAY * (1 - Math.exp(-f / GOOD_FISHING));
      const gameDay = HUNT_MCAL_DAY * (1 - Math.exp(-g / GOOD_HUNTING));
      this.wildDay[i] = Math.max(fishDay, gameDay);
      this.fishing[i] = fishDay >= gameDay ? 1 : 0;
      this.judgement[i] = 1 + SITE_ERROR * (2 * eye.next() - 1);
    }
    const untouched = this.begin();
    this.goodSites = this.freeSites(untouched, null);
    this.scoredFor = null;
  }

  /** Something counted in some tiles, summed up over the country around (on the grid of fishing and hunting grounds). */
  private aroundTiles(tiles: readonly number[], amount: (tile: number, k: number) => number): Float64Array {
    const sum = new Float64Array(this.wildGrid.nodes);
    tiles.forEach((i, k) => (sum[this.wildGrid.nearest[i]!]! += amount(i, k)));
    this.wildGrid.blur(sum, NEARBY);
    return sum;
  }

  /** The untouched land, before the first farm. */
  begin(): FarmingState {
    const { map, land } = this;
    const n = map.count;
    return {
      farms: [],
      nextFarm: 0,
      empty: [],
      hayFree: Float32Array.from(land.value.hay, (t) => t * land.tileKm2),
      idle: new Float32Array(n),
      cleared: new Float32Array(n),
      ploughed: new Float32Array(n),
      homes: new Uint8Array(n),
      trade: this.trade.begin(),
      market: 0,
      taken: new Float64Array(this.wildGrid.nodes),
      usualShort: 0,
      ships: 0,
      years: [],
      born: 0,
      died: 0,
      came: 0,
    };
  }

  /** One of the four steps of the year. */
  step(c: Community, k: number, year: number): void {
    const rng = this.rng.fork(`farms ${year} ${k}`);
    this.gather(c);
    if (k === 0) this.spring(c, year, rng);
    if (k === 2) this.autumn(c, year);
    this.livesAndDeaths(c, year, rng.fork('lives'));
    if (k === 3) this.newYear(c, year);
  }

  // ---- The land ----------------------------------------------------------------------

  /** What a farm founded here now would have to live on (0–1), as LandValues' farm sites, but counting only land that is still free. */
  private siteScore(s: FarmingState, i: number): number {
    if (this.scoredFor !== s) {
      this.forgetSites();
      this.scoredFor = s;
    }
    const known = this.score[i]!;
    if (known === known) return known;
    const { land } = this;
    let hay = 0;
    let wood = 0;
    let field = 0;
    // Woods and pasture around the farm are shared with the neighbours.
    let around = 0;
    let homes = 1;
    const { near, nearDist } = this;
    for (let k = 0; k < nearDist.length; k++) {
      const j = near[i * nearDist.length + k]!;
      if (j < 0) continue;
      const km = nearDist[k]! * this.tileKm;
      const w = 1 - 0.3 * Math.min(1, km / LAND_KM);
      hay += w * (s.hayFree[j]! + (s.idle[j]! + 0.12 * this.roomToClear(s, j)) * land.meadowTHa[j]!);
      wood += w * land.value.wood[j]! * land.tileKm2;
      if (k > 0 && km > OUTFIELD_KM) continue;
      field += (k === 0 ? 1 : 0.4) * Math.max(0, land.ploughable[j]! * this.tileHa - s.ploughed[j]!);
      if (this.map.waterBody[j] !== DRY) continue;
      around += this.tileHa;
      homes += (k === 0 ? CLOSE_NEIGHBOUR : 1) * s.homes[j]!;
    }
    const wild = (this.wildDay[i]! / FISH_MCAL_DAY) * (1 - this.crowding(s, i));
    const enough = (x: number, scale: number) => 0.05 + 0.95 * (1 - Math.exp(-x / scale));
    const fields = clamp01(land.grainKgHa[i]! / 900) * smoothstep(0, 8, field);
    const v =
      s.homes[i]! >= HOMES_PER_TILE
        ? 0
        : (0.05 + 0.95 * fields) ** 0.3 * enough(hay, 14) ** 0.3 * (0.1 + 0.9 * wild) ** 0.3 * enough(wood, 300) ** 0.1 * enough(around / homes, OUTFIELD_HA) ** 0.6 * (0.4 + 0.6 * land.freshWater[i]!);
    this.score[i] = v;
    return v;
  }

  /** Land in a tile that could be cleared of forest and isn't yet (ha). */
  private roomToClear(s: FarmingState, j: number): number {
    return Math.max(0, this.land.clearable[j]! * this.tileHa - s.cleared[j]!);
  }

  /** Share of the fish and game around a tile that is taken already. */
  private crowding(s: FarmingState, i: number): number {
    const there = this.wildGrid.at(this.wildYear, i);
    return there > 0 ? clamp01(this.wildGrid.at(s.taken, i) / there) : 1;
  }

  /** Every tile a farm here may have land in, the nearest first. */
  private forEachNear(i: number, fn: (j: number, dist: number) => void): void {
    const k0 = i * this.nearDist.length;
    for (let k = 0; k < this.nearDist.length; k++) {
      const j = this.near[k0 + k]!;
      if (j >= 0) fn(j, this.nearDist[k]!);
    }
  }

  private forgetSites(): void {
    this.score.fill(NaN);
    this.blockBest.fill(NaN);
  }

  /** The best site in a square. */
  private bestIn(s: FarmingState, block: number): number {
    if (this.scoredFor !== s) this.siteScore(s, this.dry[0]!);
    let best = this.blockBest[block]!;
    if (best === best) return best;
    best = 0;
    for (const i of this.blocks[block]!) best = Math.max(best, this.siteScore(s, i));
    return (this.blockBest[block] = best);
  }

  private landChanged(j: number): void {
    this.forEachNear(j, (i) => {
      this.score[i] = NaN;
      this.blockBest[this.blockOf[i]!] = NaN;
    });
  }

  private freeSites(s: FarmingState, known: Uint8Array | null): number {
    let n = 0;
    for (const i of this.dry) if ((!known || known[i]) && this.siteScore(s, i) >= NEWCOMERS_SITE) n++;
    return n;
  }

  /** The best known site for people starting from a tile, the nearer the better; -1 if there is none good enough. */
  private chooseSite(c: Community, from: number, nearKm: number, poorest: number): number {
    const { xs, ys, minX, minY } = this.pos;
    const x = xs[from]!;
    const y = ys[from]!;
    const { blockCols: cols, blockRows: rows } = this;
    const c0 = Math.floor((x - minX) / BLOCK_KM);
    const r0 = Math.floor((y - minY) / BLOCK_KM);
    const { busy } = c.farming.trade;
    const liked = (1 + SITE_ERROR) * (1 + ROADSIDE) * (1 + HOUSE_THERE);
    const { empty } = c.farming;
    if (this.housesFor !== empty) {
      this.housesFor = empty;
      this.houses = new Set(empty.map((e) => e.tile));
    }
    let best = -1;
    let most = 0;
    // Outwards, until even a perfect site would be too far away.
    for (let ring = 0; ring < Math.max(cols, rows); ring++) {
      if (liked / (1 + ((ring - 1) * BLOCK_KM) / nearKm) <= most && ring > 0) break;
      for (let r = Math.max(0, r0 - ring); r <= Math.min(rows - 1, r0 + ring); r++) {
        const edge = Math.abs(r - r0) === ring;
        for (let col = c0 - ring; col <= c0 + ring; col += edge || ring === 0 ? 1 : 2 * ring) {
          if (col < 0 || col >= cols) continue;
          const best0 = this.bestIn(c.farming, r * cols + col);
          if (best0 < poorest || best0 * liked <= most) continue;
          for (const i of this.blocks[r * cols + col]!) {
            if (!c.known[i]) continue;
            const v = this.siteScore(c.farming, i);
            if (v < poorest) continue;
            const worth = (v * this.judgement[i]! * (1 + (ROADSIDE * busy[i]!) / (busy[i]! + 40)) * (this.houses.has(i) ? 1 + HOUSE_THERE : 1)) / (1 + Math.hypot(xs[i]! - x, ys[i]! - y) / nearKm);
            if (worth > most) [best, most] = [i, worth];
          }
        }
      }
    }
    return best;
  }

  private plotAt(farm: Farm, tile: number): Plot {
    let p = farm.plots.find((q) => q.tile === tile);
    if (!p) farm.plots.push((p = { tile, hay: 0, field: 0, meadow: 0 }));
    return p;
  }

  private found(c: Community, tile: number, year: number, head: Person, trade: Opening | null = null): Farm {
    const s = c.farming;
    const id = s.nextFarm++;
    const lot = this.rng.fork(`house ${id}`);
    // Where a house stands empty nobody builds another.
    const old = trade ? undefined : s.empty.filter((e) => e.tile === tile).at(-1);
    const at = old ? old.at : trade && !CRAFTS[trade.craft]!.away
      ? this.trade.houseSite(s.trade, trade.place, s.farms.filter((f) => f.tile === tile).map((f) => f.at), lot)
      : this.trade.site(s.trade, tile, 'farm', this.nextDoor(s, tile), lot);
    const farm: Farm = { id, tile, craft: trade ? trade.craft : -1, place: trade ? trade.place.id : -1, at, founded: year, head: head.id, plots: [], herd: 0, stores: 0, grain: 0, meat: 0, fish: 0, plenty: 1, hunger: 0, wantsFish: false, lean: 0, paid: 0, building: trade ? 0 : BUILD_DAYS, out: [-1, -1], outH: [0, 0] };
    s.farms.push(farm);
    if (trade) trade.left--;
    else {
      s.homes[tile]!++;
      this.landChanged(tile);
    }
    if (old) this.takeOverLand(s, farm, old, year);
    this.households.set(farm.id, []);
    return farm;
  }

  /** Newcomers on an empty farm: they mend the house and use what is left of the land. */
  private takeOverLand(s: FarmingState, farm: Farm, old: EmptyFarm, year: number): void {
    s.empty = s.empty.filter((e) => e !== old);
    farm.building = BUILD_DAYS * Math.min(1, (year - old.left) / RUIN_YEARS);
    const usable = Math.max(0, 1 - (year - old.left) / FIELDS_LAST);
    for (const { tile: j, ...was } of old.plots) {
      const hay = Math.min(was.hay, Math.max(0, s.hayFree[j]!));
      const field = clamp(was.field * usable, 0, Math.min(s.idle[j]!, Math.max(0, this.land.ploughable[j]! * this.tileHa - s.ploughed[j]!)));
      const meadow = clamp(was.meadow * usable, 0, s.idle[j]! - field);
      if (hay + field + meadow <= 0.01) continue;
      const p = this.plotAt(farm, j);
      p.hay += hay;
      p.field += field;
      p.meadow += meadow;
      s.hayFree[j]! -= hay;
      s.idle[j]! -= field + meadow;
      s.ploughed[j]! += field;
      this.landChanged(j);
    }
  }

  /** The farmhouses in a tile and those around it, lived in or not. */
  private nextDoor(s: FarmingState, tile: number): number[] {
    const { xs, ys } = this.pos;
    const near = Math.max(NEXT_DOOR_KM, 0.5 * this.tileKm);
    return [...s.farms, ...s.empty].filter((f) => f.at >= 0 && Math.hypot(xs[f.tile]! - xs[tile]!, ys[f.tile]! - ys[tile]!) <= near).map((f) => f.at);
  }

  private moveIn(farm: Farm, p: Person): void {
    if (p.household === farm.id && p.tile === farm.tile) return;
    const old = this.households.get(p.household);
    if (old) {
      const k = old.indexOf(p);
      if (k >= 0) old.splice(k, 1);
    }
    p.household = farm.id;
    p.tile = farm.tile;
    this.households.get(farm.id)!.push(p);
  }

  /** The farm is left: the house stands empty, and its land lies open to others. */
  private abandon(c: Community, farm: Farm, year: number): void {
    const s = c.farming;
    if (farm.craft < 0) s.empty = [...s.empty, { id: farm.id, tile: farm.tile, at: farm.at, founded: farm.founded, left: year, plots: farm.plots }];
    for (const p of farm.plots) {
      s.hayFree[p.tile]! += p.hay;
      s.idle[p.tile]! += p.field + p.meadow;
      s.ploughed[p.tile]! -= p.field;
      this.landChanged(p.tile);
    }
    if (farm.craft < 0) {
      s.homes[farm.tile]!--;
      this.landChanged(farm.tile);
    }
    s.market += farm.herd;
    s.farms.splice(s.farms.indexOf(farm), 1);
    this.households.delete(farm.id);
  }

  /** What the farm's own site is worth to the people on it, with the land they have. */
  private worthStaying(s: FarmingState, farm: Farm): number {
    const were = farm.plots.map((p) => [s.hayFree[p.tile]!, s.idle[p.tile]!, s.ploughed[p.tile]!] as const);
    for (const p of farm.plots) {
      s.hayFree[p.tile]! += p.hay;
      s.idle[p.tile]! += p.field + p.meadow;
      s.ploughed[p.tile]! -= p.field;
    }
    s.homes[farm.tile]!--;
    this.score[farm.tile] = NaN;
    const worth = this.siteScore(s, farm.tile);
    this.score[farm.tile] = NaN;
    s.homes[farm.tile]!++;
    farm.plots.forEach((p, k) => ([s.hayFree[p.tile], s.idle[p.tile], s.ploughed[p.tile]] = were[k]!));
    return worth;
  }

  /** Cleared land nobody uses grows over, and empty houses fall down. */
  private growOver(s: FarmingState, year: number): void {
    for (const i of this.dry) {
      const idle = s.idle[i]!;
      if (idle <= 0) continue;
      const lost = Math.min(idle, Math.max(0.02, REGROWTH * idle));
      s.idle[i] = idle - lost;
      s.cleared[i] = Math.max(0, s.cleared[i]! - lost);
    }
    if (s.empty.some((e) => year - e.left >= RUIN_YEARS)) s.empty = s.empty.filter((e) => year - e.left < RUIN_YEARS);
  }

  /** The hay a farm can make in a usual year (t). */
  private hayOf(farm: Farm): number {
    return farm.plots.reduce((a, p) => a + p.hay + p.meadow * this.land.meadowTHa[p.tile]!, 0);
  }

  /** Mow more of the open ground around, the nearest first (t of hay). */
  private claimHay(s: FarmingState, farm: Farm, wanted: number): void {
    this.forEachNear(farm.tile, (j) => {
      if (wanted <= 0.1 || s.hayFree[j]! <= 0.1) return;
      const t = Math.min(wanted, s.hayFree[j]!);
      s.hayFree[j]! -= t;
      this.plotAt(farm, j).hay += t;
      wanted -= t;
      this.landChanged(j);
    });
  }

  /** Clear land for fields or meadow around the farm with so many days of work; returns the days left. */
  private clear(s: FarmingState, farm: Farm, kind: 'field' | 'meadow', wantedHa: number, days: number): number {
    const { land, map } = this;
    this.forEachNear(farm.tile, (j) => {
      if (wantedHa <= 0.02 || days <= 1 || map.waterBody[j] !== DRY) return;
      const field = kind === 'field';
      if (field && land.grainKgHa[j]! < 0.7 * land.grainKgHa[farm.tile]!) return;
      if (!field && land.meadowTHa[j]! < 0.2) return;
      const arable = field ? land.ploughable[j]! * this.tileHa - s.ploughed[j]! : Infinity;
      // Land cleared before is the easiest; then the forest, or for fields the open ground.
      const idle = Math.min(wantedHa, arable, s.idle[j]!, days / CLEAR_IDLE_DAYS);
      if (idle > 0) {
        s.idle[j]! -= idle;
        days -= idle * CLEAR_IDLE_DAYS;
      }
      const trees = map.treeCover[j]!;
      const cost = field ? CLEAR_OPEN_DAYS + (CLEAR_FOREST_DAYS - CLEAR_OPEN_DAYS) * trees : CLEAR_FOREST_DAYS;
      const room = field ? this.tileHa * 0.9 - s.cleared[j]! : this.roomToClear(s, j);
      const fresh = Math.max(0, Math.min(wantedHa - idle, arable - idle, room, days / cost));
      const ha = Math.max(0, idle) + fresh;
      if (ha <= 0.01) return;
      s.cleared[j]! += fresh;
      days -= fresh * cost;
      wantedHa -= ha;
      this.plotAt(farm, j)[kind] += ha;
      if (field) s.ploughed[j]! += ha;
      this.landChanged(j);
    });
    return days;
  }

  // ---- Spring: ships, weddings, new farms -------------------------------------------------

  /** The camp of the first settlers breaks up; its families each found a farm, the others go with them. */
  leaveCamp(c: Community, year: number, tile: number, stores: number, herd: number): void {
    this.gather(c);
    // They go on meeting at the old landing.
    this.trade.found(c.farming.trade, tile, year);
    const farms = this.settle(c, c.people, tile, year, NEAR_LANDING_KM, POOREST_SITE);
    this.share(c, farms, stores, herd);
    c.tell('good', `The camp breaks up: they found ${farms.length} farm${farms.length > 1 ? 's' : ''}.`, tile);
  }

  /** Families off a ship or out of the camp choose their sites; single people go along with one of them. */
  private settle(c: Community, people: readonly Person[], from: number, year: number, nearKm: number, poorest: number): Farm[] {
    const families = new Map<number, Person[]>();
    for (const p of people) {
      const f = families.get(p.household);
      if (f) f.push(p);
      else families.set(p.household, [p]);
    }
    const grown = (p: Person) => ageOf(p, c.now) >= ADULT_AGE;
    const groups = [...families.values()];
    for (const p of people) p.household = -1;
    const couples = groups.filter((g) => g.some((p) => p.partner >= 0));
    const others = groups.filter((g) => !couples.includes(g));
    const founders = couples.length ? couples : others.splice(0, 1);
    const farms: Farm[] = [];
    for (const g of founders) {
      let at = this.chooseSite(c, from, nearKm, poorest);
      if (at < 0 && !farms.length) at = from;
      if (at < 0) {
        others.push(g);
        continue;
      }
      const farm = this.found(c, at, year, g.find((p) => grown(p) && p.partner >= 0) ?? g.find(grown) ?? g[0]!);
      for (const p of g) this.moveIn(farm, p);
      farms.push(farm);
      // Hold on to the best grass before the next family chooses.
      this.claimHay(c.farming, farm, 3 * HAY_PER_COW_T - this.hayOf(farm));
    }
    // The rest go where there are fewest grown people.
    for (const g of others) {
      const hands = (f: Farm) => this.households.get(f.id)!.filter(grown).length;
      const farm = farms.reduce((a, b) => (hands(b) < hands(a) ? b : a));
      for (const p of g) this.moveIn(farm, p);
    }
    return farms;
  }

  private share(c: Community, farms: readonly Farm[], stores: number, herd: number): void {
    const total = farms.reduce((a, f) => a + this.households.get(f.id)!.length, 0);
    for (const f of farms) {
      const part = this.households.get(f.id)!.length / Math.max(1, total);
      f.stores += stores * part;
      f.herd += herd * part;
      this.claimHay(c.farming, f, f.herd * 1.3 * HAY_PER_COW_T - this.hayOf(f));
    }
  }

  private spring(c: Community, year: number, rng: Rng): void {
    this.explore(c);
    this.ships(c, year, rng.fork('ships'));
    const openings = this.openings(c.farming);
    this.changeCraft(c.farming, openings);
    this.leavePoorFarms(c, year, openings);
    this.weddings(c, year, rng.fork('weddings'), openings);
    this.goToTown(c, year, openings);
    this.findWork(c);
  }

  /** Where there is paid work for more craftsmen than there are. */
  private openings(s: FarmingState): Opening[] {
    const count = new Map<string, number>();
    for (const f of s.farms) if (f.craft >= 0) count.set(`${f.place} ${f.craft}`, (count.get(`${f.place} ${f.craft}`) ?? 0) + 1);
    const out: Opening[] = [];
    for (const place of s.trade.places) {
      place.work.forEach((days, craft) => {
        const more = days / DAYS_A_HOUSEHOLD - (count.get(`${place.id} ${craft}`) ?? 0);
        if (more >= OPENING) out.push({ place, craft, left: Math.min(OPENINGS_A_YEAR, Math.floor(more + 1 - OPENING)) });
      });
    }
    return out;
  }

  /** Craftsmen with little to do turn to something else that is wanted where they live. */
  private changeCraft(s: FarmingState, openings: readonly Opening[]): void {
    for (const f of s.farms) {
      if (f.craft < 0 || CRAFTS[f.craft]!.away || f.founded >= s.years.length - 2 || f.paid > IDLE_CRAFT * DAYS_A_HOUSEHOLD) continue;
      const other = openings.find((o) => o.place.id === f.place && !CRAFTS[o.craft]!.away && o.left > 0);
      if (!other) continue;
      other.left--;
      f.craft = other.craft;
    }
  }

  /** Where somebody who takes up this work comes to live: in the place, or for trappers in the best woods of the district. */
  private workTile(s: FarmingState, o: Opening): number {
    if (!CRAFTS[o.craft]!.away) return o.place.tile;
    const woods = this.trade.trapperTile(s.trade, o.place, s.farms.map((f) => f.tile));
    return woods < 0 ? o.place.tile : woods;
  }

  /** The nearest opening for somebody from this tile. */
  private nearestOpening(openings: readonly Opening[], tile: number): Opening | null {
    const { xs, ys } = this.pos;
    let best: Opening | null = null;
    let near = TO_TOWN_KM;
    for (const o of openings) {
      if (o.left < 1) continue;
      const km = Math.hypot(xs[o.place.tile]! - xs[tile]!, ys[o.place.tile]! - ys[tile]!);
      if (km < near) [best, near] = [o, km];
    }
    return best;
  }

  /** Single people from farms with hands to spare, or little food, take up the crafts there is work for. */
  private goToTown(c: Community, year: number, openings: readonly Opening[]): void {
    if (!openings.some((o) => o.left > 0)) return;
    const { xs, ys } = this.pos;
    const farms = new Map(c.farming.farms.map((f) => [f.id, f]));
    const ready: { p: Person; farm: Farm }[] = [];
    for (const p of c.people) {
      if (p.partner >= 0) continue;
      const age = ageOf(p, c.now);
      const farm = farms.get(p.household);
      if (age < 18 || age > 40 || !farm || farm.head === p.id) continue;
      ready.push({ p, farm });
    }
    const gone = new Set<Person>();
    for (const o of openings) {
      const x = xs[o.place.tile]!;
      const y = ys[o.place.tile]!;
      while (o.left > 0) {
        let best: (typeof ready)[number] | null = null;
        let near = TO_TOWN_KM;
        for (const r of ready) {
          const km = Math.hypot(xs[r.farm.tile]! - x, ys[r.farm.tile]! - y) * (r.farm.hunger > 0.05 ? 0.5 : 1);
          if (km >= near || gone.has(r.p)) continue;
          if (r.farm.hunger <= 0.05 && this.hands(c, r.farm) < 3) continue;
          [best, near] = [r, km];
        }
        if (!best) break;
        gone.add(best.p);
        const home = this.found(c, this.workTile(c.farming, o), year, best.p, o);
        const food = 0.1 * best.farm.stores;
        best.farm.stores -= food;
        home.stores += food;
        this.moveIn(home, best.p);
      }
    }
  }

  private hands(c: Community, f: Farm): number {
    return this.households.get(f.id)!.reduce((a, p) => a + workShare(ageOf(p, c.now)), 0);
  }

  private ships(c: Community, year: number, rng: Rng): void {
    const s = c.farming;
    const alone = s.years.length;
    if (alone < FIRST_YEARS_ALONE) return;
    const word = 1 - Math.exp(-(alone - FIRST_YEARS_ALONE + 1) / WORD_YEARS);
    const free = this.freeSites(s, null) / Math.max(1, this.goodSites);
    const mean = SHIPS_A_YEAR * word * smoothstep(0.25, LAND_HO, free);
    // Poisson.
    let n = 0;
    for (let p = rng.next(); p > Math.exp(-mean) && n < 8; p *= rng.next()) n++;
    for (let k = 0; k < n; k++) this.shipComes(c, year, rng.fork(`ship ${k}`));
  }

  private shipComes(c: Community, year: number, rng: Rng): void {
    const s = c.farming;
    // They land where they have heard, or seen, that there is good land left, each ship on a coast of its own choice.
    let at = -1;
    let most = 0;
    const { xs, ys } = this.pos;
    const a = rng.range(0, 2 * Math.PI);
    for (const i of this.dry) {
      const landing = this.land.value.landing[i]!;
      if (landing < 0.3) continue;
      const v = this.siteScore(s, i);
      if (v < NEWCOMERS_SITE) continue;
      const side = 1 + 0.25 * ((xs[i]! * Math.sin(a) - ys[i]! * Math.cos(a)) / Math.max(1, Math.hypot(xs[i]!, ys[i]!)));
      const worth = Math.sqrt(landing) * v * side * this.judgement[i]! * (c.known[i] ? 1 : 0.9);
      if (worth > most) [at, most] = [i, worth];
    }
    if (at < 0) return;
    const people = shipload(rng, c.now, at, c.people.reduce((m, p) => Math.max(m, p.id), -1) + 1);
    forEachWithin(this.map, at, Math.max(1, Math.round((1.5 * NEAR_LANDING_KM) / this.tileKm)), (j) => {
      c.known[j] = 1;
    });
    for (const p of people) {
      // The names of their households are their own, not farms.
      p.household = -2 - p.household;
      c.people.push(p);
      c.byId.set(p.id, p);
    }
    const farms = this.settle(c, people, at, year, NEAR_LANDING_KM, NEWCOMERS_SITE);
    this.share(c, farms, 60 * people.reduce((sum, p) => sum + needKcal(p.sex, ageOf(p, c.now)) / 1000, 0), SHIP_HERD);
    s.ships++;
    s.came += people.length;
    if (s.ships <= 5 || s.ships % 10 === 0) {
      c.tell('news', `${s.ships <= 5 ? 'A ship' : `Ship number ${s.ships + 1}`} with ${people.length} people lands. They found ${farms.length} farm${farms.length > 1 ? 's' : ''}.`, at);
    }
  }

  /** After years of want a household tries its luck elsewhere, if there is anything better. */
  private leavePoorFarms(c: Community, year: number, openings: readonly Opening[]): void {
    const s = c.farming;
    for (const farm of [...s.farms]) {
      if (farm.lean < LEAN_YEARS) continue;
      farm.lean = 0;
      const people = this.households.get(farm.id) ?? [];
      const head = c.byId.get(farm.head);
      if (!people.length || !head) continue;
      const at = this.chooseSite(c, farm.tile, NEAR_HOME_KM, Math.max(NEWCOMERS_SITE, farm.craft < 0 ? WORTH_MOVING * this.worthStaying(s, farm) : 0));
      const work = at < 0 ? this.nearestOpening(openings, farm.tile) : null;
      if (at < 0 && !work) continue;
      const next = this.found(c, work ? this.workTile(s, work) : at, year, head, work);
      for (const p of [...people]) this.moveIn(next, p);
      next.stores = farm.stores;
      // Animals are sold by those who go to town.
      if (!work) [next.herd, farm.herd] = [farm.herd, 0];
      this.abandon(c, farm, year);
      if (work) continue;
      this.claimHay(s, next, 1.3 * HAY_PER_COW_T * Math.max(1, next.herd) - this.hayOf(next));
    }
  }

  private weddings(c: Community, year: number, rng: Rng, openings: readonly Opening[]): void {
    const s = c.farming;
    const farms = new Map(s.farms.map((f) => [f.id, f]));
    const { xs, ys } = this.pos;
    // Single men by district.
    const cell = (i: number) => `${Math.floor(xs[i]! / COURTING_KM)},${Math.floor(ys[i]! / COURTING_KM)}`;
    const men = new Map<string, Person[]>();
    const women: Person[] = [];
    for (const p of c.people) {
      if (p.partner >= 0) continue;
      const age = ageOf(p, c.now);
      if (p.sex === 'm' ? age < 19 || age > 55 : age < 17 || age > 43) continue;
      if (rng.next() > MARRY) continue;
      if (p.sex === 'f') women.push(p);
      else {
        const k = cell(p.tile);
        const list = men.get(k);
        if (list) list.push(p);
        else men.set(k, [p]);
      }
    }
    for (const bride of women) {
      const age = ageOf(bride, c.now);
      const bx = Math.floor(xs[bride.tile]! / COURTING_KM);
      const by = Math.floor(ys[bride.tile]! / COURTING_KM);
      let groom: Person | null = null;
      let most = 0;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const m of men.get(`${bx + dx},${by + dy}`) ?? []) {
            if (m.partner >= 0 || (m.mother >= 0 && m.mother === bride.mother) || (m.father >= 0 && m.father === bride.father) || m.mother === bride.id || bride.father === m.id) continue;
            const older = ageOf(m, c.now) - age;
            const near = 1 / (1 + Math.hypot(xs[m.tile]! - xs[bride.tile]!, ys[m.tile]! - ys[bride.tile]!) / 10);
            const worth = near / (1 + Math.abs(older - 4) / 5) * (0.5 + rng.next());
            if (worth > most) [groom, most] = [m, worth];
          }
        }
      }
      if (!groom) continue;
      const his = farms.get(groom.household);
      const hers = farms.get(bride.household);
      if (!his || !hers) continue;
      // A farm of their own to run, land for a new one, or room with the parents; otherwise they wait.
      const heir = (f: Farm, p: Person) => f.head === p.id;
      let home: Farm | null = heir(his, groom) ? his : heir(hers, bride) ? hers : null;
      if (!home) home = this.needsHeir(c, his, groom) ? his : this.needsHeir(c, hers, bride) ? hers : null;
      if (!home) {
        const at = this.chooseSite(c, groom.tile, NEAR_HOME_KM, POOREST_SITE);
        const work = at < 0 ? this.nearestOpening(openings, groom.tile) : null;
        if (at >= 0 || work) {
          home = this.found(c, work ? this.workTile(s, work) : at, year, groom, work);
          farms.set(home.id, home);
          this.dowry(s, home, his, hers);
        } else {
          const roomy = (f: Farm) => f.plenty >= ROOM_FOR_ANOTHER && this.households.get(f.id)!.length < (f.craft < 0 ? CROWDED : CROWDED_HOUSE);
          home = roomy(his) ? his : roomy(hers) ? hers : null;
        }
      }
      if (!home) continue;
      groom.partner = bride.id;
      bride.partner = groom.id;
      // A widow or widower brings the small children along.
      for (const [parent, from] of [[groom, his], [bride, hers]] as const) {
        const leaves = from !== home && !heir(from, parent);
        const heads = from !== home && heir(from, parent);
        if (heads) {
          // The old farm goes to somebody else on it, or everybody comes along.
          const next = this.successor(c, from, parent);
          if (next) from.head = next.id;
          else {
            for (const p of [...this.households.get(from.id)!]) this.moveIn(home, p);
            home.stores += from.stores;
            if (home.craft < 0) [home.herd, from.herd] = [home.herd + from.herd, 0];
            this.abandon(c, from, year);
            farms.delete(from.id);
          }
        }
        if (leaves || heads) {
          for (const p of [...(this.households.get(from.id) ?? [])]) {
            if ((p.mother === parent.id || p.father === parent.id) && ageOf(p, c.now) < ADULT_AGE) this.moveIn(home, p);
          }
          this.moveIn(home, parent);
        }
      }
    }
  }

  /** Whether this child is to take over the farm: the parents are getting on, and no other couple lives there. */
  private needsHeir(c: Community, farm: Farm, child: Person): boolean {
    const head = c.byId.get(farm.head);
    if (!head || (child.mother !== head.id && child.father !== head.id) || ageOf(head, c.now) < HEIR_AGE) return false;
    return !this.households.get(farm.id)!.some((p) => p.partner >= 0 && p !== head && p.partner !== head.id);
  }

  /** Animals and food from both farms for the new one. */
  private dowry(s: FarmingState, home: Farm, his: Farm, hers: Farm): void {
    for (const f of new Set([his, hers])) {
      const cows = home.craft < 0 ? Math.min(1.5, f.herd / 5) : 0;
      f.herd -= cows;
      home.herd += cows;
      const food = 0.25 * f.stores;
      f.stores -= food;
      home.stores += food;
    }
    if (home.craft < 0) this.claimHay(s, home, HAY_PER_COW_T * 1.5 * Math.max(1.5, home.herd) - this.hayOf(home));
  }

  /** Who takes over a farm: the spouse, the eldest grown child, or somebody else grown who lives there. */
  private successor(c: Community, farm: Farm, after: Person | undefined): Person | null {
    let best: Person | null = null;
    let most = 0;
    for (const p of this.households.get(farm.id) ?? []) {
      if (p === after) continue;
      const age = ageOf(p, c.now);
      if (age < ADULT_AGE) continue;
      const kin = after && p.id === after.partner ? 3 : after && (p.mother === after.id || p.father === after.id) ? 2 : 1;
      const rank = kin * 1000 + (age < 70 ? age : 0);
      if (rank > most) [best, most] = [p, rank];
    }
    return best;
  }

  /** Single people leave farms with too many mouths for the nearest one short of hands. */
  private findWork(c: Community): void {
    const s = c.farming;
    const hands = (f: Farm) => this.hands(c, f);
    const have = new Map(s.farms.map((f) => [f, hands(f)]));
    const short = s.farms.filter((f) => f.craft < 0 && have.get(f)! < 2.6 && f.hunger < 0.05);
    if (!short.length) return;
    const { xs, ys } = this.pos;
    const cell = (i: number, dx = 0, dy = 0) => 1000 * (Math.floor(xs[i]! / COURTING_KM) + dx) + Math.floor(ys[i]! / COURTING_KM) + dy;
    const byCell = new Map<number, Farm[]>();
    for (const f of short) {
      const list = byCell.get(cell(f.tile));
      if (list) list.push(f);
      else byCell.set(cell(f.tile), [f]);
    }
    for (const farm of s.farms) {
      if (have.get(farm)! < 3.6) continue;
      const spare = this.households.get(farm.id)!.filter((p) => p.partner < 0 && p.id !== farm.head && ageOf(p, c.now) >= ADULT_AGE && ageOf(p, c.now) < 50);
      while (spare.length && hands(farm) >= 3.6) {
        let best: Farm | null = null;
        let near = COURTING_KM;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (const f of byCell.get(cell(farm.tile, dx, dy)) ?? []) {
              const d = Math.hypot(xs[f.tile]! - xs[farm.tile]!, ys[f.tile]! - ys[farm.tile]!);
              if (d < near) [best, near] = [f, d];
            }
          }
        }
        if (!best) break;
        this.moveIn(best, spare.pop()!);
        if (hands(best) >= 2.6) {
          const list = byCell.get(cell(best.tile))!;
          list.splice(list.indexOf(best), 1);
        }
      }
    }
  }

  /** People get to know the land around that which they know. */
  private explore(c: Community): void {
    const { map } = this;
    const spread = (rings: number, coast: boolean) => {
      for (let r = 0; r < rings; r++) {
        const next: number[] = [];
        for (let i = 0; i < map.count; i++) {
          if (c.known[i]) continue;
          if (coast && !(map.waterBody[i] === OCEAN ? map.hasNeighbour(i, (j) => map.waterBody[j] !== OCEAN) : map.hasNeighbour(i, (j) => map.waterBody[j] === OCEAN))) continue;
          if (map.hasNeighbour(i, (j) => c.known[j] === 1)) next.push(i);
        }
        if (!next.length) return;
        for (const i of next) c.known[i] = 1;
      }
    };
    spread(Math.max(1, Math.round(SEE_INLAND_KM / this.tileKm)), false);
    spread(Math.max(1, Math.round(SEE_COAST_KM / this.tileKm)), true);
  }

  // ---- Autumn: the year's work and what it gave ------------------------------------------------

  private autumn(c: Community, year: number): void {
    const s = c.farming;
    const weather = this.season.growingSeason(year);
    const before = s.taken.slice();
    this.outposts = new Map(s.trade.outposts.map((o) => [o.id, o]));
    // Grounds recover over several years.
    s.taken.forEach((t, node) => (s.taken[node] = t * (1 - FRESH_CATCH)));
    const upkeep = Trade.upkeep(s.trade);
    const cattle = this.aroundTiles(s.farms.map((f) => f.tile), (_, k) => s.farms[k]!.herd);
    // Paid work for each craftsman's household, by place and craft (days).
    const work = new Map<string, number>();
    for (const p of s.trade.places) p.work.forEach((days, craft) => work.set(`${p.id} ${craft}`, days));
    const share0 = new Map<string, number>();
    for (const f of s.farms) if (f.craft >= 0) share0.set(`${f.place} ${f.craft}`, (share0.get(`${f.place} ${f.craft}`) ?? 0) + 1);
    for (const [key, n] of share0) work.set(key, (work.get(key) ?? 0) / n);
    const worked: Farm[] = [];
    const harvest: Harvest[] = [];
    for (const farm of s.farms) {
      const people = this.households.get(farm.id)!;
      if (!people.length) continue;
      const goods = upkeep.get(s.trade.placeOf[farm.tile]!) ?? UPKEEP_ALONE;
      let buys = 0;
      let need: number;
      if (farm.craft < 0) need = this.work(s, farm, people, c.now, before, weather.warmer(farm.tile), weather.rain(farm.tile), goods, this.grazing(cattle, farm.tile));
      else [need, buys] = this.workInTown(s, farm, people, c.now, before, goods, work.get(`${farm.place} ${farm.craft}`) ?? 0);
      worked.push(farm);
      harvest.push({
        tile: farm.tile,
        at: farm.at,
        craft: farm.craft,
        people: people.length,
        herd: farm.herd,
        grain: farm.grain,
        meat: farm.meat,
        fish: farm.fish,
        need,
        missing: farm.hunger * need,
        spare: farm.hunger > 0 || farm.craft >= 0 ? 0 : Math.max(0, farm.stores - KEEP_STORES * need) * HELPFUL,
        buys,
        wishes: [farm.craft < 0 && farm.herd >= SUMMER_HERD, farm.craft < 0 && farm.wantsFish],
      });
    }
    // Goods change hands, and those with food to spare help the hungry.
    const known = s.trade.nextPlace;
    const { relief, outposts } = this.trade.autumn(s.trade, year, harvest, (kind, i) => this.suits(s, kind, i));
    outposts?.forEach(({ id, hours }, kind) => {
      worked.forEach((farm, k) => {
        farm.out[kind] = id[k]!;
        farm.outH[kind] = id[k]! < 0 ? 0 : hours[k]!;
      });
    });
    for (const p of s.trade.places) if (p.id >= known && p.id < 6) c.tell('good', `${p.name} becomes a meeting place for the farms around.`, p.tile);
    for (const p of s.trade.places) {
      const rank = rankOf(p);
      if (rank <= p.rank) continue;
      p.rank = rank;
      if (s.trade.places.filter((q) => q.rank >= rank).length <= RANKS_TOLD) c.tell('good', `${p.name} grows into a ${RANKS[rank]!.name}: ${p.town} people there live by crafts and trade.`, p.tile);
    }
    let short = 0;
    let need = 0;
    worked.forEach((farm, i) => {
      const h = harvest[i]!;
      if (h.craft >= 0) {
        // They buy for this winter first, and then some for the store.
        const left = farm.stores - h.need + relief[i]!;
        farm.hunger = Math.max(0, -left) / h.need;
        farm.stores = clamp(left, 0, h.need);
      } else if (h.missing > 0) farm.hunger = Math.max(0, h.missing - relief[i]!) / h.need;
      else farm.stores = Math.max(0, farm.stores + relief[i]!);
      need += h.need;
      short += farm.hunger * h.need;
      farm.lean = farm.hunger > 0.05 ? farm.lean + 1 : 0;
    });
    this.growOver(s, year);
    // Fish and game are scarcer where many took them this year.
    this.forgetSites();
    // Animals nobody buys are eaten.
    s.market *= 0.5;
    const share = need > 0 ? short / need : 0;
    if (share > s.usualShort + BAD_YEAR) c.tell('bad', `A bad harvest: ${Math.round(100 * share)}% too little food for the winter.`, s.farms[0]!.tile);
    s.usualShort += (share - s.usualShort) / 5;
  }

  /**
   * A craftsman's year: paid work, and fishing or hunting for the family with the days left. Returns the food its people need, and
   * what they want to buy and can pay for (Mcal). `work`: days of paid work to be had.
   */
  private workInTown(s: FarmingState, farm: Farm, people: readonly Person[], now: number, taken: Float64Array, goods: number, work: number): [number, number] {
    let hands = 0;
    let need = 0;
    for (const p of people) {
      const age = ageOf(p, now);
      hands += workShare(age);
      need += (365 * needKcal(p.sex, age)) / 1000;
    }
    const days = Math.max(0, hands * WORK_DAYS - HOUSE_DAYS - goods * people.length);
    farm.paid = Math.min(work, PAID_MOST * days);
    const wage = farm.paid * FOOD_A_DAY;
    farm.stores *= 0.85;
    const wanted = (1 + TOWN_STORE) * need - farm.stores;
    const perDay = this.wildPerDay(farm.tile, taken);
    const out = perDay > 0.5 ? Math.min(0.85 * (days - farm.paid), Math.max(0, wanted - wage) / perDay) : 0;
    this.takeWild(s, farm.tile, out * perDay);
    farm.grain = farm.meat = farm.fish = 0;
    if (this.fishing[farm.tile]) farm.fish = out * perDay;
    else farm.meat = out * perDay;
    farm.stores += out * perDay;
    farm.plenty = (out * perDay + wage) / Math.max(1, need);
    const buys = clamp(wanted - out * perDay, 0, wage);
    // What they can't pay for is up to their neighbours.
    farm.hunger = Math.max(0, need - farm.stores - buys) / Math.max(1, need);
    return [need, buys];
  }

  /** Food for a day of fishing or hunting, as thinned out as the grounds are (Mcal). */
  private wildPerDay(i: number, taken: Float64Array): number {
    return this.wildDay[i]! * (1 - clamp01(this.wildGrid.at(taken, i) / Math.max(1, this.wildGrid.at(this.wildYear, i))) ** 2);
  }

  private takeWild(s: FarmingState, i: number, mcal: number): void {
    this.wildGrid.around(i, (node, w) => {
      s.taken[node]! += FRESH_CATCH * w * mcal;
    });
  }

  /** How good a tile is now for a summer farm or a fishing station (0–1). */
  private suits(s: FarmingState, kind: number, i: number): number {
    const { land } = this;
    if (s.homes[i]! > 0) return 0;
    if (kind === FISHING) {
      if (!this.fishing[i] || !this.map.hasNeighbour(i, (j) => this.map.waterBody[j] === OCEAN)) return 0;
      const day = this.wildPerDay(i, s.taken);
      return day < STATION_DAY ? 0 : (day / FISH_MCAL_DAY) ** 2 * (0.3 + 0.7 * land.value.landing[i]!);
    }
    // Grass and water up in the hills, where nobody would live all year.
    if (this.map.hasNeighbour(i, (j) => s.homes[j]! > 0) || this.siteScore(s, i) >= NEWCOMERS_SITE) return 0;
    const grass = clamp01((land.value.grazing[i]! * (0.3 + 0.7 * land.open[i]!)) / SUMMER_GRASS);
    return grass < 0.1 ? 0 : grass * (0.4 + 0.6 * land.freshWater[i]!) * smoothstep(...SUMMER_HEIGHT_M, this.map.ground[i]!);
  }

  /** How well the animals around a tile are fed in summer: 1 where there is grazing for all. */
  private grazing(cattle: Float64Array, i: number): number {
    return Math.min(1, this.wildGrid.at(this.pasture, i) / Math.max(1, this.wildGrid.at(cattle, i)));
  }

  /** A year on a farm; returns what its people need (Mcal). `goods`: work for clothes, tools and the like (days a person); `grazing`: how well the animals are fed in summer (0–1). */
  private work(s: FarmingState, farm: Farm, people: readonly Person[], now: number, taken: Float64Array, warmer: number, rain: number, goods: number, grazing: number): number {
    const { land } = this;
    let hands = 0;
    let need = 0;
    for (const p of people) {
      const age = ageOf(p, now);
      hands += workShare(age);
      need += (365 * needKcal(p.sex, age)) / 1000;
    }
    hands *= 1 - 0.5 * farm.hunger;
    let days = Math.max(0, hands * WORK_DAYS - HOUSE_DAYS - goods * people.length);

    const built = Math.min(farm.building, BUILD_SHARE * days);
    farm.building -= built;
    days -= built;

    let hay = 0;
    let field = 0;
    for (const p of farm.plots) {
      hay += p.hay + p.meadow * land.meadowTHa[p.tile]!;
      field += p.field;
    }
    // With the animals up in the hills, the grass at home is saved for hay.
    const summer = this.outposts.has(farm.out[SUMMER]);
    if (summer) {
      hay *= 1 + SUMMER_HAY;
      days -= SUMMER_DAYS + (OUTPOST_TRIPS_H * farm.outH[SUMMER]) / 8;
    }
    const hayWeather = clamp(1 + 0.08 * warmer + 0.35 * (rain - 1), 0.5, 1.3);

    // Hay first: it decides how many animals live through the winter.
    const mown = Math.min(hay * hayWeather, (0.55 * days) / HAY_DAYS);
    days -= mown * HAY_DAYS;
    const grown = farm.herd * (1 + HERD_GROWTH * grazing);
    const fed = mown / HAY_PER_COW_T;
    let food = 0;
    let herd = Math.min(grown, fed);
    const spare = grown - herd;
    if (spare > 0) {
      s.market += spare / 2;
      food += (spare / 2) * SLAUGHTER_MCAL;
    } else if (fed > herd + 0.5 && s.market > 0) {
      const bought = Math.min(fed - herd, s.market, farm.stores / COW_PRICE, 2);
      herd += bought;
      s.market -= bought;
      farm.stores -= bought * COW_PRICE;
    }
    food += farm.herd * COW_MCAL * (0.7 + 0.3 * hayWeather) * grazing * (summer ? 1 + SUMMER_MILK : 1);
    days -= Math.min(days, herd * COW_DAYS);

    // Then the fields, as far as there is manure for them.
    const kg = land.grainKgHa[farm.tile]!;
    // Where barley barely ripens, a cold summer ruins it.
    const risky = 1 - smoothstep(300, 900, kg);
    const grainWeather = clamp(1 + (0.1 + 0.35 * risky) * warmer - 0.3 * Math.abs(rain - 1), 0.2, 1.25);
    const manured = 0.4 + MANURE_HA * farm.herd;
    const sown = Math.min(field, manured, (0.7 * days) / FIELD_DAYS);
    const grain = (perHa: number) => Math.max(0, perHa * GRAIN_KEPT - SEED_KG) * GRAIN_MCAL;
    farm.meat = food;
    farm.grain = sown * grain(kg * grainWeather);
    food += farm.grain;
    days -= sown * FIELD_DAYS;

    // Fish and game for what is missing, and some for the store.
    const perDay = this.wildPerDay(farm.tile, taken);
    let missing = Math.max(0, 1.35 * need - food - farm.stores);
    // Those with poor grounds at home row out from a fishing station in late winter.
    farm.fish = 0;
    farm.wantsFish = missing > 0 && perDay < WANTS_STATION;
    const station = missing > 0 ? this.outposts.get(farm.out[FISHING]) : undefined;
    if (station) {
      const there = STATION_KEPT * this.wildPerDay(station.tile, taken);
      const season = Math.max(0, STATION_SEASON * days - (2 * STATION_TRIPS * farm.outH[FISHING]) / 8);
      if (there > 1.2 * perDay) {
        const at = Math.min(season, missing / there);
        farm.fish = at * there;
        food += farm.fish;
        missing -= farm.fish;
        days -= at;
        this.takeWild(s, station.tile, farm.fish);
      }
    }
    const out = perDay > 0.5 ? Math.min(0.85 * days, missing / perDay) : 0;
    food += out * perDay;
    if (this.fishing[farm.tile]) farm.fish += out * perDay;
    else farm.meat += out * perDay;
    days -= out;
    this.takeWild(s, farm.tile, out * perDay);

    farm.plenty = food / Math.max(1, need);
    let left = farm.stores * 0.85 + food - need;
    if (left < 0) {
      // They eat animals before they starve, but keep some to go on with.
      const eaten = Math.min(0.4 * herd, -left / SLAUGHTER_MCAL);
      herd -= eaten;
      left += eaten * SLAUGHTER_MCAL;
    }
    farm.herd = herd;
    farm.hunger = left < 0 ? Math.min(1, -left / Math.max(1, need)) : 0;
    farm.stores = clamp(left, 0, need);

    // With the days left: more land, if an average year wouldn't feed them well.
    const good = grain(kg);
    const usual = farm.herd * COW_MCAL * grazing + Math.min(field, manured) * good;
    if (usual < SAFETY * need) {
      const wantedHay = (farm.herd * 1.25 + 1) * HAY_PER_COW_T;
      if (hay < wantedHay) this.claimHay(s, farm, wantedHay - hay);
      let most = CLEAR_MOST;
      days *= 0.7;
      const wantedField = good > 600 ? Math.min(FIELD_EACH * people.length, manured + 0.3) - field : 0;
      if (wantedField > 0) {
        const ha = Math.min(wantedField, most);
        days = this.clear(s, farm, 'field', ha, days);
        most -= ha;
      }
      let hayNow = 0;
      for (const p of farm.plots) hayNow += p.hay + p.meadow * land.meadowTHa[p.tile]!;
      const perHa = Math.max(0.2, land.meadowTHa[farm.tile]!);
      if (hayNow < wantedHay && most > 0) this.clear(s, farm, 'meadow', Math.min(most, (wantedHay - hayNow) / perHa), days);
    }
    return need;
  }

  // ---- Lives -------------------------------------------------------------------------------------

  /** Everybody by the farm they live on. */
  private gather(c: Community): void {
    const h = new Map<number, Person[]>();
    for (const f of c.farming.farms) h.set(f.id, []);
    for (const p of c.people) h.get(p.household)?.push(p);
    this.households = h;
  }

  /** A quarter of a year of births and deaths. */
  private livesAndDeaths(c: Community, year: number, rng: Rng): void {
    const s = c.farming;
    const farms = new Map(s.farms.map((f) => [f.id, f]));
    const quarter = 1 / 4;
    const born: Person[] = [];
    const gone = new Set<Person>();
    let nextId = -1;
    const around = this.aroundTiles(s.farms.map((f) => f.tile), (_, k) => this.households.get(s.farms[k]!.id)!.length);
    const crowd = new Map(s.farms.map((f) => [f.id, 1 + CROWD_ILLNESS * smoothstep(...CROWDED_KM2, this.wildGrid.at(around, f.tile) / Math.max(1, this.wildGrid.at(this.landKm2, f.tile)))]));
    for (const p of c.people) {
      const farm = farms.get(p.household);
      const hunger = farm?.hunger ?? 0;
      const age = ageOf(p, c.now);
      const weak = age < SMALL_CHILD_AGE || age > 55 ? 1.5 : 1;
      const risk = (yearlyDeathRisk(age) * (crowd.get(p.household) ?? 1) + (age >= ADULT_AGE ? ACCIDENTS : 0)) * (1 + HUNGER_KILLS * weak * hunger ** 1.5);
      if (rng.next() < risk * quarter) {
        gone.add(p);
        continue;
      }
      if (p.sex !== 'f' || p.partner < 0) continue;
      if (rng.next() < yearlyBirths(p, c.now) * quarter * (1 - Math.min(0.9, HUNGER_BARREN * hunger))) {
        if (nextId < 0) nextId = c.people.reduce((m, q) => Math.max(m, q.id), 0) + 1;
        const child = newborn(p, nextId++, c.now, rng);
        child.household = p.household;
        born.push(child);
        if (rng.next() < CHILDBIRTH_DEATH) gone.add(p);
      }
    }
    for (const p of born) {
      c.people.push(p);
      c.byId.set(p.id, p);
      this.households.get(p.household)?.push(p);
    }
    s.born += born.length;
    s.died += gone.size;
    if (gone.size) this.bury(c, gone);
    this.takeOver(c, year);
  }

  private bury(c: Community, gone: ReadonlySet<Person>): void {
    let k = 0;
    for (const p of c.people) if (!gone.has(p)) c.people[k++] = p;
    c.people.length = k;
    for (const p of gone) {
      c.byId.delete(p.id);
      const partner = c.byId.get(p.partner);
      if (partner) partner.partner = -1;
      const house = this.households.get(p.household);
      if (house) house.splice(house.indexOf(p), 1);
      const farm = c.people.length < 60 ? c.farming.farms.find((f) => f.id === p.household) : null;
      const who = farm ? describe(p, c.now) : '';
      if (farm) c.tell('death', `${who.charAt(0).toUpperCase()}${who.slice(1)} dies.`, farm.tile);
    }
  }

  /** Farms whose head has died or moved go to the next in line; empty ones, and children alone, to the neighbours. */
  private takeOver(c: Community, year: number): void {
    const s = c.farming;
    for (const farm of [...s.farms]) {
      const head = c.byId.get(farm.head);
      if (head && head.household === farm.id) continue;
      const next = this.successor(c, farm, head) ?? null;
      if (next) {
        farm.head = next.id;
        continue;
      }
      const orphans = this.households.get(farm.id)!;
      if (orphans.length) {
        const { xs, ys } = this.pos;
        let best: Farm | null = null;
        let near = Infinity;
        for (const f of s.farms) {
          const d = Math.hypot(xs[f.tile]! - xs[farm.tile]!, ys[f.tile]! - ys[farm.tile]!);
          if (f !== farm && d < near && c.byId.has(f.head)) [best, near] = [f, d];
        }
        if (!best) continue;
        for (const p of [...orphans]) this.moveIn(best, p);
      }
      this.abandon(c, farm, year);
    }
  }

  private newYear(c: Community, year: number): void {
    const s = c.farming;
    const people = c.people.length;
    const last = s.years.at(-1)?.people ?? 0;
    let town = 0;
    for (const f of s.farms) if (f.craft >= 0) town += this.households.get(f.id)!.length;
    const farms = s.farms.reduce((n, f) => n + (f.craft < 0 ? 1 : 0), 0);
    s.years.push({ year, people, farms, town, born: s.born, died: s.died, came: s.came });
    s.born = s.died = s.came = 0;
    if (!s.farms.length) return;
    const top = s.years.reduce((m, y) => (y.year < year ? Math.max(m, y.people) : m), 0);
    for (const m of MILESTONES) if (people >= m && last < m && top < m) c.tell('good', `${m.toLocaleString('en')} people live on the island, on ${farms.toLocaleString('en')} farms.`, s.farms[0]!.tile);
  }

  /** What a week looks like on the farms, by the calendar. */
  static season(week: number): string {
    if (week < 13) return 'feeding the animals, felling trees, fishing';
    if (week < 17) return 'fishing, clearing land';
    if (week < 22) return 'ploughing and sowing';
    if (week < 27) return 'herding, peat and firewood';
    if (week < 34) return 'making hay';
    if (week < 39) return 'harvesting barley';
    if (week < 44) return 'threshing, slaughtering';
    return 'spinning, mending, feeding the animals';
  }
}
