import { MinHeap } from '../heap';
import type { Link, Place } from './trade';

/**
 * Crafts and towns. Some people live by what they make or carry for others
 * instead of by a farm, and are paid in food. Work for them turns up where
 * customers come: people go to the place that has most to offer for the way
 * they must go (Harris and Wilson's model of shops and centres), so a place
 * with several craftsmen draws more customers, and more craftsmen. That, and
 * ships from abroad looking for the busiest good harbour, makes some meeting
 * places grow into towns; nobody decides which.
 *
 * Needs and days of work are my own estimates (PLAN.md, step F).
 */

export type CraftId = 'smith' | 'shoemaker' | 'shipwright' | 'merchant' | 'innkeeper' | 'trapper';

export interface CraftInfo {
  id: CraftId;
  name: string;
  plural: string;
  /** Lives alone in the woods, not in the place he sells to. */
  away?: true;
}

export const CRAFTS: readonly CraftInfo[] = [
  { id: 'smith', name: 'smith', plural: 'smiths' },
  { id: 'shoemaker', name: 'shoemaker or comb maker', plural: 'shoemakers and comb makers' },
  { id: 'shipwright', name: 'boatbuilder', plural: 'boatbuilders' },
  { id: 'merchant', name: 'merchant or boatman', plural: 'merchants and boatmen' },
  { id: 'innkeeper', name: 'brewer or innkeeper', plural: 'brewers and innkeepers' },
  { id: 'trapper', name: 'trapper', plural: 'trappers', away: true },
];
export const CRAFT_INDEX = Object.fromEntries(CRAFTS.map((c, k) => [c.id, k])) as Record<CraftId, number>;

/** A craftsman's household lives by so many days of paid work a year. */
export const DAYS_A_HOUSEHOLD = 300;

/** Shoes, harness, combs, turned bowls: work bought for each person in a year (days), and how far people go for it (hours, to a third). */
const LEATHER_DAYS = 1.5;
const LEATHER_H = 6;
/** Boats: work a year for each farm by the water (one of 100 days every 20 years, and repairs), and how far people go for one. */
const BOAT_DAYS = 6;
const BOAT_H = 8;
/** Share of the carrying between places done by merchants and boatmen; the farmers do the rest themselves. */
const CARRIED_FOR_PAY = 0.7;
/** Share of the furs taken by people who do nothing else; farmers and their sons take the rest in winter. */
const TRAPPERS_SHARE = 0.4;
/** Beer, bread, beds and washing: for each day of other paid work in the place, and each journey there. */
const SERVICE_SHARE = 0.12;
const SERVICE_TRIP_DAYS = 0.08;
/** How much more a place with more craftsmen draws: (this + households) to the power. */
const DRAW_FROM = 3;
const DRAW_POWER = 1.35;
/** Work customers give at each visit (days). */
const DAYS_A_TRIP = 1.5;
/** Work for hire settles over some years. */
const SETTLES = 1 / 3;

/** Ships from abroad: one a year for so many people on the island, once they have been there some years. */
const PEOPLE_A_SHIP = 900;
const FIRST_SHIP_YEARS = 12;
/** They go where the most people live within these hours; no ship comes on purpose for less than this many calls a year. */
const SHIP_REACH_H = 15;
const FEWEST_CALLS = 1;
const HARBOUR_POWER = 1.6;
/** A harbour needs a landing at least this good (0–1). */
const HARBOUR = 0.25;
/** Unloading, trading, repairs and feeding the crew: paid work for each ship (days), by craft. */
const CALL_DAYS: Partial<Record<CraftId, number>> = { merchant: 110, shipwright: 25, innkeeper: 35, smith: 10, shoemaker: 20 };

/** What work there is at a place. */
export interface Workplace {
  people: number;
  /** Farms by the water. */
  boats: number;
  /** Iron tools made here last year, as work (days). */
  forged: number;
  /** Furs taken in the district last year, as work (days). */
  trapped: number;
  /** How good the harbour is, 0–1; 0 away from the sea. */
  landing: number;
  /** Oak and pine for boats near by, 0–1. */
  timber: number;
}

/** Hours between all places along the links, and the link by which one comes to b from a. */
export interface Distances {
  hours: Float64Array;
  via: Int32Array;
}

export function distances(places: readonly Place[], links: readonly Link[]): Distances {
  const P = places.length;
  const index = new Map(places.map((p, k) => [p.id, k]));
  const out: { to: number; hours: number; link: number }[][] = places.map(() => []);
  links.forEach((l, k) => {
    const [a, b] = [index.get(l.a), index.get(l.b)];
    if (a === undefined || b === undefined) return;
    out[a]!.push({ to: b, hours: l.hours, link: k });
    out[b]!.push({ to: a, hours: l.hours, link: k });
  });
  const hours = new Float64Array(P * P).fill(Infinity);
  const via = new Int32Array(P * P).fill(-1);
  for (let s = 0; s < P; s++) {
    const heap = new MinHeap();
    hours[s * P + s] = 0;
    heap.push(s, 0);
    for (let k = heap.pop(); k !== undefined; k = heap.pop()) {
      const h = hours[s * P + k]!;
      for (const o of out[k]!) {
        if (h + o.hours >= hours[s * P + o.to]!) continue;
        hours[s * P + o.to] = h + o.hours;
        via[s * P + o.to] = o.link;
        heap.push(o.to, h + o.hours);
      }
    }
  }
  return { hours, via };
}

/** Calls of ships from abroad this year at each place. */
export function shipCalls(places: readonly Place[], at: readonly Workplace[], d: Distances, islandYears: number): number[] {
  const P = places.length;
  const people = at.reduce((a, w) => a + w.people, 0);
  const ships = islandYears < FIRST_SHIP_YEARS ? 0 : people / PEOPLE_A_SHIP;
  const draw = places.map((p, k) => {
    const w = at[k]!;
    if (w.landing < HARBOUR) return 0;
    let market = 0;
    for (let j = 0; j < P; j++) market += at[j]!.people * Math.exp(-d.hours[k * P + j]! / SHIP_REACH_H);
    return w.landing * market * (DRAW_FROM + households(p)) ** HARBOUR_POWER;
  });
  // Skippers don't call where hardly anybody else does.
  for (;;) {
    const sum = draw.reduce((a, b) => a + b, 0);
    if (sum <= 0) return draw.map(() => 0);
    const calls = draw.map((v) => (ships * v) / sum);
    let least = -1;
    calls.forEach((c, k) => {
      if (c > 0 && c < FEWEST_CALLS && (least < 0 || c < calls[least]!)) least = k;
    });
    if (least < 0) return calls;
    draw[least] = 0;
  }
}

/** Craftsmen's households in the place itself. */
export function households(p: Place): number {
  return p.crafts.reduce((a, b, c) => a + (CRAFTS[c]!.away ? 0 : b), 0);
}

/** Share out this year's paid work among the places (Place.work), and send the customers on their way (Link.trips). */
export function shareWork(places: readonly Place[], links: readonly Link[], at: readonly Workplace[], d: Distances): void {
  const P = places.length;
  const wanted = places.map((p, k) => CRAFTS.map(({ id }) => p.ships * (CALL_DAYS[id] ?? 0) + (id === 'smith' ? at[k]!.forged : id === 'trapper' ? TRAPPERS_SHARE * at[k]!.trapped : 0)));
  const trips = new Float64Array(P);
  const index = new Map(places.map((p, k) => [p.id, k]));
  for (const l of links) l.trips = 0;

  const customers = (craft: CraftId, demand: (w: Workplace) => number, reachH: number, fits: (w: Workplace) => number) => {
    const c = CRAFT_INDEX[craft];
    const draw = places.map((p, k) => fits(at[k]!) * (DRAW_FROM + households(p)) ** DRAW_POWER);
    const pull = new Float64Array(P);
    for (let i = 0; i < P; i++) {
      const days = demand(at[i]!);
      if (days <= 0) continue;
      let sum = 0;
      for (let j = 0; j < P; j++) sum += pull[j] = draw[j]! * Math.exp(-d.hours[i * P + j]! / reachH);
      if (sum <= 0) continue;
      for (let j = 0; j < P; j++) {
        const part = (days * pull[j]!) / sum;
        if (part <= 0) continue;
        wanted[j]![c]! += part;
        const n = part / DAYS_A_TRIP;
        trips[j]! += n;
        if (i === j || n < 1) continue;
        for (let k = j; k !== i; ) {
          const l = links[d.via[i * P + k]!]!;
          l.trips += n;
          k = index.get(places[k]!.id === l.a ? l.b : l.a)!;
        }
      }
    }
  };
  customers('shoemaker', (w) => LEATHER_DAYS * w.people, LEATHER_H, () => 1);
  customers('shipwright', (w) => BOAT_DAYS * w.boats, BOAT_H, (w) => (w.landing > 0 ? (0.2 + 0.8 * w.timber) * (0.3 + 0.7 * w.landing) : 0));

  // Carrying goods is work for those at either end, mostly where there are merchants already.
  const m = CRAFT_INDEX.merchant;
  for (const l of links) {
    const [a, b] = [index.get(l.a), index.get(l.b)];
    if (a === undefined || b === undefined) continue;
    const kg = l.there.reduce((x, y) => x + y, 0) + l.back.reduce((x, y) => x + y, 0);
    const days = (CARRIED_FOR_PAY * kg * l.days) / 1000;
    const [wa, wb] = [(DRAW_FROM + households(places[a]!)) ** DRAW_POWER, (DRAW_FROM + households(places[b]!)) ** DRAW_POWER];
    wanted[a]![m]! += (days * wa) / (wa + wb);
    wanted[b]![m]! += (days * wb) / (wa + wb);
  }
  places.forEach((p, k) => {
    const others = wanted[k]!.reduce((x, y, c) => x + (CRAFTS[c]!.away ? 0 : y), 0);
    wanted[k]![CRAFT_INDEX.innkeeper]! += SERVICE_SHARE * others + SERVICE_TRIP_DAYS * trips[k]!;
    wanted[k]!.forEach((days, c) => (p.work[c]! += SETTLES * (days - p.work[c]!)));
  });
}
