import { MinHeap } from '../heap';
import { pixelToHex, sizeForWidth } from '../hex';
import { DRY, type HexMap, OCEAN } from '../map';
import { forEachWithin, stepDistance } from '../neighbourhood';
import { clamp, smoothstep } from '../math';
import type { Resources } from '../resources';
import type { Rng } from '../rng';
import type { TileCentres } from '../squareGrid';
import { CLOTH_PER_COW, effort, FOODS, GOOD_BY_ID, GOOD_INDEX, type GoodId, type GoodInfo, GOODS, IRON_PER_TOOL, LandOffers, SHEEP } from './goods';
import type { LandValues } from './land';
import { Names } from './placeNames';
import { Ground, type GroundGrid, type GroundParams } from './ground';
import { type Crossing, DAY_H, levelOf, noTrails, stepKm, stepOf, type Trails, Ways } from './trails';
import { edgeId, type Travel } from './travel';
import { newSites, type Outpost, OUTPOSTS, type Suits, type Wishes } from './outposts';
import { CRAFTS, distances, households, shareWork, shipCalls, type Workplace } from './crafts';

/**
 * Meeting places, what each district has and lacks, and the goods that travel
 * between them.
 *
 * Farms belong to the meeting place that is easiest to get to: where people
 * gather for the thing and the market, and where goods change hands. Every
 * year each district weighs what its people need against what its farms and
 * land give. What it lacks comes from wherever it can be had for the least
 * work, making and carrying together; what nobody can bring for a reasonable
 * price, people do without. The journeys, and people's own errands, wear paths
 * and roads (Ways). Prices are in days of work: buyers pay with whatever
 * they make themselves.
 */

export interface Place {
  id: number;
  tile: number;
  /** Where in the tile: number on the ground's grid (-1: unknown). */
  at: number;
  founded: number;
  name: string;
  farms: number;
  people: number;
  /** What the land of the district lets people make in a year (kg), and the work it takes (days/kg), by good. */
  offer: number[];
  effort: number[];
  /** Last year, by good (kg): what they wanted, made, bought from elsewhere and sold; and what it cost them (days/kg). */
  need: number[];
  made: number[];
  bought: number[];
  sold: number[];
  price: number[];
  /** Where most of it came from (place id; -1: nowhere). */
  from: number[];
  /** Work that all these goods cost each person in a year (days). */
  upkeep: number;
  /** Craftsmen's households (by CRAFTS), the people in them, and the paid work there is for each craft (days a year). */
  crafts: number[];
  town: number;
  work: number[];
  /** Ships from abroad that call in a year, and what they take with them (kg), by good. */
  ships: number;
  abroad: number[];
  /** The way they sail, from the edge of the map: water tiles. */
  lane: number[];
  /** The most it has grown to: a meeting place, a village or a town (RANKS). */
  rank: number;
}

/** What a place with at least so many craftsmen's households is called. */
export const RANKS = [
  { name: 'meeting place', from: 0 },
  { name: 'village', from: 4 },
  { name: 'town', from: 15 },
] as const;

export function rankOf(p: Place): number {
  const n = households(p);
  return RANKS.reduce((rank, r, k) => (n >= r.from ? k : rank), 0);
}

/** The easiest way to carry goods between two neighbouring places, and what went along it last year. */
export interface Link {
  /** Place ids. */
  a: number;
  b: number;
  /** Work to carry a tonne (man-days), and hours on the way. */
  days: number;
  hours: number;
  /** The way itself: places on the ground's grid, and above their number water tiles (Ways.idOf). */
  way: Int32Array;
  /** Goods from a to b, and from b to a (kg), by good. */
  there: number[];
  back: number[];
  /** Journeys of customers to craftsmen further off. */
  trips: number;
  /** All goods both ways, evened out over the years (kg). */
  load: number;
}

/** All goods along a link last year (kg). */
function linkKg(l: Link): number {
  return l.there.reduce((a, b) => a + b, 0) + l.back.reduce((a, b) => a + b, 0);
}
/** Share of the way from what a link has carried to what it carries now, each year. */
const LOAD_CHANGE = 0.25;

/** Everything about trade and roads that changes, as plain data. */
export interface TradeState {
  places: Place[];
  nextPlace: number;
  links: Link[];
  /** The place each tile belongs to (id; -1: none). */
  placeOf: Int16Array;
  /** The ground's grid, once there are trails on it. */
  grid: GroundGrid | null;
  /** The ways people have worn. */
  trails: Trails;
  /** Journeys a year when they were last counted: what the ways are getting to be like, little by little. */
  journeys: Trails;
  /** The same seen from the tiles: the best road over each edge between two (RoadLevel by edgeId), and journeys a year on the most used way in each. */
  road: Uint8Array;
  busy: Float32Array;
  /** Length of footpaths, pack trails, and cart tracks or better (km). */
  km: [number, number, number];
  /** Summer farms and fishing stations. */
  outposts: Outpost[];
  nextOutpost: number;
  /** How often the ways have been counted. */
  surveys: number;
}

/** What the farms of a district have and need this year: from Farms. */
export interface Harvest {
  tile: number;
  /** The house: place on the ground's grid. */
  at: number;
  /** What they live by (place in CRAFTS); -1: a farm. */
  craft: number;
  people: number;
  herd: number;
  /** Food made (Mcal), needed, and still missing after the harvest; and what could be spared from the stores. */
  grain: number;
  meat: number;
  fish: number;
  need: number;
  missing: number;
  spare: number;
  /** Food that craftsmen want and can pay for with their work (Mcal). */
  buys: number;
  wishes: Wishes;
}

/** What the autumn brings each household. */
export interface Autumn {
  /** Food it gets (above 0) or gives (below), in Mcal. */
  relief: Float64Array;
  /** By kind in OUTPOSTS: the outpost each uses from now on (id; -1: none), and the hours there; null when nothing has changed. */
  outposts: { id: Int32Array; hours: Float64Array }[] | null;
}

/** The ways are looked over, places founded and journeys counted every so many years. */
const SURVEY_YEARS = 2;

/** A place serves about this many farms; people think nothing of the first number of hours to it, and want one of their own beyond the second. */
const FARMS_PER_PLACE = 40;
const FAR_H: [number, number] = [1.3, 3];
/** So many farms far from any place found one; at most this many places are founded at a time. */
const FOUNDERS = 9;
const NEW_AT_ONCE = 6;
/** Places are at least this far apart (hours on the way, and km). */
const APART_H = 1;
const APART_KM = 3.5;
/** Farms are looked at in squares this wide (km), and a walk over land goes about this fast (km/h). */
const CELL_KM = 4;
const WALK_KMH = 3;
/** A place with fewer farms than this is given up. */
const TOO_FEW = 3;

/** Errands from a farm to its place in a year: thing, market, mill, smith, feasts. */
const ERRANDS = 20;
/** Visits to neighbouring places (journeys a year per person), falling off with the hours on the way. */
const VISITS = 0.5;
const VISIT_H = 5;
/** How often people go to see each of their nearest neighbours in a year, falling off with the hours on the way (to a third after NEIGHBOUR_H). */
const NEIGHBOURS = 3;
const NEIGHBOUR_TRIPS = 24;
const NEIGHBOUR_H = 0.25;
/** Neighbours live within this distance (km), and this many hours on foot. */
const NEIGHBOUR_KM = 2.5;
const NEIGHBOUR_MOST_H = 1.5;
/** The ways around a place are known this far (hours), even where there is no farm; farms further off than the second don't go to any place. */
const LOOK_H = 4.5;
const LOOK_MOST_H = 10;
/** Goods are carried this far from a place at the most (man-days a tonne), and as far again on the other side. */
const CARRY_DAYS = 6;

/** An outpost nobody has used for more than so many surveys falls into ruin. */
const EMPTY_SURVEYS = 2;
/** Trappers want the woods to themselves this far around (km). */
const TRAPPER_KM = 2.5;

/** Goods on one horse, or in a man's share of a boat (kg). */
const LOAD_KG = 100;

/** A farmhouse counts as by a trail or by water within these distances (km); neighbours want this much between them. */
const BY_TRAIL_KM = 0.1;
const WATER_KM = 0.4;
const NEIGHBOUR_APART_KM = 0.3;
/** Houses keep some way from the shore and from the edge of the tile, to be seen where they belong: hardly ever nearer than the first (km), freely from the second. */
const FROM_SHORE_KM = [0.05, 0.12] as const;
const FROM_EDGE_KM = [0.05, 0.2] as const;
/** Of places much alike they choose one or another: by up to this much. */
const SITE_LOTTERY = 0.5;

/** Goods lose this share of their worth for every day on the way: the traders' time, and risk. */
const LOSS_A_DAY = 0.06;
/** Buyers look for another seller this many times when the first has sold out. */
const ROUNDS = 10;
/** Help for the hungry: food is brought from this many days of carrying a kg at the most. */
const RELIEF_MOST = 0.09;
/** Craftsmen's food may cost this much carriage (days a kg), and a day of their work buys this much (Mcal). */
const TOWN_FOOD_MOST = 0.2;
export const FOOD_A_DAY = 25;
/** The least work for goods, whatever they sell (days a person and year). */
const UPKEEP_LEAST = 6;

/** What a ship from abroad has aboard, and wants to take home if it is to be had (kg). */
const SHIP_GRAIN = 6000;
const SHIP_WARES = 250;
const SHIP_TAKES: Partial<Record<GoodId, number>> = { furs: 150, iron: 400, tar: 1500, stones: 2500, pots: 600, cloth: 150 };
/** Goods for export may cost so much of what people at home would give at the most. */
const ABROAD_MOST = 0.7;

/** Houses in a town stand close: half as good so far from the market place (km), and hardly two on the same spot. */
const TOWN_KM = 0.12;
const SAME_SPOT = 0.12;
/** Farms this near the sea or a big lake keep a boat (km). */
const BOAT_KM = 1.5;
/** Timber for boats is fetched from so far (km). */
const TIMBER_KM = 5;

/** A smith takes this much more work where few people live (people for half of it). */
const SMITH_PEOPLE = 60;
/** Tools a district can make for each of its people (kg a year). */
const TOOLS_EACH = 8;
/** Before there is any trade: work for clothes, tools, salt and so on (days a person and year). */
export const UPKEEP_ALONE = 18;

/** The nearest place to every tile and every farm (index; -1: none in reach), and the hours to it. */
interface Nearest {
  owner: Int32Array;
  hours: Float64Array;
  farmOwner: Int32Array;
  farmHours: Float64Array;
}

/** Journeys by the steps they take (see Ways). */
type Traffic = Map<number, number>;

const G = GOODS.length;
const zeros = () => new Array<number>(G).fill(0);

export class Trade {
  private readonly offers: LandOffers;
  private waysCache: Ways | null = null;
  private readonly lanes = new Map<number, number[]>();
  /** Whether a farm in the tile keeps a boat. */
  private readonly byWater: Uint8Array;
  private readonly dry: number[] = [];
  /** The node in the middle of each tile. */
  private middles: Int32Array | null = null;
  /** Share of sheep among the livestock, by tile. */
  private readonly sheep: Float32Array;

  constructor(
    private readonly map: HexMap,
    private readonly land: LandValues,
    private readonly resources: Resources,
    private readonly travel: Travel,
    private readonly pos: TileCentres,
    private readonly rng: Rng,
    private readonly p: GroundParams,
    /** Width of the squares of ground that trails are worn in (km). */
    private readonly squareKm?: number,
  ) {
    this.offers = new LandOffers(map, land, resources);
    const water = stepDistance(map, p.tileSizeKm, (i) => map.waterBody[i] === OCEAN);
    this.byWater = Uint8Array.from(water, (km) => (km <= Math.max(BOAT_KM, p.tileSizeKm) ? 1 : 0));
    this.sheep = new Float32Array(map.count);
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
      this.dry.push(i);
      let open = land.open[i]!;
      let n = 1;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0 || map.waterBody[j] !== DRY) continue;
        open += land.open[j]!;
        n++;
      }
      this.sheep[i] = SHEEP[0] + SHEEP[1] * (open / n);
    }
  }

  begin(): TradeState {
    const n = this.map.count;
    return { places: [], nextPlace: 0, links: [], placeOf: new Int16Array(n).fill(-1), grid: null, trails: noTrails(), journeys: noTrails(), road: new Uint8Array(3 * n), busy: new Float32Array(n), km: [0, 0, 0], outposts: [], nextOutpost: 0, surveys: 0 };
  }

  /** The ground, worked out the first time somebody needs a way over it, with the trails as they are now. */
  private ways(t: TradeState): Ways {
    const ways = (this.waysCache ??= new Ways(new Ground(this.map, this.p, this.travel, this.squareKm)));
    ways.sync(t.trails);
    t.grid ??= ways.ground.grid;
    return ways;
  }

  /** The node of a place on the grid; -1 if it has none. */
  private nodeAt(ways: Ways, at: number): number {
    return at < 0 ? -1 : ways.ground.landAt(at);
  }

  /**
   * Where in a tile a farmhouse is built: dry, fairly level ground near water, by a
   * trail if there is one, some way from the neighbours, the shore and the edge of the tile. A meeting place wants the
   * trails most of all. Returns the place on the grid; -1 if the tile has no dry ground.
   */
  site(t: TradeState, tile: number, kind: 'farm' | 'place', neighbours: readonly number[], rng: Rng): number {
    const ways = this.ways(t);
    const { ground } = ways;
    const { width, cellKm } = ground.grid;
    const [near, wide] = [Math.max(1, Math.round(BY_TRAIL_KM / cellKm)), Math.max(1, Math.round(WATER_KM / cellKm))];
    let best = -1;
    let most = 0;
    for (const i of ground.squaresIn(tile)) {
      const c = ground.gridAt[i]!;
      const lot = 1 + SITE_LOTTERY * rng.next();
      if (ground.ford[i]! > 0) continue;
      let steep = 0;
      for (const o of [1, -1, width, -width]) {
        const j = ground.landAt(c + o);
        if (j >= 0) steep = Math.max(steep, Math.abs(ground.ground[j]! - ground.ground[i]!) / (1000 * cellKm));
      }
      let trail = 0;
      for (let y = -near; y <= near; y++) {
        for (let x = -near; x <= near; x++) {
          const j = ground.landAt(c + y * width + x);
          if (j >= 0) trail = Math.max(trail, ways.usedAt(j));
        }
      }
      let water = Infinity;
      let shore = Infinity;
      for (let y = -wide; y <= wide; y++) {
        for (let x = -wide; x <= wide; x++) {
          const j = ground.landAt(c + y * width + x);
          if (j >= 0 && !(ground.ford[j]! > 0)) continue;
          const km = Math.hypot(x, y) * cellKm;
          water = Math.min(water, km);
          if (j < 0) shore = Math.min(shore, km);
        }
      }
      let apart = 1;
      for (const at of neighbours) {
        const km = Math.hypot((at % width) - (c % width), Math.floor(at / width) - Math.floor(c / width)) * cellKm;
        apart *= smoothstep(0, NEIGHBOUR_APART_KM, km);
      }
      const clear = smoothstep(...FROM_SHORE_KM, shore) * smoothstep(...FROM_EDGE_KM, ground.insideTile(c));
      const byTrail = kind === 'farm' ? (1.5 * trail) / (trail + 20) : (4 * trail) / (trail + 150);
      const worth = lot * Math.min(1, ground.going[i]! / 0.4) * Math.exp(-steep / 0.12) * (0.6 + 0.4 * Math.exp(-water / 0.2)) * (1 + byTrail) * (0.02 + 0.98 * apart) * (0.02 + 0.98 * clear);
      if (worth > most) [best, most] = [c, worth];
    }
    return best;
  }

  /** Where in the tile of a meeting place a craftsman builds: by the market place and the ways to it, close to the others. */
  houseSite(t: TradeState, place: Place, houses: readonly number[], rng: Rng): number {
    const ways = this.ways(t);
    const { ground } = ways;
    const { width, cellKm } = ground.grid;
    const taken = new Map<number, number>([[place.at, 1]]);
    for (const at of houses) taken.set(at, (taken.get(at) ?? 0) + 1);
    let best = -1;
    let most = 0;
    for (const i of ground.squaresIn(place.tile)) {
      const c = ground.gridAt[i]!;
      const lot = 1 + SITE_LOTTERY * rng.next();
      if (ground.ford[i]! > 0) continue;
      const km = Math.hypot((c % width) - (place.at % width), Math.floor(c / width) - Math.floor(place.at / width)) * cellKm;
      let steep = 0;
      let trail = 0;
      for (const o of [1, -1, width, -width]) {
        const j = ground.landAt(c + o);
        if (j < 0) continue;
        steep = Math.max(steep, Math.abs(ground.ground[j]! - ground.ground[i]!) / (1000 * cellKm));
        trail = Math.max(trail, ways.usedAt(j));
      }
      const worth = (lot * Math.min(1, ground.going[i]! / 0.4) * Math.exp(-steep / 0.12) * (1 + (1.5 * trail) / (trail + 100)) * SAME_SPOT ** (taken.get(c) ?? 0)) / (1 + (km / TOWN_KM) ** 2);
      if (worth > most) [best, most] = [c, worth];
    }
    return best;
  }

  /** Oak and pine for boats within a few km of a tile, 0–1. */
  private boatTimber(tile: number): number {
    const { oak, pine } = this.resources.richness;
    let best = 0;
    forEachWithin(this.map, tile, Math.max(1, Math.round(TIMBER_KM / this.p.tileSizeKm)), (i) => (best = Math.max(best, oak[i]!, 0.8 * pine[i]!)));
    return best;
  }

  /** The way of a ship from the edge of the map to a harbour: water tiles. */
  private laneTo(tile: number): number[] {
    const known = this.lanes.get(tile);
    if (known) return known;
    const { map } = this;
    const prev = new Map<number, number>([[tile, -1]]);
    const queue = [tile];
    let lane: number[] = [];
    for (let k = 0; k < queue.length && !lane.length; k++) {
      const i = queue[k]!;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0 && i !== tile) {
          for (let at = i; at !== tile; at = prev.get(at)!) lane.push(at);
          lane = this.straightened(lane);
          break;
        }
        if (j < 0 || prev.has(j) || map.waterBody[j] !== OCEAN) continue;
        prev.set(j, i);
        queue.push(j);
      }
    }
    this.lanes.set(tile, lane);
    return lane;
  }

  /** A way over the sea with its needless bends cut off: straight on wherever there is open water. */
  private straightened(way: readonly number[]): number[] {
    const { map } = this;
    const size = sizeForWidth(this.p.tileSizeKm);
    const { xs, ys } = this.pos;
    /** The tiles in a straight line between two, or null if there is land in between. */
    const between = (a: number, b: number): number[] | null => {
      const steps = Math.ceil((4 * Math.hypot(xs[b]! - xs[a]!, ys[b]! - ys[a]!)) / this.p.tileSizeKm);
      const out: number[] = [];
      for (let k = 1; k <= steps; k++) {
        const h = pixelToHex(xs[a]! + ((xs[b]! - xs[a]!) * k) / steps, ys[a]! + ((ys[b]! - ys[a]!) * k) / steps, size);
        const i = map.indexOf(h.q, h.r);
        if (i < 0 || map.waterBody[i] !== OCEAN) return null;
        if (i !== (out.at(-1) ?? a)) out.push(i);
      }
      return out;
    };
    const out = way.slice(0, 1);
    for (let k = 0; k < way.length - 1; ) {
      let to = way.length - 1;
      let line = between(way[k]!, way[to]!);
      while (!line && to > k + 1) line = between(way[k]!, way[--to]!);
      out.push(...(line ?? [way[to]!]));
      k = to;
    }
    return out;
  }

  private namesCache: Names | null = null;

  get names(): Names {
    return (this.namesCache ??= new Names(this.map, this.p.tileSizeKm, this.land, this.resources, this.rng.fork('names')));
  }

  /** Whether people here keep more sheep, or more cattle: the share of sheep. */
  sheepShare(tile: number): number {
    return this.sheep[tile]!;
  }

  found(t: TradeState, tile: number, year: number): Place {
    const id = t.nextPlace++;
    const name = this.names.place(tile, new Set(t.places.map((p) => p.name)), this.rng.fork(`place ${id}`));
    const at = this.site(t, tile, 'place', [], this.rng.fork(`square ${id}`));
    const place: Place = {
      id, tile, at, founded: year, name, farms: 0, people: 0, offer: zeros(), effort: zeros(), need: zeros(), made: zeros(), bought: zeros(), sold: zeros(),
      price: GOODS.map((g) => g.most), from: new Array<number>(G).fill(-1), upkeep: UPKEEP_ALONE,
      crafts: CRAFTS.map(() => 0), town: 0, work: CRAFTS.map(() => 0), ships: 0, abroad: zeros(), lane: [], rank: 0,
    };
    t.places.push(place);
    return place;
  }

  /** The place a tile belongs to. */
  static placeAt(t: TradeState, tile: number): Place | null {
    const id = t.placeOf[tile]!;
    return id < 0 ? null : (t.places.find((p) => p.id === id) ?? null);
  }

  /** Work for goods from elsewhere or their own workshops, for a person and year (days), by place id. */
  static upkeep(t: TradeState): Map<number, number> {
    return new Map(t.places.map((p) => [p.id, p.upkeep]));
  }

  /**
   * The year's trade, after the harvest, and every other year a look at the ways and places. `suits`: how good
   * the land is now for an outpost.
   */
  autumn(t: TradeState, year: number, farms: readonly Harvest[], suits: Suits): Autumn {
    const survey = year % SURVEY_YEARS === 0 || !t.links.length;
    const seen = survey ? this.survey(t, year, farms, suits) : null;
    const traffic = seen?.traffic;
    const relief = this.exchange(t, year, farms);
    if (traffic) {
      this.carry(t, traffic);
      t.journeys = Ways.counted(traffic);
    }
    t.trails = Ways.wear(t.trails, t.journeys);
    this.seenFromTiles(t);
    for (const l of t.links) l.load += LOAD_CHANGE * (linkKg(l) - l.load);
    return { relief, outposts: seen?.outposts ?? null };
  }

  // ---- Places and the ways between them --------------------------------------------

  /** Look over the ways and the places; returns the journeys people make for themselves. */
  private survey(t: TradeState, year: number, farms: readonly Harvest[], suits: Suits): { traffic: Traffic; outposts: Autumn['outposts'] } {
    const ways = this.ways(t);
    t.surveys++;
    const near = this.nearest(t, ways, farms);
    for (let i = 0; i < this.map.count; i++) t.placeOf[i] = near.owner[i]! < 0 ? -1 : t.places[near.owner[i]!]!.id;
    const traffic = this.errands(t, ways, farms, near);
    this.lookOverLand(t, near);
    this.neighbours(ways, farms, traffic);
    const outposts = OUTPOSTS.map((_, kind) => this.goOut(t, ways, year, kind, farms, suits, traffic));

    // Goods look for ways of their own: they rather go by boat.
    ways.spread('freight', this.squaresOf(t, ways), { limit: CARRY_DAYS });
    const pair = (a: number, b: number) => `${Math.min(a, b)} ${Math.max(a, b)}`;
    const loads = new Map(t.links.map((l) => [pair(l.a, l.b), l.load]));
    t.links = ways.crossings(t.places.length).map((c) => {
      const way = ways.wayAcross(c);
      const [a, b] = [t.places[c.a]!.id, t.places[c.b]!.id];
      return { a, b, load: loads.get(pair(a, b)) ?? 0, days: c.cost, hours: ways.hours(way), way: Int32Array.from(way, (i) => ways.idOf(i)), there: zeros(), back: zeros(), trips: 0 };
    });
    // New places begin to draw people by the next survey.
    this.changePlaces(t, year, farms, near);
    return { traffic, outposts };
  }

  /** Who goes to which summer farm or fishing station, and new ones for those who have none. */
  private goOut(t: TradeState, ways: Ways, year: number, kind: number, farms: readonly Harvest[], suits: Suits, traffic: Traffic): { id: Int32Array; hours: Float64Array } {
    const info = OUTPOSTS[kind]!;
    const id = new Int32Array(farms.length).fill(-1);
    const hours = new Float64Array(farms.length).fill(Infinity);
    const mine = t.outposts.filter((o) => o.kind === kind);
    const homes = farms.map((f) => (f.wishes[kind] ? this.nodeAt(ways, f.at) : -1));
    const count = new Map(mine.map((o) => [o.id, 0]));
    if (mine.length) {
      ways.spread('time', mine.map((o) => this.nodeAt(ways, o.at)), { goals: homes, limit: info.mostH });
      // The nearest come first; when it is full the others must find another place.
      const way = homes.map((h) => (h < 0 ? Infinity : ways.cost(h)));
      const order = way.map((_, k) => k).filter((k) => way[k]! < Infinity).sort((a, b) => way[a]! - way[b]! || a - b);
      for (const k of order) {
        const o = mine[ways.owner[homes[k]!]!]!;
        if (count.get(o.id)! >= info.room) continue;
        [id[k], hours[k]] = [o.id, way[k]!];
        count.set(o.id, count.get(o.id)! + 1);
      }
      ways.send(homes.map((node, k) => ({ node, journeys: id[k]! < 0 ? 0 : info.journeys })), traffic);
    }
    for (const o of mine) {
      o.farms = count.get(o.id)!;
      o.empty = o.farms ? 0 : o.empty + 1;
    }
    t.outposts = t.outposts.filter((o) => o.empty <= EMPTY_SURVEYS);
    const askers = farms.flatMap((f, k) => (homes[k]! < 0 ? [] : [{ tile: f.tile, hours: hours[k]! }]));
    for (const tile of newSites(kind, askers, mine.map((o) => o.tile), this.dry, suits, this.pos)) {
      const n = t.nextOutpost++;
      const at = this.site(t, tile, 'farm', [], this.rng.fork(`outpost ${n}`));
      if (at >= 0) t.outposts.push({ id: n, kind, tile, at, founded: year, farms: 0, empty: 0 });
    }
    return { id, hours };
  }

  /** The best woods for a trapper in a district, away from others; -1: none. `taken`: tiles where people live. */
  trapperTile(t: TradeState, place: Place, taken: readonly number[]): number {
    const furs = this.offers.quality.furs;
    const { xs, ys } = this.pos;
    let best = -1;
    let most = 0;
    for (const i of this.dry) {
      const quality = furs?.[i] ?? 0;
      if (t.placeOf[i] !== place.id || quality <= most) continue;
      if (taken.some((j) => Math.hypot(xs[i]! - xs[j]!, ys[i]! - ys[j]!) < TRAPPER_KM)) continue;
      [best, most] = [i, quality];
    }
    return best;
  }

  private squaresOf(t: TradeState, ways: Ways): number[] {
    return t.places.map((p) => this.nodeAt(ways, p.at));
  }

  /** Everybody's nearest place, by the quickest way on foot or by boat. */
  private nearest(t: TradeState, ways: Ways, farms: readonly Harvest[]): Nearest {
    const homes = farms.map((f) => this.nodeAt(ways, f.at));
    ways.spread('time', this.squaresOf(t, ways), { goals: homes, least: LOOK_H, limit: LOOK_MOST_H });
    const middles = (this.middles ??= ways.ground.middles());
    const look = (nodes: ArrayLike<number>) => {
      const owner = new Int32Array(nodes.length).fill(-1);
      const hours = new Float64Array(nodes.length).fill(Infinity);
      for (let i = 0; i < nodes.length; i++) {
        const h = nodes[i]! < 0 ? Infinity : ways.cost(nodes[i]!);
        if (h < Infinity) [owner[i], hours[i]] = [ways.owner[nodes[i]!]!, h];
      }
      return { owner, hours };
    };
    const tiles = look(middles);
    const at = look(homes);
    // A farm may lie where the middle of its tile can't be reached.
    farms.forEach((f, k) => {
      if (tiles.owner[f.tile]! < 0 && at.owner[k]! >= 0) [tiles.owner[f.tile], tiles.hours[f.tile]] = [at.owner[k]!, at.hours[k]!];
    });
    return { ...tiles, farmOwner: at.owner, farmHours: at.hours };
  }

  /** New places where many farms are far from any, and the end of those nobody comes to. */
  private changePlaces(t: TradeState, year: number, farms: readonly Harvest[], net: Nearest): void {
    const { xs, ys, minX, minY } = this.pos;
    const { places } = t;
    const count = new Array<number>(places.length).fill(0);
    const owner = net.farmOwner.slice();
    const hours = net.farmHours.slice();
    for (const p of owner) if (p >= 0) count[p]!++;
    const col = (i: number) => 1 + Math.floor((xs[i]! - minX) / CELL_KM);
    const row = (i: number) => 1 + Math.floor((ys[i]! - minY) / CELL_KM);
    const COLS = 4096;
    const before = places.length;

    for (let k = 0; k < NEW_AT_ONCE; k++) {
      const far = farms.map((_, f) => {
        const p = owner[f]!;
        // In a crowded district people sooner want a place of their own.
        return p < 0 ? 1 : smoothstep(FAR_H[0], FAR_H[1], hours[f]! * Math.sqrt(clamp(count[p]! / FARMS_PER_PLACE, 0.6, 5)));
      });
      const cells = new Map<number, number>();
      farms.forEach((f, i) => {
        if (far[i]! <= 0) return;
        for (let dc = -1; dc <= 1; dc++) {
          for (let dr = -1; dr <= 1; dr++) {
            const c = (row(f.tile) + dr) * COLS + col(f.tile) + dc;
            cells.set(c, (cells.get(c) ?? 0) + far[i]!);
          }
        }
      });
      let best = -1;
      let most = FOUNDERS;
      for (const [c, v] of cells) if (v > most) [best, most] = [c, v];
      if (best < 0) break;
      // In the middle of those farms, by the shore, a good stream or where ways meet.
      let cx = 0;
      let cy = 0;
      let sum = 0;
      farms.forEach((f, i) => {
        if (Math.abs(col(f.tile) - (best % COLS)) > 1 || Math.abs(row(f.tile) - Math.floor(best / COLS)) > 1) return;
        cx += far[i]! * xs[f.tile]!;
        cy += far[i]! * ys[f.tile]!;
        sum += far[i]!;
      });
      const at = this.meetingTile(t, net, cx / sum, cy / sum);
      if (at < 0) break;
      this.found(t, at, year);
      count.push(0);
      const p = places.length - 1;
      farms.forEach((f, i) => {
        const h = Math.hypot(xs[f.tile]! - xs[at]!, ys[f.tile]! - ys[at]!) / WALK_KMH;
        if (owner[i]! >= 0 && h >= hours[i]!) return;
        if (owner[i]! >= 0) count[owner[i]!]!--;
        owner[i] = p;
        hours[i] = h;
        count[p]!++;
      });
    }

    t.places = places.filter((p, k) => k >= before || count[k]! >= TOO_FEW || households(p) > 0 || year - p.founded < 10 || places.length === 1);
  }

  private meetingTile(t: TradeState, net: Nearest, x: number, y: number): number {
    const { map, land } = this;
    const { xs, ys } = this.pos;
    let best = -1;
    let most = 0;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
      const km = Math.hypot(xs[i]! - x, ys[i]! - y);
      if (km > 3 * CELL_KM || (net.owner[i]! >= 0 && net.hours[i]! < APART_H)) continue;
      if (t.places.some((p) => Math.hypot(xs[i]! - xs[p.tile]!, ys[i]! - ys[p.tile]!) < APART_KM)) continue;
      const worth = Math.exp(-((km / CELL_KM) ** 2)) * (0.4 + land.value.landing[i]!) * (0.5 + 0.5 * land.freshWater[i]!) * (1 + 0.25 * Math.log(1 + t.busy[i]! / 10)) * (0.3 + 0.7 * smoothstep(0, 0.3, land.ploughable[i]!));
      if (worth > most) [best, most] = [i, worth];
    }
    return best;
  }

  /** What the land around each place offers: its best spots for each good, and those nearly as good. */
  private lookOverLand(t: TradeState, net: Nearest): void {
    const { map, offers } = this;
    for (const p of t.places) {
      p.offer.fill(0);
      p.effort.fill(0);
    }
    for (const good of GOODS) {
      const quality = offers.quality[good.id];
      const kg = offers.kg[good.id];
      if (!quality || !kg) continue;
      const g = GOOD_INDEX[good.id];
      const best = new Float64Array(t.places.length);
      // Within a day's work there and back.
      const near = (i: number) => net.owner[i]! >= 0 && net.hours[i]! < DAY_H / 2;
      for (let i = 0; i < map.count; i++) if (quality[i]! > 0 && near(i)) best[net.owner[i]!] = Math.max(best[net.owner[i]!]!, quality[i]!);
      for (let i = 0; i < map.count; i++) {
        if (quality[i]! > 0 && near(i) && quality[i]! >= 0.6 * best[net.owner[i]!]!) t.places[net.owner[i]!]!.offer[g]! += kg[i]!;
      }
      t.places.forEach((p, k) => (p.effort[g] = effort(good, best[k]!)));
    }
  }

  // ---- Who has what, and who needs it -----------------------------------------------

  private exchange(t: TradeState, year: number, farms: readonly Harvest[]): Float64Array {
    const { places, links } = t;
    const index = new Map(places.map((p, k) => [p.id, k]));
    const P = places.length;
    const at = farms.map((f) => index.get(t.placeOf[f.tile]!) ?? -1);
    const sum = () => new Float64Array(P);
    const [people, wool, need, missing, spare] = [sum(), sum(), sum(), sum(), sum()];
    const food = { grain: sum(), meat: sum(), fish: sum() };
    for (const p of places) {
      p.farms = p.town = 0;
      p.crafts.fill(0);
      p.abroad.fill(0);
    }
    const [boats, buying] = [sum(), sum()];
    farms.forEach((f, i) => {
      const k = at[i]!;
      if (k < 0) return;
      const p = places[k]!;
      if (f.craft < 0) p.farms++;
      else {
        p.crafts[f.craft]!++;
        if (!CRAFTS[f.craft]!.away) p.town += f.people;
      }
      boats[k]! += this.byWater[f.tile]!;
      buying[k]! += f.buys;
      people[k]! += f.people;
      wool[k]! += f.herd * this.sheep[f.tile]! * CLOTH_PER_COW;
      need[k]! += f.need;
      missing[k]! += f.missing;
      spare[k]! += f.spare;
      food.grain[k]! += f.grain;
      food.meat[k]! += f.meat;
      food.fish[k]! += f.fish;
    });
    const ironG = GOOD_INDEX.iron;
    const lastIron = places.map((p) => p.made[ironG]! + p.bought[ironG]! - p.sold[ironG]!);
    places.forEach((p, k) => {
      p.people = people[k]!;
      p.sold.fill(0);
      p.bought.fill(0);
      p.from.fill(-1);
    });
    for (const l of links) {
      l.there.fill(0);
      l.back.fill(0);
    }

    // The links from each place.
    const ways: { to: number; link: Link; there: boolean }[][] = places.map(() => []);
    for (const link of links) {
      const a = index.get(link.a);
      const b = index.get(link.b);
      if (a === undefined || b === undefined) continue;
      ways[a]!.push({ to: b, link, there: true });
      ways[b]!.push({ to: a, link, there: false });
    }
    const market = new Market(places, ways);
    const dist = distances(places, links);
    const at0 = places.map((p, k): Workplace => ({ people: people[k]!, boats: boats[k]!, forged: 0, trapped: 0, landing: this.land.value.landing[p.tile]!, timber: this.boatTimber(p.tile) }));
    const calls = shipCalls(places, at0, dist, year - Math.min(...places.map((p) => p.founded)));
    places.forEach((p, k) => {
      p.ships = calls[k]!;
      if (p.ships > 0 && !p.lane.length) p.lane = this.laneTo(p.tile);
      if (!p.ships) p.lane = [];
    });

    // Food: everybody wants some of each kind; they pay for it with what they have more of.
    const wantOf = (id: GoodId, k: number) => GOOD_BY_ID[id].need * need[k]!;
    const buys = sum();
    const over = sum();
    for (const id of FOODS) {
      const made = food[id as 'grain' | 'meat' | 'fish'];
      for (let k = 0; k < P; k++) {
        buys[k]! += Math.max(0, wantOf(id, k) - made[k]!);
        over[k]! += Math.max(0, made[k]! - wantOf(id, k));
      }
    }
    for (const id of FOODS) {
      const good = GOOD_BY_ID[id];
      const made = food[id as 'grain' | 'meat' | 'fish'].map((m) => m / good.mcal!);
      const want = made.map((_, k) => wantOf(id, k) / good.mcal!);
      // They part with no more food than they get back, and what is left when everybody has eaten.
      const room = made.map((m, k) => {
        const extra = Math.max(0, m - want[k]!);
        const mayGo = buys[k]! + 0.5 * spare[k]!;
        return Math.min(m, want[k]!) + extra * Math.min(1, mayGo / Math.max(1, over[k]!));
      });
      this.record(places, good, market.deal(good, want, room, made.map(() => good.days)), want, made);
    }

    // Goods from the land and the workshops.
    const each = (good: GoodInfo) => Float64Array.from(people, (n) => n * good.need);
    const land = (good: GoodInfo) => {
      const g = GOOD_INDEX[good.id];
      const want = each(good);
      this.record(places, good, market.deal(good, want, Float64Array.from(places, (p) => p.offer[g]!), Float64Array.from(places, (p) => p.effort[g]!)), want);
    };
    const cloth = GOOD_BY_ID.cloth;
    this.record(places, cloth, market.deal(cloth, each(cloth), wool, Float64Array.from(places, () => cloth.days)), each(cloth));
    for (const id of ['salt', 'timber', 'tar', 'pots', 'stones', 'furs'] as const) land(GOOD_BY_ID[id]);
    // Smiths work where iron is cheap and customers many.
    const { tools, iron } = GOOD_BY_ID;
    const smithing = Float64Array.from(places, (p) => tools.days * (1 + SMITH_PEOPLE / Math.max(5, p.people)) + IRON_PER_TOOL * p.price[ironG]!);
    // They take on as much as the iron they could get last year allows, and a little more.
    const forge = Float64Array.from(places, (_, k) => Math.min(people[k]! * TOOLS_EACH, people[k]! * tools.need + (1.3 * lastIron[k]!) / IRON_PER_TOOL));
    this.record(places, tools, market.deal(tools, each(tools), forge, smithing), each(tools));
    const forIron = Float64Array.from(places, (p) => p.made[GOOD_INDEX.tools]! * IRON_PER_TOOL);
    const prices = market.deal(iron, forIron, Float64Array.from(places, (p) => p.offer[ironG]!), Float64Array.from(places, (p) => p.effort[ironG]!));
    this.record(places, iron, prices, forIron);
    // Ships from abroad bring what nobody makes here, and take home what is left over.
    const { wares } = GOOD_BY_ID;
    this.record(places, wares, market.deal(wares, each(wares), Float64Array.from(places, (p) => p.ships * SHIP_WARES), Float64Array.from(places, () => wares.days)), each(wares));
    for (const [id, kg] of Object.entries(SHIP_TAKES) as [GoodId, number][]) {
      const good = GOOD_BY_ID[id];
      const g = GOOD_INDEX[id];
      const left = Float64Array.from(places, (p, k) => Math.max(0, (id === 'cloth' ? wool[k]! : p.offer[g]!) - p.made[g]!));
      const cost = id === 'cloth' ? Float64Array.from(places, () => good.days) : Float64Array.from(places, (p) => p.effort[g]!);
      const before = places.map((p) => [p.bought[g]!, p.from[g]!] as const);
      const deal = market.deal({ ...good, most: ABROAD_MOST * good.most }, Float64Array.from(places, (p) => p.ships * kg), left, cost);
      places.forEach((p, k) => {
        const own = deal.got[k]! - (p.bought[g]! - before[k]![0]);
        [p.bought[g], p.from[g]] = before[k]!;
        p.abroad[g] = deal.got[k]!;
        p.made[g]! += deal.delivered[k]!;
        p.sold[g]! += own;
      });
    }

    const { out: relief, paid } = this.feed(places, farms, at, market, missing, spare, buying);
    for (const [k, p] of places.entries()) {
      // A new place hasn't got any farms or links yet.
      if (p.people === 0) continue;
      let days = 0;
      for (const good of GOODS) if (!good.mcal && !good.luxury && good !== iron) days += good.need * p.price[GOOD_INDEX[good.id]]!;
      // Those who sell food to craftsmen and ships need not make so much themselves.
      days = Math.max(UPKEEP_LEAST, days - paid[k]! / FOOD_A_DAY / p.people);
      // Prices settle over a few years.
      p.upkeep += (days - p.upkeep) / 3;
    }
    const { tools: toolsG, furs: fursG } = GOOD_INDEX;
    shareWork(places, links, at0.map((w, k) => ({ ...w, forged: places[k]!.made[toolsG]! * tools.days, trapped: places[k]!.made[fursG]! * GOOD_BY_ID.furs.days })), dist);
    return relief;
  }

  private record(places: readonly Place[], good: GoodInfo, deal: Deal, want: Float64Array, made?: Float64Array): void {
    const g = GOOD_INDEX[good.id];
    places.forEach((p, k) => {
      p.need[g] = want[k]!;
      p.made[g] = made ? made[k]! : deal.delivered[k]!;
      p.price[g] = deal.price[k]!;
    });
  }

  /**
   * Those with food to spare sell it to craftsmen, and then help the hungry, the nearest first; so do the ships with grain aboard.
   * Returns what each household gets or gives, and what the farms of each district sold (Mcal).
   */
  private feed(places: readonly Place[], farms: readonly Harvest[], at: readonly number[], market: Market, missing: Float64Array, spare: Float64Array, buying: Float64Array): { out: Float64Array; paid: Float64Array } {
    const out = new Float64Array(farms.length);
    const grain = GOOD_BY_ID.grain;
    const kg = (mcal: Float64Array) => mcal.map((m) => m / grain.mcal!);
    const shipped = Float64Array.from(places, (p) => p.ships * SHIP_GRAIN * grain.mcal!);
    const free = new Float64Array(places.length);
    const all = spare.map((s, k) => s + shipped[k]!);
    const sale = market.deal({ ...grain, most: TOWN_FOOD_MOST }, kg(buying), kg(all), free);
    const deal = market.deal({ ...grain, most: RELIEF_MOST }, kg(missing), kg(all.map((s, k) => Math.max(0, s - sale.delivered[k]! * grain.mcal!))), free);
    // The grain off the ships goes first, and counts as the harbour's own.
    places.forEach((p, k) => (p.made[GOOD_INDEX.grain]! += Math.min(shipped[k]! / grain.mcal!, sale.delivered[k]! + deal.delivered[k]!)));
    const paid = sale.delivered.map((d, k) => Math.max(0, d * grain.mcal! - shipped[k]!));
    const given = sale.delivered.map((d, k) => Math.max(0, (d + deal.delivered[k]!) * grain.mcal! - shipped[k]!));
    // A place that both sold and bought the same goods is told of by the difference.
    for (const p of places) {
      for (let g = 0; g < GOODS.length; g++) {
        const both = Math.min(p.bought[g]!, p.sold[g]!);
        p.bought[g]! -= both;
        p.sold[g]! -= both;
      }
    }
    farms.forEach((f, i) => {
      const k = at[i]!;
      if (k < 0) return;
      if (f.missing > 0) out[i] = (f.missing * deal.got[k]! * grain.mcal!) / missing[k]!;
      if (f.buys > 0) out[i]! += (f.buys * sale.got[k]! * grain.mcal!) / buying[k]!;
      if (f.spare > 0) out[i]! -= (f.spare * given[k]!) / spare[k]!;
    });
    return { out, paid };
  }

  // ---- Journeys and roads ---------------------------------------------------------------

  /** People's own journeys: errands to their place, visits to the next. Uses the ways of the last spread. */
  private errands(t: TradeState, ways: Ways, farms: readonly Harvest[], near: Nearest): Traffic {
    const traffic: Traffic = new Map();
    const people = new Float64Array(t.places.length);
    const from = farms.map((f, k) => {
      if (near.farmOwner[k]! >= 0) people[near.farmOwner[k]!]! += f.people;
      return { node: this.nodeAt(ways, f.at), journeys: ERRANDS };
    });
    ways.crossings(t.places.length).forEach((c: Crossing) => {
      const visits = VISITS * Math.min(people[c.a]!, people[c.b]!) * Math.exp(-c.cost / VISIT_H);
      if (visits >= 1) ways.lay(ways.wayAcross(c), visits, traffic);
    });
    ways.send(from, traffic);
    return traffic;
  }

  /** People go to see their nearest neighbours. */
  private neighbours(ways: Ways, farms: readonly Harvest[], traffic: Traffic): void {
    const { width, cellKm } = ways.ground.grid;
    const homes = farms.map((f) => this.nodeAt(ways, f.at));
    const x = farms.map((f) => (f.at % width) * cellKm);
    const y = farms.map((f) => Math.floor(f.at / width) * cellKm);
    const cell = (k: number, dx = 0, dy = 0) => (Math.floor(y[k]! / NEIGHBOUR_KM) + dy) * 4096 + Math.floor(x[k]! / NEIGHBOUR_KM) + dx;
    const cells = new Map<number, number[]>();
    homes.forEach((h, k) => {
      if (h < 0) return;
      const list = cells.get(cell(k));
      if (list) list.push(k);
      else cells.set(cell(k), [k]);
    });
    // Every pair once, however many of the two count the other among the nearest.
    const pairs = new Set<number>();
    const goals: number[][] = farms.map(() => []);
    homes.forEach((h, k) => {
      if (h < 0) return;
      const near: [number, number][] = [];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const j of cells.get(cell(k, dx, dy)) ?? []) {
            const km = Math.hypot(x[j]! - x[k]!, y[j]! - y[k]!);
            if (j !== k && km <= NEIGHBOUR_KM) near.push([km, j]);
          }
        }
      }
      near.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (const [, j] of near.slice(0, NEIGHBOURS)) {
        const pair = Math.min(j, k) * farms.length + Math.max(j, k);
        if (pairs.has(pair)) continue;
        pairs.add(pair);
        goals[k]!.push(homes[j]!);
      }
    });
    goals.forEach((to, k) => {
      if (!to.length) return;
      ways.spread('time', [homes[k]!], { goals: to, limit: NEIGHBOUR_MOST_H, boats: false });
      for (const j of to) {
        const hours = ways.cost(j);
        if (hours < Infinity) ways.lay(ways.wayTo(j), NEIGHBOUR_TRIPS * Math.exp(-hours / NEIGHBOUR_H), traffic);
      }
    });
  }

  /** The goods of the year go along their links. */
  private carry(t: TradeState, traffic: Traffic): void {
    const ways = this.ways(t);
    const water = ways.ground.grid.width * ways.ground.grid.height;
    for (const l of t.links) {
      const loads = linkKg(l) / LOAD_KG + l.trips;
      if (loads <= 0) continue;
      const way = Array.from(l.way, (id) => (id < water ? ways.ground.landAt(id) : ways.ground.squares + ways.ground.waterNode[id - water]!));
      ways.lay(way, loads, traffic);
    }
  }

  /** What the trails mean for whoever goes from tile to tile, and how long they are. */
  private seenFromTiles(t: TradeState): void {
    const { map } = this;
    const { ground } = this.ways(t);
    const { steps, use } = t.trails;
    t.road = new Uint8Array(3 * map.count);
    t.busy = new Float32Array(map.count);
    t.km = [0, 0, 0];
    steps.forEach((key, k) => {
      const step = stepOf(ground.grid, key);
      if (step.kind !== 'land') return;
      const level = levelOf(use[k]!);
      if (level > 0) t.km[level - 1]! += stepKm(ground.grid, key);
      const [i, j] = [ground.tileOf(step.a), ground.tileOf(step.b)];
      t.busy[i] = Math.max(t.busy[i]!, use[k]!);
      if (i === j) return;
      t.busy[j] = Math.max(t.busy[j]!, use[k]!);
      for (let d = 0; d < 6; d++) {
        if (map.neighbors[i * 6 + d] !== j) continue;
        const e = edgeId(i, j, d);
        t.road[e] = Math.max(t.road[e]!, level);
      }
    });
  }
}

/** What came of one good's trade, by place (kg). */
interface Deal {
  got: Float64Array;
  /** Made here and used here or sold. */
  delivered: Float64Array;
  /** What a kg cost, making and carriage together (days of work). */
  price: Float64Array;
}

/** Buyers find the cheapest source of a good over the links between places. */
class Market {
  constructor(
    private readonly places: readonly Place[],
    private readonly ways: readonly (readonly { to: number; link: Link; there: boolean }[])[],
  ) {}

  /** Everybody buys where making (`cost`, days/kg) and carriage are cheapest, until the sources (`supply`) are sold out. */
  deal(good: GoodInfo, want: Float64Array, supply: Float64Array, cost: Float64Array): Deal {
    const { places, ways } = this;
    const P = places.length;
    const g = GOOD_INDEX[good.id];
    const wanted = want.slice();
    const left = supply.slice();
    const got = new Float64Array(P);
    const delivered = new Float64Array(P);
    const paid = new Float64Array(P);
    const most = new Float64Array(P);
    const dist = new Float64Array(P);
    const src = new Int32Array(P);
    /** The place one comes from, and which of its links one took. */
    const via = new Int32Array(P);
    const way = new Int32Array(P);
    const loss = (LOSS_A_DAY / DAY_H) * good.days;
    for (let round = 0; round < ROUNDS; round++) {
      dist.fill(Infinity);
      src.fill(-1);
      const heap = new MinHeap();
      for (let k = 0; k < P; k++) {
        if (left[k]! < 0.5) continue;
        dist[k] = cost[k]!;
        src[k] = k;
        heap.push(k, dist[k]!);
      }
      for (let k = heap.pop(); k !== undefined; k = heap.pop()) {
        const d = dist[k]!;
        ways[k]!.forEach(({ to, link }, w) => {
          const c = d + link.days / 1000 + loss * link.hours;
          if (c >= dist[to]! || c > good.most) return;
          dist[to] = c;
          src[to] = src[k]!;
          via[to] = k;
          way[to] = w;
          heap.push(to, c);
        });
      }
      // The makers serve their own people first; the other buyers share what is left.
      const own = new Float64Array(P);
      const asked = new Float64Array(P);
      let any = false;
      for (let k = 0; k < P; k++) {
        if (wanted[k]! < 0.5 || src[k]! < 0 || dist[k]! > good.most) continue;
        if (src[k] === k) own[k] = Math.min(wanted[k]!, left[k]!);
        else asked[src[k]!]! += wanted[k]!;
        any = true;
      }
      if (!any) break;
      for (let k = 0; k < P; k++) {
        const s = src[k]!;
        if (wanted[k]! < 0.5 || s < 0 || dist[k]! > good.most) continue;
        const kg = s === k ? own[k]! : wanted[k]! * Math.min(1, (left[s]! - own[s]!) / asked[s]!);
        wanted[k]! -= kg;
        got[k]! += kg;
        paid[k]! += kg * dist[k]!;
        delivered[s]! += kg;
        if (s === k || kg <= 0) continue;
        places[s]!.sold[g]! += kg;
        places[k]!.bought[g]! += kg;
        if (kg > most[k]!) {
          most[k] = kg;
          places[k]!.from[g] = places[s]!.id;
        }
        for (let at = k; at !== s; ) {
          const { link, there } = ways[via[at]!]![way[at]!]!;
          (there ? link.there : link.back)[g]! += kg;
          at = via[at]!;
        }
      }
      for (let k = 0; k < P; k++) left[k] = Math.max(0, left[k]! - own[k]! - asked[k]!);
    }
    // What they do without costs them as much as the dearest they would have paid.
    const price = Float64Array.from(got, (kg, k) => (want[k]! > 0 ? (paid[k]! + Math.max(0, want[k]! - kg) * good.most) / want[k]! : dist[k]! < good.most ? dist[k]! : good.most));
    return { got, delivered, price };
  }
}
