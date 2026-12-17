import { sizeForWidth, hexToPixel } from '../hex';
import { MinHeap, TypedMinHeap } from '../heap';
import { DRY, OCEAN, type HexMap } from '../map';
import { riverCrossing, riverJunction } from '../riverGeometry';
import { potentialEvaporation } from './climate';
import { buildFineTerrain, FineKind, type FineParams, type FineTerrain } from './fineTerrain';

/**
 * Water on the fine heightmap.
 *
 * 1. Major rivers (flow ≥ the river threshold) keep the tile drainage: a channel
 *    is cut from where each river enters a tile, through a junction near the
 *    centre, to where it leaves, along the lowest ground the fine terrain offers.
 * 2. Hollows (closed depressions) are found with a priority flood from the sea
 *    and the map edge. Each is then:
 *    - cut through (drained along its overflow path), if it holds back a tile
 *      lake, lies on the tile drainage (smoothing and noise can dam narrow
 *      valleys), or lies where there was no ice (river-carved land drains);
 *    - otherwise, by the yearly water balance (inflow from its catchment and the
 *      rain on it, against evaporation from open water) and its depth: a dry
 *      hollow if it can't stay wet (filled to a flat floor), a bog if shallow or
 *      small (peat has filled it since the ice age), else a pond, permanent if it
 *      overflows and seasonal if it dries out in summer.
 * 3. Small streams go wherever the fine terrain leads: each cell drains to the
 *    neighbour the flood reached it from (the lowest way out), flats and ponds
 *    included, and flow is the runoff of everything upstream.
 */

/** Smallest depth (m) that counts as a hollow. */
const HOLLOW_EPS_M = 0.05;
/** Hollows shallower than this (m) have filled with peat: bogs. */
const BOG_DEPTH_M = 2;
/** Smaller hollows (km²) are bogs too, not open water. */
const MIN_POND_KM2 = 0.25;
/** Tile drainage with at least this flow (m³/s) counts as a drainage line that hollows must not dam. */
const DRAIN_FLOW = 1;
/** Water balance (inflow / evaporation) above which a pond overflows all year, and below which it dries out. */
const PERMANENT_BALANCE = 1;
const SEASONAL_BALANCE = 0.5;
/** Channel routing: metres of climb above the planned river bed that cost as much as one cell of length. */
const CLIMB_COST_M = 5;
/** How much deeper than its real bed a channel counts when flooding (m): enough to come before any other ground. */
const CHANNEL_PRIORITY_M = 1e5;
/** Flow (m³/s) from which water runs in a stream (all to one receiver) rather than spreading over the slope. */
export const STREAM_FLOW = 0.05;
/** Lowest a cut may go (m): land stays above the sea. */
const MIN_LAND_M = 0.5;
const SECONDS_PER_YEAR = 365.25 * 86400;

export interface FineWaterStats {
  channelCells: number;
  breached: number;
  dry: number;
  bogs: number;
  ponds: number;
  seasonalPonds: number;
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const STEP = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

const isWaterKind = (k: number) => k === FineKind.SEA || k === FineKind.LAKE || k === FineKind.POND || k === FineKind.SEASONAL;

export interface FineWaterParams {
  tileSizeKm: number;
  riverMinFlow: number;
}

/** The fine heightmap with its water: build it, then cut, fill and route. */
export function buildFineMap(map: HexMap, p: FineParams & FineWaterParams): { fine: FineTerrain; stats: FineWaterStats } {
  const fine = buildFineTerrain(map, p);
  return { fine, stats: applyFineWater(fine, map, p) };
}

export function applyFineWater(f: FineTerrain, map: HexMap, p: FineWaterParams): FineWaterStats {
  const stats: FineWaterStats = { channelCells: 0, breached: 0, dry: 0, bogs: 0, ponds: 0, seasonalPonds: 0 };
  carveChannels(f, map, p, stats);
  handleHollows(f, map, p, stats);
  route(f, map);
  shares(f, map);
  return stats;
}

/** Water surface for water cells, ground for the rest. */
function surfaceOf(f: FineTerrain): Float32Array {
  const s = new Float32Array(f.ground.length);
  for (let c = 0; c < s.length; c++) s[c] = isWaterKind(f.kind[c]!) ? f.level[c]! : f.ground[c]!;
  return s;
}

interface Flood {
  /** Level water would rise to before it could drain away (m). */
  fill: Float32Array;
  /** The cell each cell was flooded from: the way out. -1 at the map edge. */
  parent: Int32Array;
  /** Cells in the order they were flooded (lowest first). */
  order: Int32Array;
  count: number;
}

/**
 * Priority flood from the sea and the map edge over everything else (land,
 * bogs, lakes and ponds at their surface). River channels are flooded before
 * any other ground (as if cut very deep), so they are followed upstream from
 * their mouths and everything beside them drains into them.
 */
function flood(f: FineTerrain, surf: Float32Array): Flood {
  const key = (c: number, fillC: number) => (f.channel[c] ? fillC - CHANNEL_PRIORITY_M : fillC);
  const { width: W, height: H, kind } = f;
  const n = W * H;
  const fill = new Float32Array(n);
  const parent = new Int32Array(n).fill(-1);
  const order = new Int32Array(n);
  const done = new Uint8Array(n);
  const heap = new TypedMinHeap(1 << 16);
  const passable = (c: number) => kind[c] !== FineKind.SEA && kind[c] !== FineKind.OFF;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = y * W + x;
      if (!passable(c)) continue;
      let out = -2;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) out = -1;
      else {
        for (let d = 0; d < 8; d++) {
          const j = c + DY[d]! * W + DX[d]!;
          if (!passable(j)) {
            out = j;
            break;
          }
        }
      }
      if (out === -2) continue;
      done[c] = 1;
      fill[c] = surf[c]!;
      parent[c] = out >= 0 && kind[out] === FineKind.SEA ? out : -1;
      heap.push(c, key(c, fill[c]!));
    }
  }
  let count = 0;
  while (heap.size > 0) {
    const c = heap.pop()!;
    order[count++] = c;
    const x = c % W;
    const y = (c - x) / W;
    for (let d = 0; d < 8; d++) {
      const xx = x + DX[d]!;
      const yy = y + DY[d]!;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const j = yy * W + xx;
      if (done[j] || !passable(j)) continue;
      done[j] = 1;
      fill[j] = Math.max(surf[j]!, fill[c]!);
      parent[j] = c;
      heap.push(j, key(j, fill[j]!));
    }
  }
  return { fill, parent, order, count };
}

/** The cell at a world point, or -1 off the grid. */
function cellAt(f: FineTerrain, x: number, y: number): number {
  const gx = Math.round((x - f.x0) / f.cellKm);
  const gy = Math.round((y - f.y0) / f.cellKm);
  if (gx < 0 || gy < 0 || gx >= f.width || gy >= f.height) return -1;
  return gy * f.width + gx;
}

/** Cut the major rivers' channels along the tile drainage. */
function carveChannels(f: FineTerrain, map: HexMap, p: FineWaterParams, stats: FineWaterStats): void {
  const size = sizeForWidth(p.tileSizeKm);
  const W = f.width;
  const major = (i: number) => map.waterBody[i] === DRY && map.flow[i]! >= p.riverMinFlow;
  const isLake = (i: number) => map.waterBody[i] !== DRY && map.waterBody[i] !== OCEAN;

  // Scratch for the path searches.
  const cost = new Float32Array(f.ground.length).fill(Infinity);
  const prev = new Int32Array(f.ground.length).fill(-1);
  const touched: number[] = [];

  /** Lowest-cost path from a to b within tiles t1 and t2, preferring ground at or below the planned bed. */
  const path = (a: number, b: number, za: number, zb: number, t1: number, t2: number): number[] => {
    const ax = a % W;
    const ay = (a - ax) / W;
    const bx = b % W;
    const by = (b - bx) / W;
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const heap = new MinHeap();
    cost[a] = 0;
    touched.push(a);
    heap.push(a, Math.hypot(bx - ax, by - ay));
    while (heap.size > 0) {
      const c = heap.pop()!;
      if (c === b) break;
      const x = c % W;
      const y = (c - x) / W;
      for (let d = 0; d < 8; d++) {
        const xx = x + DX[d]!;
        const yy = y + DY[d]!;
        if (xx < 0 || yy < 0 || xx >= W || yy >= f.height) continue;
        const j = yy * W + xx;
        const t = f.tile[j]!;
        if (j !== b && t !== t1 && t !== t2) continue;
        // Planned bed: along the straight line from a to b.
        const s = Math.min(1, Math.max(0, ((xx - ax) * (bx - ax) + (yy - ay) * (by - ay)) / len2));
        const bed = za + (zb - za) * s;
        const climb = isWaterKind(f.kind[j]!) ? 0 : Math.max(0, f.ground[j]! - bed);
        const cj = cost[c]! + STEP[d]! * (1 + climb / CLIMB_COST_M);
        if (cj < cost[j]!) {
          if (cost[j] === Infinity) touched.push(j);
          cost[j] = cj;
          prev[j] = c;
          heap.push(j, cj + Math.hypot(bx - xx, by - yy));
        }
      }
    }
    const out: number[] = [];
    if (cost[b] !== Infinity) for (let c = b; c >= 0; c = c === a ? -1 : prev[c]!) out.push(c);
    for (const c of touched) {
      cost[c] = Infinity;
      prev[c] = -1;
    }
    touched.length = 0;
    return out.reverse();
  };

  /** Cut the channel along a path, its bed falling from za to zb and never rising. */
  const carve = (cells: number[], za: number, zb: number, riverFlow: number) => {
    let total = 0;
    for (let k = 1; k < cells.length; k++) total += stepLength(cells[k - 1]!, cells[k]!, W);
    let s = 0;
    let z = za;
    for (let k = 0; k < cells.length; k++) {
      const c = cells[k]!;
      if (k > 0) s += stepLength(cells[k - 1]!, c, W);
      const plan = total > 0 ? za + ((zb - za) * s) / total : zb;
      z = Math.min(z, plan);
      if (f.kind[c] !== FineKind.LAND) continue;
      if (f.ground[c]! > z) f.ground[c] = z;
      else z = Math.min(z, Math.max(f.ground[c]!, zb));
      if (!f.channel[c]) stats.channelCells++;
      f.channel[c] = 1;
      f.channelFlow[c] = Math.max(f.channelFlow[c]!, riverFlow);
    }
  };

  for (let i = 0; i < map.count; i++) {
    if (!major(i)) continue;
    const J = riverJunction(map, i, size);
    const cj = cellAt(f, J.x, J.y);
    if (cj < 0) continue;
    const zj = map.ground[i]!;
    // In: from every major river draining into this tile, and from a lake it drains
    // (only its biggest outflow: several lake tiles can send their water this way).
    let lakeIn = -1;
    for (let k = 0; k < 6; k++) {
      const u = map.neighbors[i * 6 + k]!;
      if (u >= 0 && map.downstream[u] === i && isLake(u) && (lakeIn < 0 || map.flow[u]! > map.flow[lakeIn]!)) lakeIn = u;
    }
    for (let k = 0; k < 6; k++) {
      const u = map.neighbors[i * 6 + k]!;
      if (u < 0 || map.downstream[u] !== i || !(major(u) || u === lakeIn)) continue;
      const X = riverCrossing(map, u, i, size);
      const cx = cellAt(f, X.x, X.y);
      if (cx < 0) continue;
      const zx = Math.max(zj, (map.surface(u) + zj) / 2);
      carve(path(cx, cj, zx, zj, i, u), zx, zj, map.flow[u]!);
    }
    // Out: to the downstream tile.
    const d = map.downstream[i]!;
    if (d < 0) continue;
    const X = riverCrossing(map, i, d, size);
    const cx = cellAt(f, X.x, X.y);
    if (cx < 0) continue;
    const zx = Math.min(zj, (zj + map.surface(d)) / 2);
    carve(path(cj, cx, zj, zx, i, d), zj, zx, map.flow[i]!);
  }
}

function stepLength(a: number, b: number, W: number): number {
  const d = Math.abs(a - b);
  return d === 1 || d === W ? 1 : Math.SQRT2;
}

/** Cells on the tile drainage lines (centre to downstream centre) carrying at least DRAIN_FLOW. */
function drainLines(f: FineTerrain, map: HexMap, tileSizeKm: number): Uint8Array {
  const mask = new Uint8Array(f.ground.length);
  const size = sizeForWidth(tileSizeKm);
  for (let i = 0; i < map.count; i++) {
    const d = map.downstream[i]!;
    if (d < 0 || map.waterBody[i] !== DRY || map.flow[i]! < DRAIN_FLOW) continue;
    const a = hexToPixel(map.q[i]!, map.r[i]!, size);
    const b = hexToPixel(map.q[d]!, map.r[d]!, size);
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (f.cellKm / 2));
    for (let k = 0; k <= steps; k++) {
      const c = cellAt(f, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
      if (c >= 0) mask[c] = 1;
    }
  }
  return mask;
}

/** Find the hollows and cut, fill or flood each one. */
function handleHollows(f: FineTerrain, map: HexMap, p: FineWaterParams, stats: FineWaterStats): void {
  const { width: W, height: H, kind, ground, level, tile } = f;
  const n = W * H;
  const surf = surfaceOf(f);
  const fl = flood(f, surf);
  const { fill, parent, order } = fl;

  // Flooding rank, and cells draining through each cell (for catchments).
  const rank = new Int32Array(n).fill(-1);
  const acc = new Float32Array(n);
  for (let k = 0; k < fl.count; k++) {
    rank[order[k]!] = k;
    acc[order[k]!] = 1;
  }
  for (let k = fl.count - 1; k >= 0; k--) {
    const c = order[k]!;
    const q = parent[c]!;
    if (q >= 0 && rank[q]! >= 0) acc[q] += acc[c]!;
  }

  const drain = drainLines(f, map, p.tileSizeKm);
  const inHollow = (c: number) => rank[c]! >= 0 && fill[c]! - surf[c]! > HOLLOW_EPS_M;
  const comp = new Int32Array(n).fill(-1);
  const members: number[] = [];
  const cellKm2 = f.cellKm * f.cellKm;
  let id = 0;

  for (let c0 = 0; c0 < n; c0++) {
    if (comp[c0]! >= 0 || !inHollow(c0)) continue;
    // Gather the hollow (8-connected, like the flood).
    members.length = 0;
    members.push(c0);
    comp[c0] = id;
    let pit = c0;
    let spill = c0;
    let onDrain = false;
    let holdsLake = false;
    let iced = 0;
    for (let m = 0; m < members.length; m++) {
      const c = members[m]!;
      if (surf[c]! < surf[pit]!) pit = c;
      if (rank[c]! < rank[spill]!) spill = c;
      if (drain[c] || f.channel[c]) onDrain = true;
      if (kind[c] === FineKind.LAKE) holdsLake = true;
      if (map.iceThickness[tile[c]!]! > 0) iced++;
      const x = c % W;
      const y = (c - x) / W;
      for (let d = 0; d < 8; d++) {
        const xx = x + DX[d]!;
        const yy = y + DY[d]!;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (comp[j]! >= 0 || !inHollow(j)) continue;
        comp[j] = id;
        members.push(j);
      }
    }
    id++;
    const depth = fill[pit]! - surf[pit]!;
    const areaKm2 = members.length * cellKm2;
    const glaciated = iced * 2 >= members.length;

    if (holdsLake || onDrain || !glaciated) {
      // Cut through along the way out, from the bottom of the hollow until the ground falls below it.
      stats.breached++;
      // Never below the sea: the bottom of a hollow under sea level is filled instead.
      let z = Math.max(surf[pit]!, MIN_LAND_M);
      for (let c = parent[pit]!; c >= 0; c = parent[c]!) {
        if (kind[c] === FineKind.SEA) break;
        if (surf[c]! < z && comp[c] !== comp[pit]) break;
        z -= 0.001;
        if (kind[c] === FineKind.LAND || kind[c] === FineKind.BOG) {
          if (ground[c]! > z) ground[c] = z;
          surf[c] = Math.min(surf[c]!, z);
        }
      }
      continue;
    }

    // Yearly water balance of the hollow as a pond: inflow (runoff of its catchment and
    // rain on it) against evaporation from open water.
    const t = tile[pit]!;
    const catchKm2 = Math.max(0, acc[spill]! - members.length) * cellKm2;
    const inflow = catchKm2 * map.runoff[t]! + areaKm2 * map.precipitation[t]!;
    const balance = inflow / (areaKm2 * potentialEvaporation(map.temperature[t]!));
    const top = fill[pit]!;

    if (balance < SEASONAL_BALANCE) {
      stats.dry++;
      for (const c of members) if (kind[c] === FineKind.LAND) ground[c] = top;
    } else if (depth < BOG_DEPTH_M || areaKm2 < MIN_POND_KM2) {
      stats.bogs++;
      for (const c of members) {
        if (kind[c] !== FineKind.LAND) continue;
        ground[c] = top;
        kind[c] = FineKind.BOG;
      }
    } else {
      const seasonal = balance < PERMANENT_BALANCE;
      if (seasonal) stats.seasonalPonds++;
      else stats.ponds++;
      for (const c of members) {
        if (kind[c] !== FineKind.LAND) continue;
        kind[c] = seasonal ? FineKind.SEASONAL : FineKind.POND;
        level[c] = top;
      }
    }
  }
}

/**
 * Drainage of every cell: fill what hollows are left (flat floors), then route
 * the runoff. Each cell's receiver is the way the flood reached it (the lowest
 * way out). Water on open hillsides spreads to all lower neighbours by slope
 * in proportion to the slope (so a smooth slope doesn't break into parallel grid-line streams); once a cell
 * gathers STREAM_FLOW it is a stream and all of it goes to the receiver, as it
 * does from channels, lakes, ponds and flats.
 */
function route(f: FineTerrain, map: HexMap): void {
  const W = f.width;
  const H = f.height;
  const surf = surfaceOf(f);
  const fl = flood(f, surf);
  const { kind, ground, tile } = f;
  for (let k = 0; k < fl.count; k++) {
    const c = fl.order[k]!;
    if ((kind[c] === FineKind.LAND || kind[c] === FineKind.BOG) && fl.fill[c]! > ground[c]!) {
      ground[c] = fl.fill[c]!;
      surf[c] = ground[c]!;
    }
  }
  f.receiver.set(fl.parent);
  const fill = fl.fill;
  // Runoff per cell (m³/s): water tiles and ponds by their tile's runoff.
  const cellM3s = (f.cellKm * f.cellKm * 1e6) / 1000 / SECONDS_PER_YEAR;
  const flow = f.flow;
  flow.fill(0);
  for (let k = 0; k < fl.count; k++) {
    const c = fl.order[k]!;
    flow[c] = map.runoff[tile[c]!]! * cellM3s;
  }
  const w = new Float64Array(8);
  for (let k = fl.count - 1; k >= 0; k--) {
    const c = fl.order[k]!;
    const q = flow[c]!;
    const r = fl.parent[c]!;
    const spread = kind[c] === FineKind.LAND && !f.channel[c] && q < STREAM_FLOW;
    let total = 0;
    if (spread) {
      const x = c % W;
      const y = (c - x) / W;
      for (let d = 0; d < 8; d++) {
        w[d] = 0;
        const xx = x + DX[d]!;
        const yy = y + DY[d]!;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (kind[j] === FineKind.OFF || kind[j] === FineKind.SEA) continue;
        const drop = fill[c]! - fill[j]!;
        if (drop <= 0) continue;
        w[d] = drop / STEP[d]!;
        total += w[d]!;
      }
    }
    if (total > 0) {
      const x = c % W;
      const y = (c - x) / W;
      for (let d = 0; d < 8; d++) if (w[d]! > 0) flow[(y + DY[d]!) * W + x + DX[d]!] += (q * w[d]!) / total;
    } else if (r >= 0 && kind[r] !== FineKind.SEA) {
      flow[r] += q;
    }
  }
}

/** Per land tile: the share of its cells that are ponds and bog. */
function shares(f: FineTerrain, map: HexMap): void {
  const total = new Float32Array(map.count);
  f.pondShare.fill(0);
  f.bogShare.fill(0);
  for (let c = 0; c < f.kind.length; c++) {
    const t = f.tile[c]!;
    if (t < 0 || map.waterBody[t] !== DRY) continue;
    total[t]++;
    const k = f.kind[c];
    if (k === FineKind.POND || k === FineKind.SEASONAL || k === FineKind.LAKE) f.pondShare[t]++;
    else if (k === FineKind.BOG) f.bogShare[t]++;
  }
  for (let t = 0; t < map.count; t++) {
    if (total[t]! > 0) {
      f.pondShare[t] /= total[t]!;
      f.bogShare[t] /= total[t]!;
    }
  }
}
