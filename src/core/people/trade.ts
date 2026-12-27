import { MinHeap } from '../heap';
import { DRY, type HexMap } from '../map';
import { clamp, smoothstep } from '../math';
import type { Resources } from '../resources';
import type { Rng } from '../rng';
import type { TileCentres } from '../squareGrid';
import { CLOTH_PER_COW, effort, FOODS, GOOD_BY_ID, GOOD_INDEX, type GoodId, type GoodInfo, GOODS, IRON_PER_TOOL, LandOffers, SHEEP } from './goods';
import type { LandValues } from './land';
import { placeName } from './placeNames';
import { type Crossing, DAY_H, type Net, RoadNet } from './roads';
import type { Travel } from './travel';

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
 * and roads (RoadNet). Prices are in days of work: buyers pay with whatever
 * they make themselves.
 */

export interface Place {
  id: number;
  tile: number;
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
}

/** The easiest way to carry goods between two neighbouring places, and what went along it last year. */
export interface Link {
  /** Place ids. */
  a: number;
  b: number;
  /** Work to carry a tonne (man-days), and hours on the way. */
  days: number;
  hours: number;
  tiles: number[];
  /** Goods from a to b, and from b to a (kg), by good. */
  there: number[];
  back: number[];
}

/** Everything about trade and roads that changes, as plain data. */
export interface TradeState {
  places: Place[];
  nextPlace: number;
  links: Link[];
  /** The place each tile belongs to (id; -1: none). */
  placeOf: Int16Array;
  /** Per edge between tiles (edgeId): journeys a year, and the road they have worn (RoadLevel). */
  use: Float32Array;
  road: Uint8Array;
  /** Length of paths, bridleways and cart roads (km). */
  km: [number, number, number];
  /** How often the ways have been counted. */
  surveys: number;
}

/** What the farms of a district have and need this year: from Farms. */
export interface Harvest {
  tile: number;
  people: number;
  herd: number;
  /** Food made (Mcal), needed, and still missing after the harvest; and what could be spared from the stores. */
  grain: number;
  meat: number;
  fish: number;
  need: number;
  missing: number;
  spare: number;
}

/** The ways are looked over, places founded and roads worn every so many years. */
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
/** Goods on one horse, or in a man's share of a boat (kg). */
const LOAD_KG = 100;

/** Goods lose this share of their worth for every day on the way: the traders' time, and risk. */
const LOSS_A_DAY = 0.06;
/** Buyers look for another seller this many times when the first has sold out. */
const ROUNDS = 10;
/** Help for the hungry: food is brought from this many days of carrying a kg at the most. */
const RELIEF_MOST = 0.09;

/** A smith takes this much more work where few people live (people for half of it). */
const SMITH_PEOPLE = 60;
/** Tools a district can make for each of its people (kg a year). */
const TOOLS_EACH = 8;
/** Before there is any trade: work for clothes, tools, salt and so on (days a person and year). */
export const UPKEEP_ALONE = 18;

/** The ways of a survey: to the nearest place, for people and for goods, and between places for goods (in the order of the links). */
interface Ways {
  time: Net;
  freight: Net;
  crossings: Crossing[];
}

const G = GOODS.length;
const zeros = () => new Array<number>(G).fill(0);

export class Trade {
  private readonly offers: LandOffers;
  private netCache: RoadNet | null = null;
  /** Share of sheep among the livestock, by tile. */
  private readonly sheep: Float32Array;

  constructor(
    private readonly map: HexMap,
    private readonly tileKm: number,
    private readonly land: LandValues,
    resources: Resources,
    private readonly travel: Travel,
    private readonly pos: TileCentres,
    private readonly rng: Rng,
  ) {
    this.offers = new LandOffers(map, land, resources);
    this.sheep = new Float32Array(map.count);
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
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
    const edges = 3 * this.map.count;
    return { places: [], nextPlace: 0, links: [], placeOf: new Int16Array(this.map.count).fill(-1), use: new Float32Array(edges), road: new Uint8Array(edges), km: [0, 0, 0], surveys: 0 };
  }

  private get net(): RoadNet {
    return (this.netCache ??= new RoadNet(this.map, this.travel));
  }

  /** Whether people here keep more sheep, or more cattle: the share of sheep. */
  sheepShare(tile: number): number {
    return this.sheep[tile]!;
  }

  found(t: TradeState, tile: number, year: number): Place {
    const id = t.nextPlace++;
    const name = placeName(this.map, tile, new Set(t.places.map((p) => p.name)), this.rng.fork(`place ${id}`));
    const place: Place = {
      id, tile, founded: year, name, farms: 0, people: 0, offer: zeros(), effort: zeros(), need: zeros(), made: zeros(), bought: zeros(), sold: zeros(),
      price: GOODS.map((g) => g.most), from: new Array<number>(G).fill(-1), upkeep: UPKEEP_ALONE,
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
   * The year's trade, after the harvest. Returns for each farm what it gets
   * (above 0) or gives (below) to help the hungry (Mcal).
   */
  autumn(t: TradeState, year: number, farms: readonly Harvest[]): Float64Array {
    const survey = year % SURVEY_YEARS === 0 || !t.links.length;
    let ways: Ways | null = null;
    if (survey) ways = this.survey(t, year, farms);
    const relief = this.exchange(t, farms);
    if (ways) this.journeys(t, ways, farms);
    return relief;
  }

  // ---- Places and the ways between them --------------------------------------------

  private survey(t: TradeState, year: number, farms: readonly Harvest[]): Ways {
    const { net } = this;
    t.surveys++;
    net.sync(t.road);
    let tiles = t.places.map((p) => p.tile);
    let time = net.spread('time', tiles);
    if (this.changePlaces(t, year, farms, time)) {
      tiles = t.places.map((p) => p.tile);
      time = net.spread('time', tiles);
    }
    for (let i = 0; i < this.map.count; i++) t.placeOf[i] = time.owner[i]! < 0 ? -1 : t.places[time.owner[i]!]!.id;

    const freight = net.spread('freight', tiles);
    const crossings = net.crossings('freight', freight, tiles.length);
    t.links = crossings.map((c) => ({
      a: t.places[c.a]!.id,
      b: t.places[c.b]!.id,
      days: c.cost,
      hours: c.hours,
      tiles: net.route(freight, c),
      there: zeros(),
      back: zeros(),
    }));
    this.lookOverLand(t, time);
    return { time, freight, crossings };
  }

  /** New places where many farms are far from any, and the end of those nobody comes to. */
  private changePlaces(t: TradeState, year: number, farms: readonly Harvest[], net: Net): boolean {
    const { xs, ys, minX, minY } = this.pos;
    const { places } = t;
    const count = new Array<number>(places.length).fill(0);
    const owner = farms.map((f) => net.owner[f.tile]!);
    const hours = farms.map((f) => net.hours[f.tile]!);
    for (const p of owner) if (p >= 0) count[p]!++;
    const col = (i: number) => 1 + Math.floor((xs[i]! - minX) / CELL_KM);
    const row = (i: number) => 1 + Math.floor((ys[i]! - minY) / CELL_KM);
    const COLS = 4096;
    const before = places.length;
    let changed = false;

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
      changed = true;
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

    const kept = places.filter((p, k) => k >= before || count[k]! >= TOO_FEW || year - p.founded < 10 || places.length === 1);
    if (kept.length < places.length) {
      t.places = kept;
      changed = true;
    }
    return changed;
  }

  private meetingTile(t: TradeState, net: Net, x: number, y: number): number {
    const { map, land } = this;
    const { xs, ys } = this.pos;
    let best = -1;
    let most = 0;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
      const km = Math.hypot(xs[i]! - x, ys[i]! - y);
      if (km > 3 * CELL_KM || (net.owner[i]! >= 0 && net.hours[i]! < APART_H)) continue;
      if (t.places.some((p) => Math.hypot(xs[i]! - xs[p.tile]!, ys[i]! - ys[p.tile]!) < APART_KM)) continue;
      let ways = 0;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j >= 0) ways += t.use[d < 3 ? 3 * i + d : 3 * j + d - 3]!;
      }
      const worth = Math.exp(-((km / CELL_KM) ** 2)) * (0.4 + land.value.landing[i]!) * (0.5 + 0.5 * land.freshWater[i]!) * (1 + 0.25 * Math.log(1 + ways / 20)) * (0.3 + 0.7 * smoothstep(0, 0.3, land.ploughable[i]!));
      if (worth > most) [best, most] = [i, worth];
    }
    return best;
  }

  /** What the land around each place offers: its best spots for each good, and those nearly as good. */
  private lookOverLand(t: TradeState, net: Net): void {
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

  private exchange(t: TradeState, farms: readonly Harvest[]): Float64Array {
    const { places, links } = t;
    const index = new Map(places.map((p, k) => [p.id, k]));
    const P = places.length;
    const at = farms.map((f) => index.get(t.placeOf[f.tile]!) ?? -1);
    const sum = () => new Float64Array(P);
    const [people, wool, need, missing, spare] = [sum(), sum(), sum(), sum(), sum()];
    const food = { grain: sum(), meat: sum(), fish: sum() };
    for (const p of places) p.farms = 0;
    farms.forEach((f, i) => {
      const k = at[i]!;
      if (k < 0) return;
      places[k]!.farms++;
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
    for (const id of ['salt', 'timber', 'tar', 'pots', 'stones'] as const) land(GOOD_BY_ID[id]);
    // Smiths work where iron is cheap and customers many.
    const { tools, iron } = GOOD_BY_ID;
    const smithing = Float64Array.from(places, (p) => tools.days * (1 + SMITH_PEOPLE / Math.max(5, p.people)) + IRON_PER_TOOL * p.price[ironG]!);
    // They take on as much as the iron they could get last year allows, and a little more.
    const forge = Float64Array.from(places, (_, k) => Math.min(people[k]! * TOOLS_EACH, people[k]! * tools.need + (1.3 * lastIron[k]!) / IRON_PER_TOOL));
    this.record(places, tools, market.deal(tools, each(tools), forge, smithing), each(tools));
    const forIron = Float64Array.from(places, (p) => p.made[GOOD_INDEX.tools]! * IRON_PER_TOOL);
    const prices = market.deal(iron, forIron, Float64Array.from(places, (p) => p.offer[ironG]!), Float64Array.from(places, (p) => p.effort[ironG]!));
    this.record(places, iron, prices, forIron);

    for (const p of places) {
      let days = 0;
      for (const good of GOODS) if (!good.mcal && good !== iron) days += good.need * p.price[GOOD_INDEX[good.id]]!;
      // Prices settle over a few years.
      p.upkeep += (days - p.upkeep) / 3;
    }
    return this.relief(places, farms, at, market, missing, spare);
  }

  private record(places: readonly Place[], good: GoodInfo, deal: Deal, want: Float64Array, made?: Float64Array): void {
    const g = GOOD_INDEX[good.id];
    places.forEach((p, k) => {
      p.need[g] = want[k]!;
      p.made[g] = made ? made[k]! : deal.delivered[k]!;
      p.price[g] = deal.price[k]!;
    });
  }

  /** Those with food to spare help the hungry, the nearest first. */
  private relief(places: readonly Place[], farms: readonly Harvest[], at: readonly number[], market: Market, missing: Float64Array, spare: Float64Array): Float64Array {
    const out = new Float64Array(farms.length);
    const grain = GOOD_BY_ID.grain;
    const kg = (mcal: Float64Array) => mcal.map((m) => m / grain.mcal!);
    const deal = market.deal({ ...grain, most: RELIEF_MOST }, kg(missing), kg(spare), new Float64Array(spare.length));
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
      else if (f.spare > 0) out[i] = (-f.spare * deal.delivered[k]! * grain.mcal!) / spare[k]!;
    });
    return out;
  }

  // ---- Journeys and roads ---------------------------------------------------------------

  private journeys(t: TradeState, ways: Ways, farms: readonly Harvest[]): void {
    const { net, map } = this;
    const traffic = new Float64Array(3 * map.count);
    // People: errands to their own place, visits to the next.
    let load = new Float64Array(map.count);
    for (const f of farms) load[f.tile]! += ERRANDS;
    const { places } = t;
    for (const c of net.crossings('time', ways.time, places.length)) {
      const visits = VISITS * Math.min(places[c.a]!.people, places[c.b]!.people) * Math.exp(-c.hours / VISIT_H);
      if (visits >= 1) net.sendAcross(c, visits, load, traffic);
    }
    net.send(ways.time, load, traffic);
    // Goods.
    load = new Float64Array(map.count);
    const total = (kg: readonly number[]) => kg.reduce((a, b) => a + b, 0);
    ways.crossings.forEach((c, k) => {
      const l = t.links[k]!;
      const loads = (total(l.there) + total(l.back)) / LOAD_KG;
      if (loads > 0) net.sendAcross(c, loads, load, traffic);
    });
    net.send(ways.freight, load, traffic);
    t.road = net.wear(t.use, t.road, traffic);
    t.km = [0, 0, 0];
    for (const level of t.road) if (level > 0) t.km[level - 1]! += this.tileKm;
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
