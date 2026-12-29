import { hexToPixel, sizeForWidth } from '../hex';
import { DRY, type HexMap, OCEAN } from '../map';
import { clamp01, smoothstep } from '../math';
import { forEachWithin, stepDistance } from '../neighbourhood';
import type { Resources } from '../resources';
import { createRng, type Rng } from '../rng';
import { type SeasonSim, WEEKS_PER_YEAR } from '../season';
import { SPECIES_BY_ID, type SpeciesId, type Wildlife } from '../wildlife';
import type { NamedWater } from './placeNames';
import { type Community, COW_MCAL, type FarmingState, Farms, HAY_DAYS, SHIP_HERD, SLAUGHTER_MCAL, STEP_WEEKS } from './farms';
import { HAY_PER_COW_T, type LandValues } from './land';
import { ADULT_AGE, ageOf, asFarmer, asSettler, describe, HELPER_AGE, needKcal, newborn, type Person, type Settler, shipload, type Skill, SMALL_CHILD_AGE, type Task, workShare, yearlyBirths, yearlyDeathRisk } from './person';
import { type Reach, type Travel, type TravelMode } from './travel';
import { type FoodOption, foodOptions, type FoodSource, takeFood } from './wildFood';

/**
 * The first settlers, week by week. A ship with some thirty people comes to the
 * empty island, sails along the coast until they find a place to land, and they
 * live there on what the ship brought and what they can catch, while they build
 * huts, lay up food and wood for the winter, and explore. The next spring they
 * break up the camp and found farms; from then on `Farms` has the story.
 *
 * Nothing here is a script: every week the camp weighs what it is short of, and
 * people take the work they are best at. They know only the land they have seen.
 * Food is counted in Mcal (1000 kcal). Figures and sources are in PLAN.md (step C).
 */

export type StoreKind = 'provisions' | 'dried' | 'fresh';

export interface Camp {
  tile: number;
  /** Week they landed (counted from the start of year 0). */
  since: number;
  /** Food (Mcal): the ship's provisions, dried fish and meat, and this week's fresh food. */
  stores: Record<StoreKind, number>;
  /** Firewood (t). */
  wood: number;
  /** Livestock (cows; six sheep or goats count as one), and hay for the winter (t). */
  herd: number;
  hay: number;
  /** Room in huts (people). */
  huts: number;
  boats: number;
  /** Work done on the next boat (days). */
  boatWork: number;
  /** Share of their needs people eat (1: all they want). */
  ration: number;
  /** Food brought home this week, by source (Mcal). */
  caught: Partial<Record<FoodSource, number>>;
}

export interface Ship {
  tile: number;
  /** The way along the coast before landing. */
  trail: number[];
  days: number;
  ashore: boolean;
}

/** Scouts on their way: out along the route and back. */
export interface Party {
  members: number[];
  mode: TravelMode;
  route: number[];
  /** Days from the camp to each tile of the route. */
  at: number[];
  days: number;
}

export type EventKind = 'news' | 'good' | 'bad' | 'death';

export interface LogEvent {
  week: number;
  kind: EventKind;
  text: string;
  tile: number;
}

/** Everything that changes, as plain data, so that it can be put aside and taken back. */
export interface SettlingState {
  /** Settlers with skills and health of their own until the camp breaks up; from then on just people. */
  people: Person[];
  dead: { person: Person; week: number; cause: string }[];
  ship: Ship | null;
  camp: Camp | null;
  parties: Party[];
  /** The farms, once the camp has broken up. */
  farming: FarmingState | null;
  /** Children born in the camp. */
  births: number;
  /** 1 where the group knows the land. */
  known: Uint8Array;
  /** The best farm site known (LandValues.value.farm). */
  bestFarm: number;
  /** Nobody goes exploring before this week: there was nothing new within reach. */
  scoutsRestUntil: number;
  log: LogEvent[];
  /** Whether something has been told already (first huts, first snow…). */
  told: string[];
}

export interface SettlingParams {
  seed: string;
  tileSizeKm: number;
  riverMinFlow: number;
}

export interface SettlingOptions {
  /** Week of year 1 in which the ship arrives (default: drawn by lot in May). */
  arrivalWeek?: number;
  /** Food on board on arrival, in days for everyone. */
  provisionDays?: number;
  /** Width of the squares of ground in which trails are worn (km; default SQUARE_KM). Finer takes longer, by about the square. */
  squareKm?: number;
}

/** The first ship comes in this range of weeks of year 1: May. */
const ARRIVAL: [number, number] = [18, 21];
/** Food left on the ship when it reaches the island (days for everyone); part of a cargo of some 20 t. */
const PROVISION_DAYS = 80;
const SHIPS_BOATS = 2;

/** What they see from the ship, and on the way through the land (km). */
const SEE_FROM_SEA_KM = 5;
const SEE_ON_FOOT_KM: [number, number] = [2, 4];
/** They judge a landing place only from this near (km). */
const JUDGE_KM = 3;
const JUDGE_ERROR = 0.12;
/** They land at a place at least this good, and get less choosy for every day at sea. */
const CHOOSY = 0.88;
const LESS_CHOOSY_PER_DAY = 0.02;
const LONGEST_SEARCH_DAYS = 24;
/** Moving to another place takes one this much better. */
const WORTH_MOVING = 0.15;
const LAST_MOVE_WEEK = 30;

/** Scouts don't set out for less new land than this. */
const WORTH_EXPLORING_KM2 = 40;
/** When there is nothing new within reach, they look again after this many weeks. */
const SCOUTS_REST_WEEKS = 6;

/** Working week: six days, in two halves. */
const DAYS_PER_CHUNK = 3;
const LONGEST_WORKDAY_H = 9;
/** Share of the time spent getting food that goes to drying and smoking it. */
const PRESERVING = 0.2;

/** Seats in a rowing boat, and how many people there are to each boat once they have boats enough. */
const CREW = 3;
const PEOPLE_PER_BOAT = 8;
/** Chance of a boat going down in a week of fishing in fair weather; five times that in the worst. */
const SINKING = 0.0003;
/** Days of work for a boat, and for the room of one person in a hut. */
const BOAT_DAYS = 150;
const HUT_DAYS = 12;
/** Firewood cut and carried home in an hour (t): some 300 kg a day. */
const WOOD_T_HOUR = 0.035;
/** Firewood per person: cooking (kg a day), and for each degree below 10 °C. */
const COOKING_KG = 3;
const WARMING_KG = 0.35;

/** Food to have in store (days) at the least in spring, and when winter begins. */
const SPRING_DAYS = 50;
const WINTER_DAYS = 140;
const WINTER_WEEK = 44;
const SPRING_WEEK = 15;

/** Food reserves in a well-fed grown body, down to death (Mcal). */
const BODY_MCAL = 130;
/** Below this share of the reserves, hunger kills. */
const DEADLY_RESERVE = 0.3;

/** Chance of falling ill in a week, and of dying of it in each week of illness; cold and hunger multiply both. */
const ILL = 0.01;
const ILL_COLD = 25;
const ILL_HUNGER = 3;
const FATAL = 0.004;
const FATAL_COLD = 20;
const FATAL_HUNGER = 8;

/** Newcomers don't know the fishing grounds and the ways of the game yet: this share of the catch, for all of it after a year. */
const NEWCOMERS = 0.6;
const LEARNING_WEEKS = 45;

/** Weeks of haymaking, of milk, and the week when the animals there is no hay for are slaughtered. */
const HAY_WEEKS: [number, number] = [26, 36];
const MILK_WEEKS: [number, number] = [19, 42];
const SLAUGHTER_WEEK = 41;
/** Livestock on a ship that comes too late to make hay (cows). */
const LATE_HERD = 2;

/** The camp breaks up in this week of spring. */
const FARMS_WEEK = STEP_WEEKS[0];

const LOG_LENGTH = 200;

export class Settling {
  state: SettlingState;
  private readonly rng: Rng;
  private readonly arrivalWeek: number;
  private readonly provisionDays: number;
  private readonly tileKm: number;
  /** How good a place each coastal tile is to land and stay the first year (0–1), as it is, and as they see it. */
  readonly site: Float32Array;
  private readonly judged: Float32Array;
  /** Distance to land (km), for the sea. */
  private readonly offshore: Float32Array;
  /** Seen in one look from a tile on foot (km). */
  private readonly sight: Float32Array;
  private readonly byId = new Map<number, Person>();
  private week = 0;
  private whole = false;
  /** Worked out when the first farms are founded. */
  private farmsCache: Farms | null = null;

  constructor(
    private readonly map: HexMap,
    private readonly p: SettlingParams,
    private readonly land: LandValues,
    private readonly wildlife: Wildlife,
    private readonly travel: Travel,
    private readonly season: SeasonSim,
    private readonly resources: Resources,
    private readonly options: SettlingOptions = {},
  ) {
    this.rng = createRng(p.seed).fork('people');
    this.tileKm = p.tileSizeKm;
    this.arrivalWeek = WEEKS_PER_YEAR + (options.arrivalWeek ?? this.rng.int(...ARRIVAL));
    this.provisionDays = options.provisionDays ?? PROVISION_DAYS;
    this.offshore = stepDistance(map, p.tileSizeKm, (i) => map.waterBody[i] !== OCEAN);
    this.site = this.landingSites();
    this.judged = new Float32Array(map.count);
    const eye = this.rng.fork('judgement');
    for (let i = 0; i < map.count; i++) if (this.site[i]! > 0) this.judged[i] = this.site[i]! * (1 + JUDGE_ERROR * (2 * eye.next() - 1));
    this.sight = new Float32Array(map.count);
    for (let i = 0; i < map.count; i++) {
      this.sight[i] = SEE_ON_FOOT_KM[0] + (SEE_ON_FOOT_KM[1] - SEE_ON_FOOT_KM[0]) * (map.isWater(i) ? 1 : 1 - map.treeCover[i]!);
    }
    this.state = { people: [], dead: [], ship: null, camp: null, parties: [], farming: null, births: 0, known: new Uint8Array(map.count), bestFarm: 0, scoutsRestUntil: 0, log: [], told: [] };
  }

  /** Go on from a state saved earlier (a copy of `state`). */
  restore(state: SettlingState): void {
    this.state = state;
    this.byId.clear();
    for (const p of state.people) this.byId.set(p.id, p);
  }

  /** Live through the week the seasons have just simulated. */
  step(): void {
    const { season, state } = this;
    this.whole = false;
    this.week = season.year * WEEKS_PER_YEAR + season.shownWeek;
    if (this.week < this.arrivalWeek || (this.week > this.arrivalWeek && !state.people.length)) return;
    if (state.farming) {
      const k = (STEP_WEEKS as readonly number[]).indexOf(season.shownWeek);
      if (k >= 0) this.farms.step(this.community(state.farming), k, season.year);
      return;
    }
    if (state.camp && season.shownWeek === FARMS_WEEK && this.week - state.camp.since > 20) {
      this.foundFarms(state.camp);
      return;
    }
    const rng = this.rng.fork(`week ${this.week}`);
    this.travel.setSeason(season);
    // There are no roads yet, whatever the map showed last.
    this.travel.setRoads(null);
    if (this.week === this.arrivalWeek) this.arrive(rng.fork('ship'));
    else if (state.ship && !state.ship.ashore) this.sailAlong();
    else if (state.camp) this.campWeek(state.camp, rng);
    this.wildlife.refreshTaken();
  }

  /** The people of the ship and the camp; none once they live on farms. */
  get settlers(): readonly Settler[] {
    return this.state.farming ? [] : (this.state.people as Settler[]);
  }

  /** Whether the years go by without the weeks: they live on farms, or nobody is left. */
  get settled(): boolean {
    return this.state.farming !== null || (this.week > this.arrivalWeek && !this.state.people.length);
  }

  /** The week of the year, or null when the years go by without their weeks. */
  get weekOfYear(): number | null {
    return this.whole ? null : this.week % WEEKS_PER_YEAR;
  }

  /** Live through the rest of a year after the given week, without the seasons; only once they are settled. */
  restOfYear(year: number, afterWeek: number): void {
    const { farming } = this.state;
    STEP_WEEKS.forEach((w, k) => {
      if (w <= afterWeek) return;
      this.week = year * WEEKS_PER_YEAR + w;
      if (farming) this.farms.step(this.community(farming), k, year);
    });
    this.week = (year + 1) * WEEKS_PER_YEAR;
    this.whole = true;
  }

  /** Named fjords and sounds; none before people live here for good. */
  get waters(): readonly NamedWater[] {
    return this.state.farming ? this.farms.trade.names.waters : [];
  }

  private get farms(): Farms {
    return (this.farmsCache ??= new Farms(this.map, this.tileKm, this.land, this.season, this.resources, this.travel, this.rng.fork('farms'), this.p, this.options.squareKm));
  }

  private community(farming: FarmingState): Community {
    const { people, known } = this.state;
    return { people, byId: this.byId, known, farming, now: this.week, tell: (kind, text, tile) => this.tell(kind, text, tile) };
  }

  /** The camp breaks up. */
  private foundFarms(camp: Camp): void {
    const { state } = this;
    const { stores } = camp;
    state.parties = [];
    state.camp = null;
    state.farming = this.farms.begin();
    this.restore({ ...state, people: state.people.map(asFarmer) });
    const c = this.community(this.state.farming!);
    this.farms.leaveCamp(c, this.season.year, camp.tile, stores.provisions + stores.dried + stores.fresh, camp.herd);
    this.farms.step(c, 0, this.season.year);
  }

  /** The week they have come to, counted from the start of year 0. */
  get now(): number {
    return this.week;
  }

  /** People's age in years this week. */
  age(p: Person): number {
    return ageOf(p, this.week);
  }

  /** Food in store, in days for everybody at full rations. */
  foodDays(): number {
    const c = this.state.camp;
    if (!c || !this.state.people.length) return 0;
    return (c.stores.provisions + c.stores.dried + c.stores.fresh) / this.dailyNeed();
  }

  // ---- The ship --------------------------------------------------------------

  /** A good first camp: a sheltered landing with fresh water, and good land for a farm close by. */
  private landingSites(): Float32Array {
    const { map, land } = this;
    const out = new Float32Array(map.count);
    const rings = Math.max(1, Math.round(3 / this.tileKm));
    for (let i = 0; i < map.count; i++) {
      const landing = land.value.landing[i]!;
      if (landing < 0.2) continue;
      let farm = 0;
      forEachWithin(map, i, rings, (j, dist) => {
        farm = Math.max(farm, land.value.farm[j]! * (1 - 0.1 * dist * this.tileKm));
      });
      out[i] = Math.sqrt(landing * farm);
    }
    return out;
  }

  private arrive(rng: Rng): void {
    const { map, state } = this;
    // They come from anywhere: the open sea at the edge of the map furthest in some direction.
    const a = rng.range(0, 2 * Math.PI);
    const size = sizeForWidth(this.tileKm);
    let tile = -1;
    let far = -Infinity;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== OCEAN || !map.isEdge(i) || this.travel.iceShare(i) > 0.1) continue;
      const at = hexToPixel(map.q[i]!, map.r[i]!, size);
      const along = at.x * Math.sin(a) - at.y * Math.cos(a);
      if (along > far) [tile, far] = [i, along];
    }
    if (tile < 0) return;
    this.restore({ ...state, people: shipload(rng, this.week, tile).map((p) => asSettler(p, rng, 'sail')), ship: { tile, trail: [tile], days: 0, ashore: false } });
    // The week ends as they reach the first coast.
    const ship = this.state.ship!;
    const reach = this.travel.reach('ship', tile);
    const coast = this.unseenCoast(reach);
    if (coast >= 0) this.sailTo(ship, reach, coast);
    ship.days = 0;
    this.moveAll(ship.tile, 'sail');
    this.tell('news', `A ship with ${this.state.people.length} people sights the island.`, ship.tile);
  }

  /** A week along the coast, looking for a place to land. */
  private sailAlong(): void {
    const { travel, state } = this;
    const ship = state.ship!;
    let left = 7;
    while (left > 0.05) {
      let reach = travel.reach('ship', ship.tile, 1);
      let goal = this.bestKnownSite(reach);
      const choosy = CHOOSY - LESS_CHOOSY_PER_DAY * ship.days;
      if (goal < 0 || this.judged[goal]! < choosy) {
        // Nothing good enough near by: is there further back?
        goal = -1;
        if (ship.days > 5) {
          const far = travel.reach('ship', ship.tile);
          const back = this.bestKnownSite(far);
          if (back >= 0 && (this.judged[back]! >= choosy || ship.days >= LONGEST_SEARCH_DAYS)) [goal, reach] = [back, far];
        }
      }
      if (goal >= 0) {
        const days = reach.days[goal]!;
        if (days <= left || days > 6.5) {
          this.sailTo(ship, reach, goal);
          this.landAt(goal);
          return;
        }
        // Not there before the week is over: go on next week.
        this.wait(ship, left);
        return;
      }
      goal = this.unseenCoast(reach);
      if (goal < 0) {
        // Head for the coast from out at sea, or for the next unseen stretch.
        reach = travel.reach('ship', ship.tile);
        goal = this.unseenCoast(reach);
        if (goal < 0) {
          // All seen, or shut in by ice: take the best there is, or wait.
          const best = this.bestKnownSite(reach);
          if (best >= 0) {
            this.sailTo(ship, reach, best);
            this.landAt(best);
          } else this.wait(ship, left);
          return;
        }
      }
      left -= Math.max(0.05, this.sailTo(ship, reach, goal));
    }
    this.moveAll(ship.tile, 'sail');
    this.eatAboard();
  }

  private wait(ship: Ship, days: number): void {
    ship.days += days;
    this.moveAll(ship.tile, 'sail');
    this.eatAboard();
  }

  /** The provisions counted are what is left on arrival at the island plus the weeks along the coast, so nobody goes hungry aboard. */
  private eatAboard(): void {
    for (const p of this.settlers) p.reserve = Math.min(1, p.reserve + 0.01);
  }

  /** Sail there, looking at the coast on the way; returns the days it took. */
  private sailTo(ship: Ship, reach: Reach, goal: number): number {
    const days = reach.days[goal]!;
    for (const { tile } of this.travel.route(reach, goal)) {
      if (tile !== ship.tile) ship.trail.push(tile);
      this.see(this.state.known, tile, SEE_FROM_SEA_KM);
    }
    ship.tile = goal;
    ship.days += days;
    return days;
  }

  /** The best landing place seen so far that can be reached by ship, by their own judgement; -1 if none. */
  private bestKnownSite(reach: Reach): number {
    let best = -1;
    for (let i = 0; i < this.map.count; i++) {
      if (this.judged[i]! <= 0 || !this.state.known[i] || reach.days[i] === Infinity || reach.state[i]! >= this.map.count) continue;
      if (best < 0 || this.judged[i]! > this.judged[best]!) best = i;
    }
    return best;
  }

  /** The water next to unseen coast that gives most new coast for the time; -1 if there is none in reach. */
  private unseenCoast(reach: Reach): number {
    const { map } = this;
    const rings = Math.max(1, Math.round(JUDGE_KM / this.tileKm));
    let best = -1;
    let most = 0;
    for (let i = 0; i < map.count; i++) {
      const days = reach.days[i]!;
      if (days === Infinity || days <= 0 || map.waterBody[i] !== OCEAN || this.offshore[i]! > JUDGE_KM) continue;
      let unseen = 0;
      forEachWithin(map, i, rings, (j) => {
        if (!this.state.known[j] && map.waterBody[j] === DRY) unseen++;
      });
      const worth = unseen / (days + 0.1);
      if (worth > most) [best, most] = [i, worth];
    }
    return best;
  }

  private landAt(tile: number): void {
    const { state } = this;
    const ship = state.ship!;
    const boats = state.camp ? state.camp.boats : SHIPS_BOATS;
    ship.ashore = true;
    ship.tile = tile;
    this.moveAll(tile, 'camp');
    state.camp = {
      tile,
      since: this.week,
      stores: { provisions: this.provisionDays * this.dailyNeed(), dried: 0, fresh: 0 },
      wood: 0,
      herd: this.season.shownWeek > HAY_WEEKS[0] ? LATE_HERD : SHIP_HERD,
      hay: this.season.shownWeek > HAY_WEEKS[0] ? LATE_HERD * HAY_PER_COW_T : 0,
      huts: 0,
      boats,
      boatWork: 0,
      ration: 1,
      caught: {},
    };
    this.see(state.known, tile, SEE_ON_FOOT_KM[1]);
    for (let i = 0; i < this.map.count; i++) if (state.known[i]) state.bestFarm = Math.max(state.bestFarm, this.land.value.farm[i]!);
    const days = Math.max(1, Math.round(ship.days));
    this.tell('good', `They land after ${days === 1 ? 'a day' : `${days} days`} along the coast, and put up tents.`, tile);
  }

  // ---- A week in the camp ----------------------------------------------------

  private campWeek(camp: Camp, rng: Rng): void {
    const { state, season } = this;
    const t = season.temperature[camp.tile]!;
    const storm = this.storminess(camp.tile);
    for (const kind of Object.keys(camp.caught)) delete camp.caught[kind as FoodSource];

    const away = this.scoutsTravel(camp, storm, rng.fork('scouts'));
    if (this.moveCamp(camp, away.size > 0)) return;
    this.work(camp, away, storm, rng.fork('work'));
    this.keepAnimals(camp);
    const cold = this.keepWarm(camp, t);
    this.eat(camp, cold);
    this.keepStores(camp, t);
    this.fallIllAndDie(camp, cold, rng.fork('health'));
    this.haveChildren(rng.fork('births'));

    if (!state.people.length) this.tell('bad', 'Nobody is left. The island is empty again.', camp.tile);
    else if (season.shownWeek === 0) {
      const n = state.dead.filter((d) => d.week > this.week - WEEKS_PER_YEAR).length;
      this.tell('news', `New year: ${state.people.length} people, ${n === 0 ? 'nobody died' : `${n} died`} last year. Food for ${Math.round(this.foodDays())} days.`, camp.tile);
    }
  }

  /** Milk in summer; in autumn they slaughter the animals they have no hay for. */
  private keepAnimals(camp: Camp): void {
    const week = this.season.shownWeek;
    const [from, to] = MILK_WEEKS;
    if (week >= from && week <= to) camp.stores.fresh += (camp.herd * COW_MCAL) / (to - from + 1);
    if (week !== SLAUGHTER_WEEK) return;
    const kept = Math.min(camp.herd, camp.hay / HAY_PER_COW_T);
    camp.stores.dried += (camp.herd - kept) * SLAUGHTER_MCAL;
    if (kept < camp.herd - 0.5) this.tell('news', `There is hay for ${Math.round(kept)} of ${Math.round(camp.herd)} cows; they slaughter the rest.`, camp.tile);
    camp.herd = kept;
    camp.hay = 0;
  }

  private haveChildren(rng: Rng): void {
    const { state } = this;
    for (const p of [...this.settlers]) {
      const chance = yearlyBirths(p, this.week) / WEEKS_PER_YEAR;
      if (rng.next() >= chance || p.reserve < 0.6) continue;
      const id = Math.max(...state.people.map((q) => q.id), ...state.dead.map((d) => d.person.id)) + 1;
      const child: Settler = { ...asSettler(newborn(p, id, this.week, rng), rng, 'child'), reserve: 1 };
      state.people.push(child);
      this.byId.set(id, child);
      state.births++;
      this.tell('good', `${capital(this.who(p))} has a ${child.sex === 'm' ? 'son' : 'daughter'}.`, p.tile);
    }
  }

  /** 0–1: how rough the weather is: wet weeks, and winter. */
  private storminess(tile: number): number {
    const { season, map } = this;
    const wet = (season.precipitation[tile]! * WEEKS_PER_YEAR) / Math.max(1, map.precipitation[tile]!);
    const winter = (1 + Math.cos((2 * Math.PI * (season.shownWeek - 3)) / WEEKS_PER_YEAR)) / 2;
    return clamp01(0.6 * smoothstep(0.7, 2, wet) + 0.4 * winter);
  }

  /** Move the camp in the first summer if they have found a much better place; true if they moved. */
  private moveCamp(camp: Camp, scoutsAway: boolean): boolean {
    const { state } = this;
    if (this.season.shownWeek > LAST_MOVE_WEEK || this.week - camp.since > 30 || camp.huts > 5 || scoutsAway || !state.ship) return false;
    let better = false;
    for (let i = 0; i < this.map.count && !better; i++) better = state.known[i] === 1 && this.judged[i]! > this.judged[camp.tile]! + WORTH_MOVING;
    if (!better) return false;
    const reach = this.travel.reach('ship', camp.tile, 3);
    const best = this.bestKnownSite(reach);
    if (best < 0 || this.judged[best]! <= this.judged[camp.tile]! + WORTH_MOVING) return false;
    this.sailTo(state.ship, reach, best);
    camp.tile = best;
    camp.huts = 0;
    camp.wood = 0;
    this.moveAll(best, 'sail');
    this.see(state.known, best, SEE_ON_FOOT_KM[1]);
    this.eat(camp, 0);
    this.tell('news', 'They move the camp to a better place they have found.', best);
    return true;
  }

  /** What the camp is short of decides the work; everyone takes what they are best at. */
  private work(camp: Camp, away: ReadonlySet<number>, storm: number, rng: Rng): void {
    const { state, season, map, travel } = this;
    const week = season.shownWeek;
    const home = this.settlers.filter((p) => !away.has(p.id));
    const hours = Math.min(LONGEST_WORKDAY_H, travel.hoursPerDay('foot') + 1);
    const chunkH = hours * DAYS_PER_CHUNK;

    // Who can work, and who minds the small children.
    const free = new Map<number, number>();
    const doing = new Map<number, Partial<Record<Task, number>>>();
    const nursing = new Set(state.people.filter((p) => this.age(p) < 2).map((p) => p.mother));
    for (const p of home) {
      p.tile = camp.tile;
      const age = this.age(p);
      p.task = age < HELPER_AGE ? 'child' : p.sick > 0 ? 'sick' : 'camp';
      if (p.task === 'camp') free.set(p.id, 2);
    }
    const assign = (p: Settler, task: Task) => {
      free.set(p.id, free.get(p.id)! - 1);
      const d = doing.get(p.id) ?? {};
      d[task] = (d[task] ?? 0) + 1;
      doing.set(p.id, d);
      if (p.task === 'camp' || d[task]! > 1) p.task = task;
    };
    const pick = (score: (p: Settler) => number): Settler | null => {
      let best: Settler | null = null;
      let most = 0;
      for (const p of home) {
        if (!(free.get(p.id)! > 0)) continue;
        const s = score(p);
        if (s > most) [best, most] = [p, s];
      }
      return best;
    };
    const grown = (p: Person) => this.age(p) >= ADULT_AGE;
    let small = home.filter((p) => this.age(p) < SMALL_CHILD_AGE).length;
    while (small > 0) {
      const minder = pick((p) => (nursing.has(p.id) ? 3 : this.age(p) > 60 ? 2 : p.sex === 'f' && grown(p) ? 1 : 0.1 * (this.age(p) > 11 ? 1 : 0)));
      if (!minder) break;
      assign(minder, 'care');
      if (free.get(minder.id)! > 0) assign(minder, 'care');
      small -= 4;
    }

    // What there is to eat out there.
    const onFoot = travel.reach('foot', camp.tile, 0.45);
    const byBoat = camp.boats > 0 ? travel.reach('boat', camp.tile, 0.45) : null;
    const options = foodOptions({
      map,
      wildlife: this.wildlife,
      travel,
      season,
      known: state.known,
      onFoot,
      byBoat,
      hours,
      seaDays: 1 - 0.8 * storm * (1 - 0.4 * this.land.shelter[camp.tile]!),
      huntDays: 1 - 0.4 * storm,
      skill: NEWCOMERS + (1 - NEWCOMERS) * Math.min(1, (this.week - camp.since) / LEARNING_WEEKS),
    });
    const usedBoats = state.parties.filter((q) => q.mode === 'boat').length;
    let seats = Math.max(0, camp.boats - usedBoats) * CREW * 2;

    const people = state.people.length;
    const need = this.dailyNeed();
    const toWinter = clamp01((week - SPRING_WEEK) / (WINTER_WEEK - SPRING_WEEK));
    const afterWinter = week <= SPRING_WEEK ? (SPRING_WEEK - week) / (SPRING_WEEK + WEEKS_PER_YEAR - WINTER_WEEK) : 0;
    const winterStock = Math.max(week >= WINTER_WEEK ? 1 - (week - WINTER_WEEK) / (SPRING_WEEK + WEEKS_PER_YEAR - WINTER_WEEK) : toWinter, afterWinter);
    const foodWanted = SPRING_DAYS + (WINTER_DAYS - SPRING_DAYS) * winterStock;
    const woodWeek = (7 * people * this.woodNeedKg(season.temperature[camp.tile]!)) / 1000;
    const woodWanted = woodWeek + 7 * people * 0.007 * (1 + 7 * winterStock);
    const trees = this.treesNear(camp.tile);

    let food = this.foodDays();
    let wood = camp.wood;
    let huts = camp.huts;
    const haymaking = week >= HAY_WEEKS[0] && week <= HAY_WEEKS[1];
    const hayWanted = Math.min(camp.herd * HAY_PER_COW_T, this.land.hayNearT[camp.tile]!);
    const winterNear = smoothstep(22, 38, week) + (week < SPRING_WEEK ? 1 : 0);
    const catches: { p: Settler; o: FoodOption; hours: number }[] = [];
    let scouts = state.parties.length;

    for (let k = 0; k < 2 * home.length; k++) {
      // Shortages, each weighed against the others: above 1 is urgent.
      const wants: [string, number][] = [
        ['food', (food < 14 ? 2 - food / 14 : 0) + (food < foodWanted ? 0.15 : 0) + clamp01((foodWanted - food) / foodWanted) * (0.6 + 0.4 * winterNear)],
        ['wood', trees > 0.02 ? (wood < woodWeek ? 1.6 : clamp01((woodWanted - wood) / woodWanted) * 0.8) : 0],
        ['build', trees > 0.02 && huts < people ? 0.35 + winterNear * Math.max(0.35, 1 - huts / people) : 0],
        ['scout', scouts < 2 && this.week >= state.scoutsRestUntil && week >= SPRING_WEEK && week < 38 && food > 20 ? 0.62 - 0.25 * scouts : 0],
        ['hay', haymaking && camp.hay < hayWanted ? 0.4 + 0.8 * (1 - camp.hay / hayWanted) : 0],
        ['craft', camp.boats * PEOPLE_PER_BOAT < people ? 0.2 : 0.1],
      ];
      wants.sort((a, b) => b[1] - a[1]);
      let done = false;
      for (const [what, urgency] of wants) {
        if (urgency <= 0) break;
        if (what === 'food') {
          // Each would do best at something; those whose best is worth most against other work go first.
          let who: Settler | null = null;
          let at: FoodOption | null = null;
          let most = 0;
          for (const q of home) {
            if (!(free.get(q.id)! > 0)) continue;
            for (const o of options) {
              if ((o.boat && seats <= 0) || !this.canGo(q, o, nursing.has(q.id))) continue;
              const worth = (o.net * this.foodPower(q, o)) / (0.3 + this.strength(q));
              if (worth > most) [who, at, most] = [q, o, worth];
            }
          }
          if (!who || !at) continue;
          const [p, o] = [who, at];
          const task: Task = o.source === 'game' || o.source === 'seal' ? 'hunt' : o.source === 'plants' || o.source === 'eggs' ? 'gather' : o.source === 'shellfish' ? 'shore' : 'fish';
          const effort = this.foodPower(p, o) * chunkH * (1 - PRESERVING);
          catches.push({ p, o, hours: (effort * o.net) / o.kcalHour });
          food += (o.net * effort) / 1000 / need;
          if (o.boat) seats--;
          assign(p, task);
          if (task === 'hunt' || task === 'fish') this.practise(p, task);
          if (p.task === task) p.tile = o.tile;
          done = true;
        } else if (what === 'scout') {
          done = this.sendScouts(camp, free, nursing, rng.fork(`scouts ${k}`));
          scouts = done ? scouts + 1 : 9;
          if (done) for (const id of state.parties.at(-1)!.members) free.set(id, 0);
        } else {
          const p = pick((q) => (what === 'craft' && !grown(q) ? 0 : this.strength(q) * (0.5 + 0.5 * q.skill.craft) * (nursing.has(q.id) ? 0.5 : 1)));
          if (!p) continue;
          const power = this.strength(p) * p.skill.craft;
          if (what === 'wood') {
            // Wood gets further away in open country.
            wood += WOOD_T_HOUR * chunkH * this.strength(p) * Math.min(1, 0.25 + 2 * trees);
          } else if (what === 'hay') camp.hay += (this.strength(p) * p.skill.farm * DAYS_PER_CHUNK) / HAY_DAYS;
          else if (what === 'build') huts = Math.min(people, huts + (power * DAYS_PER_CHUNK * (hours / LONGEST_WORKDAY_H)) / HUT_DAYS);
          else if (camp.boats * PEOPLE_PER_BOAT < people) camp.boatWork += power * DAYS_PER_CHUNK;
          else {
            // Nothing pressing: mending, carving, spinning.
            free.set(p.id, 0);
            done = true;
            break;
          }
          assign(p, what as Task);
          this.practise(p, what === 'hay' ? 'farm' : 'craft');
          done = true;
        }
        if (done) break;
      }
      if (!done) break;
    }

    // Now see how it went.
    const luck = rng.fork('luck');
    const kills = new Map<SpeciesId, number>();
    for (const { p, o, hours: h } of catches) {
      const c = takeFood(o, h, this.wildlife, week, luck.next);
      camp.stores.fresh += c.mcal;
      camp.caught[o.source] = (camp.caught[o.source] ?? 0) + c.mcal;
      for (const kill of c.kills) {
        kills.set(kill.id, (kills.get(kill.id) ?? 0) + kill.count);
        if (kill.id !== 'seal') this.once(`first ${kill.id}`, 'good', `${capital(this.who(p))} brings home the first ${SINGULAR[kill.id] ?? SPECIES_BY_ID[kill.id].name}.`, o.tile);
      }
    }
    camp.wood = wood;
    if (huts >= people && camp.huts < people) this.once('huts', 'good', 'There is room for everybody in huts of timber and turf.', camp.tile);
    camp.huts = huts;
    if (camp.boatWork >= BOAT_DAYS) {
      camp.boatWork -= BOAT_DAYS;
      camp.boats++;
      this.tell('good', `A new rowing boat is ready; now they have ${camp.boats}.`, camp.tile);
    }
    this.accidents(catches, doing, camp, storm, rng.fork('accidents'));
  }

  private strength(p: Settler): number {
    const sex = p.sex === 'f' && this.age(p) >= ADULT_AGE ? 0.75 : 1;
    return workShare(this.age(p)) * sex * this.vigour(p);
  }

  /** Hungry people get less done. */
  private vigour(p: Settler): number {
    return 0.35 + 0.65 * smoothstep(0.2, 0.8, p.reserve);
  }

  /** How much of a skilled adult's catch a person makes at a kind of food. */
  private foodPower(p: Settler, o: FoodOption): number {
    const age = this.age(p);
    const share = workShare(age) * this.vigour(p);
    switch (o.source) {
      case 'sea':
      case 'lake':
      case 'salmon':
        return share * p.skill.fish * (o.boat && p.sex === 'f' ? 0.85 : 1);
      case 'game':
      case 'seal':
        return share * p.skill.hunt * (p.sex === 'f' ? 0.8 : 1);
      default:
        // Light work, that children do well too.
        return Math.min(1, 1.6 * share);
    }
  }

  /** Whether a person can do this: the sea and the hunt are not for children, the old and nursing mothers. */
  private canGo(p: Person, o: FoodOption, nursing: boolean): boolean {
    const risky = o.boat || o.source === 'game' || o.source === 'seal' || o.hoursAway > 1.5;
    const age = this.age(p);
    return !risky || (age >= 14 && age <= 68 && !nursing);
  }

  /** People get better at what they do, slowly. */
  private practise(p: Settler, skill: Skill): void {
    p.skill[skill] = Math.min(1.5, p.skill[skill] + 0.001);
  }

  private treesNear(tile: number): number {
    let sum = 0;
    let n = 0;
    forEachWithin(this.map, tile, 1, (j) => {
      if (this.map.isWater(j)) return;
      sum += this.map.treeCover[j]!;
      n++;
    });
    return n ? sum / n : 0;
  }

  // ---- Exploring --------------------------------------------------------------

  /** Two people, or a loner, set out to where there is most unknown land for the time. */
  private sendScouts(camp: Camp, free: Map<number, number>, nursing: ReadonlySet<number>, rng: Rng): boolean {
    const { state, map, travel } = this;
    const able = this.settlers
      .filter((p) => free.get(p.id) === 2 && !nursing.has(p.id) && this.age(p) >= ADULT_AGE && this.age(p) < 55 && p.reserve > 0.6)
      .sort((a, b) => b.bold + 0.3 * b.skill.hunt - (a.bold + 0.3 * a.skill.hunt));
    if (able.length < 6) return false;
    const members = able[0]!.solitary > 0.75 ? [able[0]!] : able.slice(0, 2);
    const mode: TravelMode = camp.boats > 1 && members.length > 1 && !state.parties.some((q) => q.mode === 'boat') && rng.next() < 0.4 ? 'boat' : 'foot';
    const reach = travel.reach(mode, camp.tile, 5);
    const near: number[] = [];
    for (let i = 0; i < map.count; i++) if (reach.days[i]! >= 0.5 && reach.days[i]! < Infinity && !map.isWater(i)) near.push(i);
    const every = Math.max(1, Math.round(4 / this.tileKm));
    const rings = Math.max(1, Math.round(SEE_ON_FOOT_KM[0] / this.tileKm));
    let goal = -1;
    let most = 0;
    for (let k = 0; k < 120 && near.length; k++) {
      const i = near[rng.int(0, near.length - 1)]!;
      // New land along the way, for the time out and back.
      let unseen = 0;
      const way = travel.route(reach, i);
      for (let s = way.length - 1; s >= 0; s -= every) {
        forEachWithin(map, way[s]!.tile, rings, (j) => {
          if (!state.known[j] && map.waterBody[j] === DRY) unseen++;
        });
      }
      const km2 = unseen * this.land.tileKm2;
      const worth = km2 / (1.5 + 2 * reach.days[i]!);
      if (km2 >= WORTH_EXPLORING_KM2 && worth > most) [goal, most] = [i, worth];
    }
    if (goal < 0) {
      state.scoutsRestUntil = this.week + SCOUTS_REST_WEEKS;
      return false;
    }
    const route = travel.route(reach, goal).map((s) => s.tile);
    state.parties.push({ members: members.map((p) => p.id), mode, route, at: route.map((i) => reach.days[i]!), days: 0 });
    for (const p of members) p.task = 'scout';
    this.once('scouts', 'news', `${this.whoAll(members)} set${members.length > 1 ? '' : 's'} out to explore the land.`, camp.tile);
    this.walkOn(state.parties.at(-1)!, 7);
    return true;
  }

  /** Move a party on; true once it is back in the camp. */
  private walkOn(party: Party, days: number): boolean {
    party.days += days;
    const far = party.at.at(-1)!;
    const back = 2 * far;
    // Out along the route, then the same way home.
    const d = party.days >= back ? 0 : party.days <= far ? party.days : back - party.days;
    let k = 0;
    while (k + 1 < party.at.length && party.at[k + 1]! <= d) k++;
    for (const id of party.members) this.byId.get(id)!.tile = party.route[k]!;
    return party.days >= back;
  }

  /** The scouts who have been out for a week or more; what they have seen is known once they are back. Returns who is still away. */
  private scoutsTravel(camp: Camp, storm: number, rng: Rng): Set<number> {
    const { state } = this;
    const away = new Set<number>();
    const winter = 1 - smoothstep(-5, 5, this.season.temperature[camp.tile]!);
    for (const party of state.parties) {
      // Falls, rivers, cold: more dangerous alone.
      const risk = 0.0015 * (1 + 3 * winter + (party.mode === 'boat' ? 2 * storm : 0)) * (party.members.length === 1 ? 2 : 1);
      if (rng.next() < risk) {
        const lost = party.members.map((id) => this.byId.get(id)!);
        for (const p of lost) this.die(p, 'lost while exploring', false);
        this.tell('death', `${this.whoAll(lost)} never come${lost.length > 1 ? '' : 's'} back from exploring.`, camp.tile);
        party.members = [];
        continue;
      }
      if (party.days < 2 * party.at.at(-1)!) {
        if (!this.walkOn(party, 7)) {
          for (const id of party.members) away.add(id);
          continue;
        }
      }
      this.tellOfTheLand(camp, party);
      party.members = [];
    }
    state.parties = state.parties.filter((q) => q.members.length);
    return away;
  }

  private tellOfTheLand(camp: Camp, party: Party): void {
    const { state, map, land } = this;
    let fresh = 0;
    let best = -1;
    const seen = new Uint8Array(map.count);
    for (const i of party.route) this.see(seen, i, this.sight[i]!);
    for (let i = 0; i < map.count; i++) {
      if (!seen[i] || state.known[i]) continue;
      state.known[i] = 1;
      if (map.waterBody[i] !== DRY) continue;
      fresh++;
      if (best < 0 || land.value.farm[i]! > land.value.farm[best]!) best = i;
    }
    for (const id of party.members) this.byId.get(id)!.tile = camp.tile;
    const who = this.whoAll(party.members.map((id) => this.byId.get(id)!));
    const km2 = Math.round((fresh * land.tileKm2) / 10) * 10;
    const better = best >= 0 && land.value.farm[best]! > state.bestFarm + 0.03;
    if (better) state.bestFarm = land.value.farm[best]!;
    if (km2 < 250 && !better) return;
    this.tell(better ? 'good' : 'news', `${who} ${party.members.length > 1 ? 'have' : 'has'} seen ${km2} km² of new land${better ? ', and the best ground for a farm so far' : ''}.`, better ? best : party.route.at(-1)!);
  }

  private see(known: Uint8Array, tile: number, km: number): void {
    forEachWithin(this.map, tile, Math.max(1, Math.round(km / this.tileKm)), (j, dist) => {
      if (dist * this.tileKm <= km + 0.01) known[j] = 1;
    });
  }

  // ---- Food, warmth, health ---------------------------------------------------

  /** What everybody together needs in a day (Mcal). */
  dailyNeed(): number {
    let sum = 0;
    for (const p of this.state.people) sum += needKcal(p.sex, this.age(p));
    return sum / 1000;
  }

  private woodNeedKg(t: number): number {
    return COOKING_KG + WARMING_KG * Math.max(0, 10 - t);
  }

  /** Burn the week's wood; returns how much people freeze (0–1). */
  private keepWarm(camp: Camp, t: number): number {
    const people = this.state.people.length;
    const need = (7 * people * this.woodNeedKg(t)) / 1000;
    const burnt = Math.min(camp.wood, need);
    camp.wood -= burnt;
    const housed = people ? Math.min(1, camp.huts / people) : 1;
    const warmth = 0.25 + 0.5 * housed + 0.25 * (need > 0 ? burnt / need : 1);
    return clamp01((8 - t) / 22) * (1 - warmth);
  }

  private eat(camp: Camp, cold: number): void {
    const { state } = this;
    if (!state.people.length) return;
    // With little left they tighten their belts early, unless enough comes in from day to day.
    const days = this.foodDays();
    const daily = camp.stores.fresh / (7 * this.dailyNeed());
    const ration = Math.max(days < 7 ? 0.65 : days < 21 ? 0.8 : 1, Math.min(1, daily));
    if (ration < 0.7 && camp.ration >= 0.7) this.tell('bad', `Food is running out: only ${Math.round(days)} days left. Everybody goes hungry.`, camp.tile);
    camp.ration = ration;
    let wanted = 0;
    const needs = this.settlers.map((p) => {
      const n = (7 * needKcal(p.sex, this.age(p)) * (1 + 0.25 * cold) * (0.65 + 0.35 * p.reserve)) / 1000;
      // Thin people eat more when there is plenty.
      const extra = ration === 1 ? 0.35 * n * (1 - p.reserve) : 0;
      wanted += n * ration + extra;
      return { p, n, ask: n * ration + extra };
    });
    const { stores } = camp;
    const got = Math.min(1, (stores.fresh + stores.dried + stores.provisions) / wanted);
    let eaten = wanted * got;
    for (const kind of ['fresh', 'dried', 'provisions'] as const) {
      const e = Math.min(stores[kind], eaten);
      stores[kind] -= e;
      eaten -= e;
    }
    for (const { p, n, ask } of needs) {
      const body = (BODY_MCAL * needKcal(p.sex, this.age(p))) / 3000;
      const balance = ask * got - n;
      p.reserve = Math.min(1, p.reserve + (balance * (balance > 0 ? 0.8 : 1)) / body);
    }
  }

  /** Dry what is left of the fresh food; some of the stores spoils. */
  private keepStores(camp: Camp, t: number): void {
    const { stores } = camp;
    const wet = smoothstep(1, 2.2, (this.season.precipitation[camp.tile]! * WEEKS_PER_YEAR) / Math.max(1, this.map.precipitation[camp.tile]!));
    // Best dried in cool weather; in warm or wet weeks flies and mould get their share.
    const lost = 0.1 + 0.2 * smoothstep(12, 20, t) + 0.1 * wet;
    stores.dried = stores.dried * 0.995 + stores.fresh * (1 - lost);
    stores.fresh = 0;
    stores.provisions *= 0.997;
  }

  private fallIllAndDie(camp: Camp, cold: number, rng: Rng): void {
    const { state } = this;
    let hungry = 0;
    for (const p of [...this.settlers]) {
      const hunger = 1 - smoothstep(0.3, 0.85, p.reserve);
      if (p.reserve < 0.6) hungry++;
      const illness = rng.next();
      const fate = rng.next();
      if (p.reserve < DEADLY_RESERVE) {
        const k = 1 - Math.max(0, p.reserve) / DEADLY_RESERVE;
        if (p.reserve <= 0.02 || fate < 0.6 * k * k) {
          this.die(p, 'hunger');
          continue;
        }
      }
      const age = this.age(p);
      const frail = age < SMALL_CHILD_AGE || age > 55 ? 2.5 : 1;
      const risk =
        (yearlyDeathRisk(age) / WEEKS_PER_YEAR) * (1 + 3 * cold + 2 * hunger) +
        (p.sick > 0 ? FATAL * frail * (1 + FATAL_COLD * cold + FATAL_HUNGER * hunger) : 0);
      if (fate > 1 - risk) {
        this.die(p, p.sick > 0 ? 'illness' : age > 65 ? 'old age' : 'a sudden illness');
        continue;
      }
      if (p.sick > 0) p.sick--;
      else if (illness < ILL * (1 + ILL_COLD * cold + ILL_HUNGER * hunger)) p.sick = 1 + Math.floor(3 * rng.next());
    }
    if (hungry * 3 > state.people.length) this.once(`hungry ${this.season.year}`, 'bad', `${hungry} people are weak from hunger.`, camp.tile);
  }

  /** Boats that go down, hunters gored, trees that fall the wrong way. */
  private accidents(catches: { p: Person; o: FoodOption }[], doing: ReadonlyMap<number, Partial<Record<Task, number>>>, camp: Camp, storm: number, rng: Rng): void {
    const crew: Person[] = [];
    for (const { p, o } of catches) if (o.boat && !crew.includes(p)) crew.push(p);
    for (let k = 0; k < crew.length; k += CREW) {
      const boat = crew.slice(k, k + CREW);
      if (rng.next() > SINKING * (1 + 4 * storm)) continue;
      const lost = boat.filter(() => rng.next() < 0.6);
      for (const p of lost) this.die(p, 'drowned', false);
      camp.boats = Math.max(0, camp.boats - 1);
      if (lost.length) this.tell('death', `A boat goes down at sea. ${this.whoAll(lost)} drown${lost.length > 1 ? '' : 's'}.`, catches.find((c) => c.p === boat[0])!.o.tile);
      else this.tell('bad', 'A boat is wrecked, but the crew gets ashore.', camp.tile);
    }
    for (const [id, d] of doing) {
      const p = this.byId.get(id);
      if (!p) continue;
      const r = rng.next();
      if (d.hunt && r < 0.00025) this.die(p, 'killed while hunting');
      else if (d.wood && r < 0.0002) this.die(p, 'killed by a falling tree');
    }
  }

  private die(p: Person, cause: string, tell = true): void {
    const { state } = this;
    state.people = state.people.filter((q) => q !== p);
    this.byId.delete(p.id);
    state.dead.push({ person: p, week: this.week, cause });
    for (const q of state.people) if (q.partner === p.id) q.partner = -1;
    if (!tell) return;
    this.tell('death', `${capital(this.who(p))} ${cause.startsWith('killed') ? `is ${cause}` : `dies of ${cause}`}.`, p.tile);
  }

  private who(p: Person): string {
    return describe(p, this.week);
  }

  /** Several people, at the start of a sentence. */
  private whoAll(people: readonly Person[]): string {
    const all = people.map((p) => this.who(p));
    return capital(all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`);
  }

  private moveAll(tile: number, task: Task): void {
    for (const p of this.settlers) {
      p.tile = tile;
      p.task = task;
    }
  }

  private tell(kind: EventKind, text: string, tile: number): void {
    const { log } = this.state;
    log.push({ week: this.week, kind, text, tile });
    if (log.length > LOG_LENGTH) log.shift();
  }

  private once(key: string, kind: EventKind, text: string, tile: number): void {
    if (this.state.told.includes(key)) return;
    this.state.told.push(key);
    this.tell(kind, text, tile);
  }
}

const SINGULAR: Partial<Record<SpeciesId, string>> = { deer: 'deer', moose: 'moose', boar: 'wild boar', reindeer: 'reindeer' };

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
