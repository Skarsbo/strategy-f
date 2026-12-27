import { TypedMinHeap } from '../heap';
import { DRY, type HexMap } from '../map';
import { hash } from '../riverGeometry';
import { edgeId, type RoadLevel, type Travel } from './travel';

/**
 * The easiest ways between places, over land and water, and how use turns them
 * into paths and roads.
 *
 * Every edge between two tiles has a cost for each level of road: hours for
 * somebody walking or rowing, and man-days for a tonne of goods on packhorses,
 * carts or boats. Ways that are used get better, and better ways draw more
 * people, so traffic gathers into a few roads. Costs are for a typical summer.
 */

/** Work for each hour a tonne is under way (man-hours): ten packhorses with three men; carts on a real road; a cargo boat. */
const PACK_H = 4;
const CART_H = 1.6;
const BOAT_H = 1.4;
/** Where no horse gets through it is carried, 25 kg each. */
const PORTER_H = 40;
/** Loading or unloading a tonne at the shore (man-hours). */
const LOADING_H = 2;
export const DAY_H = 8;
/** The ground is never quite even: ways differ by up to this share more than the tiles tell, so that they don't run dead straight over a plain. */
const UNEVENNESS = 0.25;

/** Journeys a year that keep up a path, a bridleway and a cart road. */
const NEEDED: readonly number[] = [0, 10, 150, 600];
/** A road falls back a level when its use is below this share of what it takes to make it. */
const KEPT = 0.4;
/** How fast the wear follows the traffic, each time it is counted. */
const WEAR = 0.35;

/** What is counted: people's time (h), or work to carry a tonne (man-days). */
export type CostKind = 'time' | 'freight';
const KINDS: readonly CostKind[] = ['time', 'freight'];

/** The nearest of several places to every tile, and the way there. */
export interface Net {
  /** Index of the place (-1: none can be reached), the cost to it, and the hours. */
  owner: Int32Array;
  cost: Float64Array;
  hours: Float64Array;
  /** The next tile on the way to it (-1 at the place itself). */
  via: Int32Array;
  /** Tiles in the order they were reached, the nearest first. */
  order: Int32Array;
  reached: number;
}

/** The easiest way between two neighbouring places: where it passes from the one's land to the other's. */
export interface Crossing {
  a: number;
  b: number;
  cost: number;
  hours: number;
  /** The two tiles where they meet, on a's and on b's side. */
  i: number;
  j: number;
}

export class RoadNet {
  /** Costs by road level and edge; only for level 0 where there is water. */
  private readonly byLevel: Record<CostKind, Float32Array[]>;
  private readonly now: Record<CostKind, Float32Array>;
  private syncedTo: Uint8Array | null = null;
  private readonly heap = new TypedMinHeap(4096);

  constructor(
    private readonly map: HexMap,
    travel: Travel,
  ) {
    const edges = 3 * map.count;
    const tables = () => [0, 1, 2, 3].map(() => new Float32Array(edges).fill(Infinity));
    this.byLevel = { time: tables(), freight: tables() };
    this.now = { time: new Float32Array(edges), freight: new Float32Array(edges) };
    const summer = travel.untouched();
    /** Both directions alike: ways are walked out and home. */
    const both = (mode: 'foot' | 'horse' | 'boat', i: number, j: number, d: number, level: RoadLevel) => (summer.hours(mode, i, d, level) + summer.hours(mode, j, d + 3, level)) / 2;
    for (let i = 0; i < map.count; i++) {
      for (let d = 0; d < 3; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0) continue;
        const e = 3 * i + d;
        const uneven = 1 + UNEVENNESS * hash(i, d);
        const land = map.waterBody[i] === DRY && map.waterBody[j] === DRY;
        if (!land) {
          const h = both('boat', i, j, d, 0) * uneven;
          const shore = map.waterBody[i] === DRY || map.waterBody[j] === DRY;
          this.byLevel.time[0]![e] = h;
          this.byLevel.freight[0]![e] = (h * BOAT_H + (shore ? LOADING_H : 0)) / DAY_H;
          continue;
        }
        for (let level = 0; level < 4; level++) {
          const foot = both('foot', i, j, d, level as RoadLevel) * uneven;
          const horse = both('horse', i, j, d, level as RoadLevel) * uneven;
          this.byLevel.time[level]![e] = foot;
          this.byLevel.freight[level]![e] = Math.min(foot * PORTER_H, horse * (level === 3 ? CART_H : PACK_H)) / DAY_H;
        }
      }
    }
  }

  /** Go by these roads from now on. */
  sync(level: Uint8Array): void {
    if (this.syncedTo === level) return;
    for (const kind of KINDS) {
      const now = this.now[kind];
      const tables = this.byLevel[kind];
      for (let e = 0; e < now.length; e++) now[e] = tables[level[e]!]![e]!;
    }
    this.syncedTo = level;
  }

  /** Every tile's nearest place, by the easiest way (Dijkstra from all the places at once). */
  spread(kind: CostKind, places: readonly number[]): Net {
    const { map, heap } = this;
    const n = map.count;
    const w = this.now[kind];
    const time = this.now.time;
    const net: Net = {
      owner: new Int32Array(n).fill(-1),
      cost: new Float64Array(n).fill(Infinity),
      hours: new Float64Array(n),
      via: new Int32Array(n).fill(-1),
      order: new Int32Array(n),
      reached: 0,
    };
    const { owner, cost, hours, via, order } = net;
    places.forEach((tile, p) => {
      if (cost[tile] === 0) return;
      cost[tile] = 0;
      owner[tile] = p;
      heap.push(tile, 0);
    });
    const done = new Uint8Array(n);
    for (;;) {
      const i = heap.pop();
      if (i < 0) break;
      if (done[i]) continue;
      done[i] = 1;
      order[net.reached++] = i;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0 || done[j]) continue;
        const e = edgeId(i, j, d);
        const c = cost[i]! + w[e]!;
        if (c >= cost[j]!) continue;
        cost[j] = c;
        hours[j] = hours[i]! + time[e]!;
        owner[j] = owner[i]!;
        via[j] = i;
        heap.push(j, c);
      }
    }
    return net;
  }

  /** The easiest way between every two places whose land meets, of those numbered below `count`. */
  crossings(kind: CostKind, net: Net, count: number): Crossing[] {
    const { map } = this;
    const { owner, cost, hours } = net;
    const w = this.now[kind];
    const best = new Map<number, Crossing>();
    for (let i = 0; i < map.count; i++) {
      const a = owner[i]!;
      if (a < 0) continue;
      for (let d = 0; d < 3; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0) continue;
        const b = owner[j]!;
        if (b < 0 || b === a) continue;
        const e = 3 * i + d;
        const c = cost[i]! + w[e]! + cost[j]!;
        if (c === Infinity) continue;
        const key = Math.min(a, b) * count + Math.max(a, b);
        const known = best.get(key);
        if (known && known.cost <= c) continue;
        const h = hours[i]! + this.now.time[e]! + hours[j]!;
        best.set(key, a < b ? { a, b, cost: c, hours: h, i, j } : { a: b, b: a, cost: c, hours: h, i: j, j: i });
      }
    }
    return [...best.values()];
  }

  /** The tiles of a crossing, from one place to the other. */
  route(net: Net, c: Crossing): number[] {
    const tiles: number[] = [];
    for (let t = c.i; t >= 0; t = net.via[t]!) tiles.push(t);
    tiles.reverse();
    for (let t = c.j; t >= 0; t = net.via[t]!) tiles.push(t);
    return tiles;
  }

  /**
   * Send journeys along a net: `load` is how many start in each tile on the way
   * to its place. Adds them to the traffic of every edge they pass.
   */
  send(net: Net, load: Float64Array, traffic: Float64Array): void {
    const { map } = this;
    for (let k = net.reached - 1; k >= 0; k--) {
      const i = net.order[k]!;
      const to = net.via[i]!;
      if (to < 0 || load[i] === 0) continue;
      load[to]! += load[i]!;
      traffic[this.edgeBetween(map, i, to)]! += load[i]!;
    }
  }

  /** Journeys over a crossing, both halves of the way included in `load`. */
  sendAcross(c: Crossing, journeys: number, load: Float64Array, traffic: Float64Array): void {
    load[c.i]! += journeys;
    load[c.j]! += journeys;
    traffic[this.edgeBetween(this.map, c.i, c.j)]! += journeys;
  }

  private edgeBetween(map: HexMap, i: number, j: number): number {
    for (let d = 0; d < 6; d++) if (map.neighbors[i * 6 + d] === j) return edgeId(i, j, d);
    throw new Error(`tiles ${i} and ${j} are not neighbours`);
  }

  /** Let the traffic wear: ways much used become paths and roads, those no longer used grow over. Returns the new levels. */
  wear(use: Float32Array, level: Uint8Array, traffic: Float64Array): Uint8Array {
    const { map } = this;
    const next = level.slice();
    for (let i = 0; i < map.count; i++) {
      for (let d = 0; d < 3; d++) {
        const e = 3 * i + d;
        const u = (use[e]! += WEAR * (traffic[e]! - use[e]!));
        if (u < 0.01) use[e] = 0;
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0 || map.waterBody[i] !== DRY || map.waterBody[j] !== DRY) continue;
        let l = level[e]!;
        while (l < 3 && u >= NEEDED[l + 1]!) l++;
        while (l > 0 && u < KEPT * NEEDED[l]!) l--;
        next[e] = l;
      }
    }
    return next;
  }
}
