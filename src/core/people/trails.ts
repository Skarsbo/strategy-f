import { BucketQueue } from '../heap';
import { smoothstep } from '../math';
import type { Ground, GroundGrid } from './ground';
import { BRIDGE_H, FERRY_H, fordHours, BRIDGE_FLOW, hoursPerKm } from './travel';

/**
 * The trails people wear, and the easiest ways over the ground and the water.
 *
 * Nobody plans a trail. Everybody takes the easiest way there is to where they are
 * going (Dijkstra over the squares of Ground), and every journey makes the squares it
 * passes a little easier to walk on. So the next traveller who is going roughly the
 * same way joins in, and the ways of many people gather into a few. How worn a
 * way is is a number that rises and falls slowly; "footpath" and "cart track" are
 * only names for how much it is used (`levelOf`).
 */

/** The ways that are worn: every step between two places on the grid with journeys along it, by key (see `stepKey`), in rising order. */
export interface Trails {
  steps: Int32Array;
  /** Journeys a year, evened out over the years. */
  use: Float32Array;
}

/** What is counted: people's time (h), or work to carry a tonne (man-days). */
export type CostKind = 'time' | 'freight';

/** Two places' lands meet here: the easiest way between them. */
export interface Crossing {
  /** Numbers of the two sources, a < b, and the nodes where they meet, on a's and b's side. */
  a: number;
  b: number;
  cost: number;
  i: number;
  j: number;
}

export interface SpreadOptions {
  /** Go no further than this (in the cost counted). */
  limit?: number;
  /** Stop once all of these are reached, but not before `least`. */
  goals?: readonly number[];
  least?: number;
  /** Whether they may go by boat (default true). */
  boats?: boolean;
}

/** Journeys a year that make a way half as good as it can get. */
const HALF_WORN = 40;
/** Share of the way from how much a step has been used to how much it is used now, each year. */
const WEAR = 0.134;
/** A new way takes time to be found and trodden: it grows by no more than this in a year (times what it was, and journeys). */
const GROWTH = 1.4;
const FIRST = 1.5;
/** Steps used less than this (journeys a year) are forgotten. */
const OVERGROWN = 0.2;
/** Streams get stepping stones, then a bridge, and big rivers a ferry, as so many people pass (journeys a year). */
const BRIDGED: [number, number] = [30, 150];
/** Ways are good enough for carts, more and more, between these (journeys a year). */
const CARTS: [number, number] = [300, 1000];

/** What ways are called and drawn as, from so many journeys a year. Only names: nothing depends on them. */
export const TRAIL_KINDS = [
  { use: 6, name: 'faint trace' },
  { use: 10, name: 'footpath' },
  { use: 150, name: 'pack trail' },
  { use: 600, name: 'cart track' },
  { use: 1000, name: 'wagon road' },
] as const;

export function trailName(use: number): string {
  let name: string = TRAIL_KINDS[0].name;
  for (const k of TRAIL_KINDS) if (use >= k.use) name = k.name;
  return name;
}

/** Journeys a year from which a way counts as a footpath, a pack trail and a cart track for the tiles it passes. */
export const NEEDED: readonly number[] = [0, 10, 150, 600];

export function levelOf(use: number): 0 | 1 | 2 | 3 {
  return use >= NEEDED[3]! ? 3 : use >= NEEDED[2]! ? 2 : use >= NEEDED[1]! ? 1 : 0;
}

/** Work for each hour a tonne is under way (man-hours): ten packhorses with three men; carts on a good road; a cargo boat. */
const PACK_H = 4;
const CART_H = 1.6;
const BOAT_H = 1.4;
/** Packhorses sink in the bog: this many times the work, until there is a trodden way. */
const PACK_IN_BOG = 3;
const BOGGY = 0.3;
/** Loading or unloading a tonne at the shore (man-hours). */
const LOADING_H = 2;
export const DAY_H = 8;
/** A landing much used has a place cleared of stones to draw the boats up: this share less trouble. */
const GOOD_LANDING = 0.3;

/** Steps to the squares around: the eight next to it, then the eight a knight's move away, so that ways needn't run in eight directions only. */
const DX = [1, -1, 0, 0, 1, -1, 1, -1, 2, 2, -2, -2, 1, -1, 1, -1];
const DY = [0, 0, 1, -1, 1, 1, -1, -1, 1, -1, 1, -1, 2, 2, -2, -2];
/** The two squares a slanting step passes between (numbers of steps): the corner's, or those a knight's move cuts through. */
const SIDE_A = [-1, -1, -1, -1, 0, 1, 0, 1, 0, 0, 1, 1, 2, 2, 3, 3];
const SIDE_B = [-1, -1, -1, -1, 2, 2, 3, 3, 4, 6, 5, 7, 4, 5, 6, 7];
/** Forward steps (to a higher number on the grid), by which a step is known. */
const FORWARD = [0, 2, 4, 5, 8, 10, 12, 13] as const;
/** By step: which of Ground.rows it leads to (-1: its own row). */
const ROW = DY.map((dy) => (dy === 0 ? -1 : dy < 0 ? dy + 2 : dy + 1));
const FORWARD_OF = DX.map((_, m) => (FORWARD as readonly number[]).indexOf(m));

/** Slopes are looked up in steps of 1/SLOPES, up to SLOPE_MOST. */
const SLOPES = 1000;
const SLOPE_MOST = 2;

/** What kind of step a key stands for, and between which grid numbers: over land; into a boat (b: -1); or between water tiles (a: tile, b: direction). */
export type Step = { kind: 'land'; a: number; b: number } | { kind: 'dock'; a: number } | { kind: 'water'; tile: number; d: number };

/** Keys: 8 × grid number + forward step for land; then one for each square's way into a boat; then 3 for each water tile. */
export function stepOf(grid: GroundGrid, key: number): Step {
  const n = grid.width * grid.height;
  if (key < 8 * n) {
    const a = Math.floor(key / 8);
    const m = FORWARD[key % 8]!;
    return { kind: 'land', a, b: a + DY[m]! * grid.width + DX[m]! };
  }
  if (key < 9 * n) return { kind: 'dock', a: key - 8 * n };
  return { kind: 'water', tile: Math.floor((key - 9 * n) / 3), d: (key - 9 * n) % 3 };
}

/** Length of a step over land (km). */
export function stepKm(grid: GroundGrid, key: number): number {
  const m = FORWARD[key % 8]!;
  return grid.cellKm * Math.hypot(DX[m]!, DY[m]!);
}

export function noTrails(): Trails {
  return { steps: new Int32Array(0), use: new Float32Array(0) };
}

/** Per node: height, half the hours a km takes here on level ground, half the hours to cross its stream, and the cost of getting here. */
const REC = 4;

const SETTLED = 1;
const WANTED = 2;

/** The steps as typed arrays, for the innermost loop: which of five rows, and how far along it. */
const DOWN = Int8Array.from(DY, (dy) => dy + 2);
const RIGHT = Int8Array.from(DX);

export class Ways {
  /** What the last spread found, by node: the source it belongs to and the cost from there (Infinity: not reached). */
  readonly owner: Int32Array;
  private readonly via: Int32Array;
  /** SETTLED: the last spread got here; WANTED: it is a goal. */
  private readonly mark: Uint8Array;
  private readonly rec: Float32Array;
  /** Nodes with a cost, in the order they got one; nodes settled, the nearest first. */
  private readonly seen: Int32Array;
  private seenCount = 0;
  private readonly order: Int32Array;
  private orderCount = 0;
  private readonly load: Float32Array;
  private readonly queue = new BucketQueue();
  private kind: CostKind | null = null;
  /** Journeys a year through each square, and the squares with any. */
  private readonly passing: Float32Array;
  private worn: number[] = [];
  private trails: Trails | null = null;
  /** By step: offset on the grid, km, and slope units per metre of climb. */
  private readonly offset: Int32Array;
  private readonly km: Float64Array;
  private readonly perMetre: Float64Array;
  /** Hours a km takes on a slope, both ways averaged. */
  private readonly slope: Float32Array;

  constructor(readonly ground: Ground) {
    const n = ground.nodes;
    this.owner = new Int32Array(n).fill(-1);
    this.via = new Int32Array(n).fill(-1);
    this.mark = new Uint8Array(n);
    this.rec = new Float32Array(REC * n).fill(Infinity);
    for (let i = 0; i < ground.squares; i++) this.rec[REC * i] = ground.ground[i]!;
    this.seen = new Int32Array(n);
    this.order = new Int32Array(n);
    this.load = new Float32Array(n);
    this.passing = new Float32Array(ground.squares);
    const { width, cellKm } = ground.grid;
    this.offset = Int32Array.from(DX, (dx, m) => DY[m]! * width + dx);
    this.km = Float64Array.from(DX, (dx, m) => cellKm * Math.hypot(dx, DY[m]!));
    this.perMetre = this.km.map((km) => SLOPES / (1000 * km));
    this.slope = Float32Array.from({ length: SLOPES * SLOPE_MOST + 1 }, (_, k) => (hoursPerKm(k / SLOPES) + hoursPerKm(-k / SLOPES)) / 2);
  }

  // ---- What it costs --------------------------------------------------------------

  /** Go by these trails from now on. */
  sync(trails: Trails): void {
    if (this.trails === trails) return;
    this.trails = trails;
    this.kind = null;
    const { passing, ground } = this;
    for (const i of this.worn) passing[i] = 0;
    this.worn = [];
    const add = (i: number, n: number) => {
      if (i < 0) return;
      if (passing[i] === 0) this.worn.push(i);
      passing[i]! += n;
    };
    const land = 8 * ground.grid.width * ground.grid.height;
    trails.steps.forEach((key, k) => {
      // Somebody passing through a square takes two steps: one in, one out.
      const n = trails.use[k]! / 2;
      if (key >= land) {
        if (key < (land / 8) * 9) add(ground.landAt(key - land), n);
        return;
      }
      const a = Math.floor(key / 8);
      const m = FORWARD[key % 8]!;
      add(ground.landAt(a), n);
      add(ground.landAt(a + this.offset[m]!), n);
      if (m >= 8) {
        add(ground.landAt(a + this.offset[SIDE_A[m]!]!), n);
        add(ground.landAt(a + this.offset[SIDE_B[m]!]!), n);
      }
    });
  }

  /** Journeys a year through a square. */
  usedAt(i: number): number {
    return this.passing[i]!;
  }

  /** Half the hours for a km of level ground here. */
  private pace(i: number): number {
    const use = this.passing[i]!;
    const wild = this.ground.going[i]!;
    return 0.5 / (wild + ((1 - wild) * use) / (use + HALF_WORN));
  }

  /** Half the hours to get across the stream here. */
  private across(i: number): number {
    const ford = this.ground.ford[i]!;
    if (ford === 0) return 0;
    const built = Math.min(ford, ford >= RAFT ? FERRY_H : BRIDGE_H);
    return 0.5 * (ford + (built - ford) * smoothstep(...BRIDGED, this.passing[i]!));
  }

  /** Man-days for a tonne in each hour under way over land. */
  private haul(i: number): number {
    const use = this.passing[i]!;
    const bog = this.ground.going[i]! < BOGGY ? 1 + ((PACK_IN_BOG - 1) * HALF_WORN) / (use + HALF_WORN) : 1;
    return (PACK_H * bog + (CART_H - PACK_H * bog) * smoothstep(...CARTS, use)) / DAY_H;
  }

  /** From a square out to its water, or in from it. */
  private dockCost(i: number, kind: CostKind): number {
    const use = this.passing[i]!;
    const hours = this.ground.dockHours[i]! * (1 - (GOOD_LANDING * use) / (use + HALF_WORN));
    return kind === 'time' ? hours : (hours * BOAT_H + LOADING_H) / DAY_H;
  }

  private prepare(kind: CostKind): void {
    if (this.kind === kind) return;
    this.kind = kind;
    const { rec } = this;
    const pack = PACK_H / DAY_H;
    for (let i = 0; i < this.ground.squares; i++) {
      const going = this.ground.going[i]!;
      // Water is out of reach (Infinity) on foot.
      if (going === 0) continue;
      if (this.passing[i] === 0 && going >= BOGGY) {
        const haul = kind === 'time' ? 1 : pack;
        rec[REC * i + 1] = (0.5 * haul) / going;
        rec[REC * i + 2] = 0.5 * haul * this.ground.ford[i]!;
        continue;
      }
      const haul = kind === 'time' ? 1 : this.haul(i);
      rec[REC * i + 1] = this.pace(i) * haul;
      rec[REC * i + 2] = this.across(i) * haul;
    }
  }

  /** The least any step can cost. */
  private least(kind: CostKind): number {
    const { ground } = this;
    let row = Infinity;
    for (const h of ground.rowHours) row = Math.min(row, h);
    const walk = ground.grid.cellKm * this.slope.reduce((a, b) => Math.min(a, b));
    return kind === 'time' ? Math.min(walk, row, 0.1) : Math.min(walk * CART_H, row * BOAT_H, LOADING_H) / DAY_H;
  }
  private readonly shortest: Partial<Record<CostKind, number>> = {};

  // ---- The easiest ways ---------------------------------------------------------------

  /** The easiest way to every node from the nearest of several sources (Dijkstra from all of them at once). */
  spread(kind: CostKind, sources: readonly number[], o: SpreadOptions = {}): void {
    this.forget();
    this.prepare(kind);
    const { ground, rec, via, owner, mark, seen, order, queue, km, perMetre, slope } = this;
    const { squares, rows, dock, shore, shoreStart, rowTo, rowHours } = ground;
    const { limit = Infinity, least = 0, goals, boats = true } = o;
    const rowing = kind === 'time' ? 1 : BOAT_H / DAY_H;
    const steepest = SLOPES * SLOPE_MOST;
    let seenCount = 0;
    let orderCount = 0;
    let left = goals ? 0 : -1;
    for (const g of goals ?? []) {
      if (g < 0 || mark[g]) continue;
      mark[g] = WANTED;
      left++;
    }
    queue.reset((this.shortest[kind] ??= this.least(kind)));
    sources.forEach((s, k) => {
      if (s < 0 || owner[s]! >= 0) return;
      owner[s] = k;
      rec[REC * s + 3] = 0;
      seen[seenCount++] = s;
      queue.push(s, 0);
    });
    /** Between water and shore; returns 1 if j hadn't been seen before. */
    const reach = (j: number, cost: number, from: number): number => {
      const k = REC * j + 3;
      const before = rec[k]!;
      if (cost >= before) return 0;
      rec[k] = cost;
      via[j] = from;
      queue.push(j, cost);
      return before === Infinity ? 1 : 0;
    };
    // The five rows of squares around one: where each has the square at the same x.
    const row = new Int32Array(5);
    for (;;) {
      const i = queue.pop();
      if (i < 0) break;
      if (mark[i]! & SETTLED) continue;
      const cost = rec[REC * i + 3]!;
      if (queue.early(cost)) {
        queue.push(i, cost);
        continue;
      }
      if (cost > limit || (left === 0 && cost >= least)) break;
      if (mark[i] === WANTED) left--;
      mark[i] = SETTLED;
      order[orderCount++] = i;
      const from = via[i]!;
      if (from >= 0) owner[i] = owner[from]!;
      if (i >= squares) {
        const w = i - squares;
        for (let k = 6 * w; k < 6 * w + 6; k++) {
          const j = squares + rowTo[k]!;
          if (rowTo[k]! >= 0 && reach(j, cost + rowing * rowHours[k]!, i)) seen[seenCount++] = j;
        }
        for (let k = shoreStart[w]!; k < shoreStart[w + 1]!; k++) {
          const j = shore[k]!;
          if (reach(j, cost + this.dockCost(j, kind), i)) seen[seenCount++] = j;
        }
        continue;
      }
      const height = rec[REC * i]!;
      const pace = rec[REC * i + 1]!;
      const start = cost + rec[REC * i + 2]!;
      row[0] = rows[4 * i]!;
      row[1] = rows[4 * i + 1]!;
      row[2] = i;
      row[3] = rows[4 * i + 2]!;
      row[4] = rows[4 * i + 3]!;
      for (let m = 0; m < 16; m++) {
        const j = row[DOWN[m]!]! + RIGHT[m]!;
        const k = REC * j;
        const e0 = start + rec[k + 2]!;
        if (e0 >= rec[k + 3]!) continue;
        const climb = rec[k]! - height;
        const s = (climb < 0 ? -climb : climb) * perMetre[m]!;
        let e = e0 + km[m]! * slope[s < steepest ? s | 0 : steepest]! * (pace + rec[k + 1]!);
        if (e >= rec[k + 3]!) continue;
        if (m >= 4) {
          const a = rec[REC * (row[DOWN[SIDE_A[m]!]!]! + RIGHT[SIDE_A[m]!]!) + 2]!;
          const b = rec[REC * (row[DOWN[SIDE_B[m]!]!]! + RIGHT[SIDE_B[m]!]!) + 2]!;
          if (m < 8) {
            if (a === Infinity && b === Infinity) continue;
          } else {
            // A knight's move cuts through both squares: dry land, and whatever stream runs from one to the other.
            if (a === Infinity || b === Infinity) continue;
            e += 2 * (a < b ? a : b);
            if (e >= rec[k + 3]!) continue;
          }
        }
        if (rec[k + 3] === Infinity) seen[seenCount++] = j;
        rec[k + 3] = e;
        via[j] = i;
        queue.push(j, e);
      }
      if (boats && dock[i]! >= 0 && reach(squares + dock[i]!, cost + this.dockCost(i, kind), i)) seen[seenCount++] = squares + dock[i]!;
    }
    for (const g of goals ?? []) if (g >= 0 && mark[g] === WANTED) mark[g] = 0;
    this.seenCount = seenCount;
    this.orderCount = orderCount;
  }

  private forget(): void {
    for (let k = 0; k < this.seenCount; k++) {
      const i = this.seen[k]!;
      this.rec[REC * i + 3] = Infinity;
      this.via[i] = -1;
      this.owner[i] = -1;
      this.mark[i] = 0;
    }
    this.seenCount = this.orderCount = 0;
  }

  /** Whether the last spread got to a node, and what it cost. */
  cost(i: number): number {
    return this.mark[i] ? this.rec[REC * i + 3]! : Infinity;
  }

  /** The nodes on the way to a node, from its source. */
  wayTo(i: number): number[] {
    const way: number[] = [];
    for (let k = i; k >= 0; k = this.via[k]!) way.push(k);
    return way.reverse();
  }

  /** The easiest way between every two sources whose lands meet; `count`: number of sources. */
  crossings(count: number): Crossing[] {
    const { ground, owner, mark, rec } = this;
    const kind = this.kind!;
    const { squares, rows, dock, rowTo, rowHours } = ground;
    const rowing = kind === 'time' ? 1 : BOAT_H / DAY_H;
    const best = new Map<number, Crossing>();
    const meet = (i: number, j: number, step: number) => {
      const cost = rec[REC * i + 3]! + step + rec[REC * j + 3]!;
      const swap = owner[j]! < owner[i]!;
      const [a, b] = swap ? [owner[j]!, owner[i]!] : [owner[i]!, owner[j]!];
      const known = best.get(a * count + b);
      if (!known || cost < known.cost) best.set(a * count + b, { a, b, cost, i: swap ? j : i, j: swap ? i : j });
    };
    // Row by row rather than in the order they were reached: that is easier on the memory.
    for (let i = 0; i < ground.nodes; i++) {
      if (!mark[i]) continue;
      const own = owner[i]!;
      if (i >= squares) {
        const w = i - squares;
        for (let d = 0; d < 3; d++) {
          const j = rowTo[6 * w + d]!;
          if (j >= 0 && mark[squares + j] && owner[squares + j] !== own) meet(i, squares + j, rowing * rowHours[6 * w + d]!);
        }
        continue;
      }
      for (let f = 0; f < 4; f++) {
        const m = FORWARD[f]!;
        const j = (ROW[m]! < 0 ? i : rows[4 * i + ROW[m]!]!) + DX[m]!;
        if (mark[j] && owner[j] !== own) meet(i, j, this.walk(i, j, m));
      }
      const w = dock[i]!;
      if (w >= 0 && mark[squares + w] && owner[squares + w] !== own) meet(i, squares + w, this.dockCost(i, kind));
    }
    return [...best.values()];
  }

  /** The nodes from the one source of a crossing to the other. */
  wayAcross(c: Crossing): number[] {
    return [...this.wayTo(c.i), ...this.wayTo(c.j).reverse()];
  }

  /** What a step between two squares beside each other costs, by the kind prepared. */
  private walk(i: number, j: number, m: number): number {
    const { rec } = this;
    const s = Math.min(SLOPES * SLOPE_MOST, Math.abs(rec[REC * j]! - rec[REC * i]!) * this.perMetre[m]!) | 0;
    return this.km[m]! * this.slope[s]! * (rec[REC * i + 1]! + rec[REC * j + 1]!) + rec[REC * i + 2]! + rec[REC * j + 2]!;
  }

  /** Hours along a way, whatever kind it was found for. */
  hours(way: readonly number[]): number {
    const { ground } = this;
    let sum = 0;
    for (let k = 1; k < way.length; k++) {
      const [i, j] = [way[k - 1]!, way[k]!];
      const { squares } = ground;
      if (i >= squares && j >= squares) {
        for (let d = 0; d < 6; d++) if (ground.rowTo[6 * (i - squares) + d] === j - squares) sum += ground.rowHours[6 * (i - squares) + d]!;
      } else if (i >= squares || j >= squares) sum += this.dockCost(Math.min(i, j), 'time');
      else {
        const m = this.offset.indexOf(ground.gridAt[j]! - ground.gridAt[i]!);
        const s = Math.min(SLOPES * SLOPE_MOST, Math.abs(ground.ground[j]! - ground.ground[i]!) * this.perMetre[m]!) | 0;
        sum += this.km[m]! * this.slope[s]! * (this.pace(i) + this.pace(j)) + this.across(i) + this.across(j);
        const c = ground.gridAt[i]!;
        if (m >= 8) sum += 2 * Math.min(this.across(ground.landAt(c + this.offset[SIDE_A[m]!]!)), this.across(ground.landAt(c + this.offset[SIDE_B[m]!]!)));
      }
    }
    return sum;
  }

  // ---- Journeys and wear -------------------------------------------------------------------

  /** A name for nodes that lasts: the number on the grid, and above those the water tiles. */
  idOf(i: number): number {
    const { ground } = this;
    return i < ground.squares ? ground.gridAt[i]! : ground.grid.width * ground.grid.height + ground.waterTile[i - ground.squares]!;
  }

  /** The key of the step between two nodes that follow each other on a way. */
  private stepKey(i: number, j: number): number {
    const { ground } = this;
    const { squares } = ground;
    const n = ground.grid.width * ground.grid.height;
    if (i > j) [i, j] = [j, i];
    if (j < squares) return 8 * ground.gridAt[i]! + FORWARD_OF[this.offset.indexOf(ground.gridAt[j]! - ground.gridAt[i]!)]!;
    if (i < squares) return 8 * n + ground.gridAt[i]!;
    for (let d = 0; d < 6; d++) {
      if (ground.rowTo[6 * (i - squares) + d] !== j - squares) continue;
      return 9 * n + (d < 3 ? 3 * ground.waterTile[i - squares]! + d : 3 * ground.waterTile[j - squares]! + d - 3);
    }
    throw new Error('no such step');
  }

  /** Journeys along a way. */
  lay(way: readonly number[], journeys: number, traffic: Map<number, number>): void {
    for (let k = 1; k < way.length; k++) {
      const key = this.stepKey(way[k - 1]!, way[k]!);
      traffic.set(key, (traffic.get(key) ?? 0) + journeys);
    }
  }

  /** Journeys from many nodes, each to its own source by the last spread. */
  send(from: readonly { node: number; journeys: number }[], traffic: Map<number, number>): void {
    const { load, via, order, mark } = this;
    for (const { node, journeys } of from) if (node >= 0 && mark[node]) load[node]! += journeys;
    // The furthest first, so that everybody who joins the way is along.
    for (let k = this.orderCount - 1; k >= 0; k--) {
      const i = order[k]!;
      const n = load[i]!;
      if (n === 0) continue;
      load[i] = 0;
      const to = via[i]!;
      if (to < 0) continue;
      load[to]! += n;
      const key = this.stepKey(i, to);
      traffic.set(key, (traffic.get(key) ?? 0) + n);
    }
  }

  /** The journeys as they are kept from one count to the next. */
  static counted(traffic: ReadonlyMap<number, number>): Trails {
    const steps = Int32Array.from(traffic.keys()).sort();
    return { steps, use: Float32Array.from(steps, (key) => traffic.get(key)!) };
  }

  /** What a year of these journeys makes of the trails: ways much used get better, those no longer used grow over. */
  static wear(old: Trails, traffic: Trails): Trails {
    const now = traffic.steps;
    const steps = new Int32Array(old.steps.length + now.length);
    const use = new Float32Array(steps.length);
    let n = 0;
    for (let a = 0, b = 0; a < old.steps.length || b < now.length; ) {
      const ka = a < old.steps.length ? old.steps[a]! : Infinity;
      const kb = b < now.length ? now[b]! : Infinity;
      const key = Math.min(ka, kb);
      const before = ka === key ? old.use[a++]! : 0;
      const journeys = kb === key ? traffic.use[b++]! : 0;
      const u = Math.min(before + WEAR * (journeys - before), GROWTH * before + FIRST);
      if (u < OVERGROWN) continue;
      steps[n] = key;
      use[n++] = u;
    }
    return { steps: steps.slice(0, n), use: use.slice(0, n) };
  }
}

/** Rivers this hard to cross are too wide for a bridge. */
const RAFT = fordHours(BRIDGE_FLOW);
