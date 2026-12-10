import { MinHeap } from '../heap';
import { HexMap, OCEAN } from '../map';

export interface GlaciationParams {
  tileSizeKm: number;
  snowlineM: number;
  iceAgeCoolingC: number;
  iceAgeDurationKyr: number;
  iceBalanceGradient: number;
  iceMaxAccumulation: number;
  glacialErosionM: number;
  glacialMaxCarveM: number;
  moraineHeightM: number;
}

export interface GlaciationResult {
  /** Tiles that were under ice at the glacial maximum. */
  glaciatedTiles: number;
  /** Glacier fronts: where ice ran out on land or at sea. */
  termini: number;
  /** Termini that reached the sea (tidewater glaciers, which carve fjords). */
  tidewater: number;
}

/** Air temperature falls this much per metre of height (°C/m). */
export const LAPSE_RATE_C_PER_M = 0.0065;

/** Snowline at the glacial maximum: today's, lowered by the ice-age cooling. */
export function iceAgeSnowline(p: Pick<GlaciationParams, 'snowlineM' | 'iceAgeCoolingC'>): number {
  return p.snowlineM - p.iceAgeCoolingC / LAPSE_RATE_C_PER_M;
}

/** Reference discharge for trough width: 1 km³ of ice per year. */
const Q_REF = 1e9;
/** Trough width (km) of a glacier discharging Q_REF; width grows with discharge^0.4. */
const TROUGH_WIDTH_KM = 2.5;
/** Calving at sea: fraction of the ice that survives each 10 km beyond the coast. */
const CALVING_SURVIVAL_PER_10KM = 0.2;
/** Ice at sea below this discharge (m³/yr) has broken up. */
const MIN_SEA_ICE_FLUX = 3e8;
/** How strongly ice prefers the steepest way down (higher = more channelled). */
const ICE_SPREAD_EXPONENT = 1.5;
/**
 * The first pass routes ice down the land surface blurred over this distance (km),
 * a stand-in for the ice surface, which is smooth over a few ice thicknesses;
 * without it, flow concentrates into every small gully and carves rows of
 * parallel grooves.
 */
const LAND_SMOOTHING_KM = 5;
/** Later passes route ice down the modelled ice surface, smoothed only a little (km). */
const ICE_SMOOTHING_KM = 2;
/**
 * Flow passes. Each routes the ice down the ice surface of the pass before, so
 * thick ice can spill over low passes into the next valley, and snow accumulates
 * on the ice surface rather than the ground.
 */
const FLOW_PASSES = 3;
/** Basal yield stress of ice (Pa) for the perfectly plastic thickness model. */
const ICE_YIELD_STRESS_PA = 100e3;
const ICE_DENSITY = 917;
const SEAWATER_DENSITY = 1028;
const GRAVITY = 9.81;
/**
 * The ice surface at the maximum is smoothed over this distance (km): ice
 * bridges bumps in its bed over a few ice thicknesses, which the plastic model,
 * computed tile by tile, does not capture.
 */
const ICE_SURFACE_SMOOTHING_KM = 4;
/** Ice-age duration (kyr) for which glacialErosionM is given; erosion grows linearly with time. */
const REFERENCE_KYR = 100;

/**
 * Glaciers of the ice ages, and the valleys, lakes and fjords they carved.
 *
 * A deliberately simple model, run on the pre-glacial landscape:
 *
 * 1. Mass balance: above the ice-age snowline each tile gains ice in proportion
 *    to the height of the ice surface above it (up to a maximum); below it ice
 *    melts likewise.
 * 2. Ice flows down the ice surface to all lower neighbours, favouring the
 *    steepest, so it spreads as a sheet on open slopes and gathers in the large
 *    valleys. Discharge accumulates downstream like runoff, minus melting; the
 *    glacier ends where nothing is left.
 * 3. Glaciers that reach the coast continue out to sea, losing ice to calving.
 * 4. Ice thickness and surface follow from a perfectly plastic ice model. Steps
 *    1–4 are repeated, each time routing the ice down the last ice surface.
 * 5. Erosion depth grows with the square root of discharge and linearly with
 *    the duration of the ice age, across a U-shaped trough whose width grows
 *    with discharge. Because erosion follows discharge rather than slope, it
 *    produces the classic glacial forms: overdeepened basins (lakes inland,
 *    fjords at the coast) deepest where the glacier was largest and shallow
 *    towards its front (the sill), and tributary valleys left hanging above the
 *    main trough.
 * 6. An end moraine is deposited just beyond each glacier front, and the ice
 *    thickness at the maximum is recomputed on the carved bed.
 *
 * Needs the ocean from a preceding hydrology pass. Hydrology must be run again
 * afterwards to settle the new lakes, fjords and rivers.
 */
export function applyGlaciation(map: HexMap, p: GlaciationParams): GlaciationResult {
  const { count, ground, iceFlux, iceThickness, iceSurface, glacialErosion } = map;
  glacialErosion.fill(0);
  if (p.iceAgeDurationKyr <= 0) {
    iceFlux.fill(0);
    iceThickness.fill(0);
    iceSurface.fill(0);
    return { glaciatedTiles: 0, termini: 0, tidewater: 0 };
  }
  const snowline = iceAgeSnowline(p);

  // 1–4. Ice flow and thickness, refined over several passes.
  const surface = new Float32Array(count);
  for (let i = 0; i < count; i++) surface[i] = map.surface(i);
  let flow!: ReturnType<typeof flowIce>;
  for (let pass = 0; pass < FLOW_PASSES; pass++) {
    const smoothing = pass === 0 ? LAND_SMOOTHING_KM : ICE_SMOOTHING_KM;
    flow = flowIce(map, p, snowline, routingSurface(map, p.tileSizeKm, surface, smoothing), surface);
    iceThicknessFromMargins(map, p.tileSizeKm);
    for (let i = 0; i < count; i++) surface[i] = iceThickness[i]! > 0 ? iceSurface[i]! : map.surface(i);
  }

  // 5. Carve U-shaped troughs. Each glaciated tile lowers itself and, if its
  // trough is wide enough, its neighbours; overlapping troughs take the deepest.
  const carve = new Float32Array(count);
  const tileKm = p.tileSizeKm;
  const kyr = p.iceAgeDurationKyr;
  let glaciatedTiles = 0;
  for (let c = 0; c < count; c++) {
    const q = iceFlux[c]!;
    if (q <= 0) continue;
    glaciatedTiles++;
    const widthKm = TROUGH_WIDTH_KM * Math.pow(q / Q_REF, 0.4);
    const depth = Math.min(p.glacialMaxCarveM, p.glacialErosionM * Math.sqrt(q / Q_REF) * (kyr / REFERENCE_KYR));
    // The floor reaches `reach` km from the tile centre before the walls rise.
    const reach = widthKm / 2 + tileKm / 2;
    // Hex rings needed to cover `reach` (a ring k tiles out can be as close as k·√3/2 widths).
    const rings = Math.floor(reach / (tileKm * (Math.sqrt(3) / 2)));
    forEachWithin(map, c, rings, (j, distTiles) => {
      const x = (distTiles * tileKm) / reach;
      const f = 1 - x * x * x * x; // flat floor, steep walls
      if (f > 0 && depth * f > carve[j]!) carve[j] = depth * f;
    });
  }
  for (let i = 0; i < count; i++) {
    ground[i] = ground[i]! - carve[i]!;
    glacialErosion[i] = carve[i]!;
  }

  // 6. End moraines. On the seabed they stay below the surface, forming the sill.
  for (const m of new Set(flow.moraines)) {
    let raised = ground[m]! + p.moraineHeightM;
    if (map.waterBody[m] === OCEAN) raised = Math.min(raised, -20);
    if (raised <= ground[m]!) continue;
    glacialErosion[m] = glacialErosion[m]! - (raised - ground[m]!);
    ground[m] = raised;
  }
  iceThicknessFromMargins(map, p.tileSizeKm);
  smoothIceSurface(map, p.tileSizeKm);

  return { glaciatedTiles, termini: flow.termini, tidewater: flow.tidewater };
}

/**
 * Routes ice from the heads of the valleys down `route` and out to sea, filling
 * map.iceFlux. Mass balance is taken at `surface` (the ice surface where there is ice).
 */
function flowIce(
  map: HexMap,
  p: GlaciationParams,
  snowline: number,
  route: ReturnType<typeof routingSurface>,
  surface: Float32Array,
) {
  const { count, neighbors, iceFlux } = map;
  const { level, parent, order } = route;
  const area = HexMap.tileAreaM2(p.tileSizeKm);
  iceFlux.fill(0);

  const inflow = new Float64Array(count);
  /** Tiles just beyond a glacier front, where the end moraine goes. */
  const moraines: number[] = [];
  const seaFronts: { from: number; to: number; flux: number }[] = [];
  let termini = 0;
  let tidewater = 0;
  const weights = new Float64Array(6);
  const send = (from: number, to: number, q: number) => {
    if (map.waterBody[to] === OCEAN) seaFronts.push({ from, to, flux: q });
    else inflow[to] = inflow[to]! + q;
  };

  // Ice on land, from the heads of the valleys down.
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k]!;
    const balance = Math.min(p.iceMaxAccumulation, p.iceBalanceGradient * (surface[i]! - snowline));
    const qIn = inflow[i]!;
    const qOut = Math.max(0, qIn + balance * area);
    if (qIn <= 0 && qOut <= 0) continue;
    iceFlux[i] = (qIn + qOut) / 2;
    const j = parent[i]!;
    if (qOut <= 0) {
      termini++;
      if (j >= 0) moraines.push(j);
      continue;
    }
    // Ice spreads to every lower neighbour, weighted by slope^ICE_SPREAD_EXPONENT,
    // so it moves as a sheet over broad slopes and converges in valleys. Where no
    // neighbour is lower (flats) it follows the flood path towards the sea.
    const h = level[i]!;
    let total = 0;
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      const drop = n >= 0 ? h - level[n]! : 0;
      weights[d] = drop > 1e-3 ? Math.pow(drop, ICE_SPREAD_EXPONENT) : 0;
      total += weights[d]!;
    }
    if (total === 0) {
      if (j >= 0) send(i, j, qOut);
      continue;
    }
    for (let d = 0; d < 6; d++) {
      if (weights[d]! > 0) send(i, neighbors[i * 6 + d]!, (qOut * weights[d]!) / total);
    }
  }

  // Tidewater glaciers: out to sea, heading for the deepest water ahead.
  const survival = Math.pow(CALVING_SURVIVAL_PER_10KM, p.tileSizeKm / 10);
  const tidewaterFrom = new Set<number>();
  for (const front of seaFronts) {
    if (front.flux < MIN_SEA_ICE_FLUX) {
      // A sliver of an ice sheet's edge: it calves at the shore.
      iceFlux[front.to] = iceFlux[front.to]! + front.flux / 2;
      continue;
    }
    if (!tidewaterFrom.has(front.from)) {
      tidewaterFrom.add(front.from);
      termini++;
      tidewater++;
    }
    let prev = front.from;
    let t = front.to;
    let q = front.flux;
    for (;;) {
      const qOut = q * survival;
      iceFlux[t] = iceFlux[t]! + (q + qOut) / 2;
      const next = qOut >= MIN_SEA_ICE_FLUX ? nextSeaTile(map, prev, t) : -1;
      if (next < 0) {
        const beyond = straightOn(map, prev, t);
        if (beyond >= 0) moraines.push(beyond);
        break;
      }
      prev = t;
      t = next;
      q = qOut;
    }
  }
  return { moraines, termini, tidewater };
}

/**
 * Ice thickness of the glaciers, treating ice as perfectly plastic: the ice
 * surface steepens until the driving stress ρ·g·H·slope equals the yield stress.
 * On a flat bed that gives the Nye profile H = √(2τx/ρg), about 1.5 km thick
 * 100 km in from the margin; over a rough bed the surface drapes the terrain,
 * thin over ridges and thick over troughs.
 *
 * Solved like Benn & Hulton's "Profiler", but in 2D: a Dijkstra-style sweep from
 * the margins inwards, always extending the lowest ice surface found so far.
 * Margin tiles start with the thickness reached half a tile in from the edge;
 * at sea they start at the flotation thickness (ice thinner than that floats off).
 */
function iceThicknessFromMargins(map: HexMap, tileSizeKm: number): void {
  const { count, neighbors, ground, iceFlux, iceThickness, iceSurface } = map;
  iceThickness.fill(0);
  iceSurface.fill(0);
  const dx = tileSizeKm * 1000;
  /** 2τΔx/(ρg): the square of the thickness gained over one tile on a flat bed. */
  const c = (2 * ICE_YIELD_STRESS_PA * dx) / (ICE_DENSITY * GRAVITY);
  const iced = (i: number) => iceFlux[i]! > 0;

  const done = new Uint8Array(count);
  const heap = new MinHeap();
  const best = new Float32Array(count).fill(Infinity);
  for (let i = 0; i < count; i++) {
    if (!iced(i)) continue;
    let margin = map.isEdge(i);
    for (let d = 0; d < 6 && !margin; d++) {
      const n = neighbors[i * 6 + d]!;
      margin = n < 0 || !iced(n);
    }
    if (!margin) continue;
    const afloat = map.waterBody[i] === OCEAN ? Math.max(0, -ground[i]!) * (SEAWATER_DENSITY / ICE_DENSITY) : 0;
    const h = Math.max(afloat, Math.sqrt(c / 2));
    best[i] = ground[i]! + h;
    heap.push(i, best[i]!);
  }

  while (heap.size > 0) {
    const i = heap.pop()!;
    if (done[i]) continue;
    done[i] = 1;
    const S = best[i]!;
    const H = S - ground[i]!;
    iceSurface[i] = S;
    iceThickness[i] = H;
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      if (n < 0 || done[n] || !iced(n)) continue;
      // Rise s of the surface over one tile, with the mean thickness on the step:
      // s · (H + Hn) / 2 = τΔx/(ρg) = c / 2, where Hn = S + s − bed(n).
      const b = S - ground[n]! + H;
      const s = (-b + Math.sqrt(b * b + 4 * c)) / 2;
      const Sn = Math.max(S + s, ground[n]! + 1);
      if (Sn < best[n]!) {
        best[n] = Sn;
        heap.push(n, Sn);
      }
    }
  }
}

/**
 * Blurs the ice surface over ICE_SURFACE_SMOOTHING_KM among glaciated tiles,
 * keeping at least a metre of ice everywhere, and updates the thickness to match.
 */
function smoothIceSurface(map: HexMap, tileSizeKm: number): void {
  const { count, ground, iceThickness, iceSurface } = map;
  const sigma = ICE_SURFACE_SMOOTHING_KM / tileSizeKm; // in tile widths
  if (sigma < 0.5) return;
  const rings = Math.ceil((2 * sigma) / (Math.sqrt(3) / 2));
  const smooth = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    if (iceThickness[i]! <= 0) continue;
    let sum = 0;
    let wsum = 0;
    forEachWithin(map, i, rings, (j, dist) => {
      if (iceThickness[j]! <= 0) return;
      const w = Math.exp(-(dist * dist) / (sigma * sigma));
      sum += w * iceSurface[j]!;
      wsum += w;
    });
    smooth[i] = Math.max(sum / wsum, ground[i]! + 1);
  }
  for (let i = 0; i < count; i++) {
    if (iceThickness[i]! <= 0) continue;
    iceSurface[i] = smooth[i]!;
    iceThickness[i] = smooth[i]! - ground[i]!;
  }
}

/**
 * The surface ice is routed down: `surface` blurred over `smoothingKm`, with
 * hollows filled (priority-flood from the sea and the map edge) so ice can always
 * flow on. Returns the filled level, the tile each was reached from, and the
 * non-ocean tiles in order of increasing level (receivers before givers).
 */
function routingSurface(map: HexMap, tileSizeKm: number, surface: Float32Array, smoothingKm: number) {
  const { count, neighbors } = map;
  const sigma = smoothingKm / tileSizeKm; // in tile widths
  const rings = Math.ceil((2 * sigma) / (Math.sqrt(3) / 2));
  const smooth = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    if (map.waterBody[i] === OCEAN) continue;
    let sum = 0;
    let wsum = 0;
    forEachWithin(map, i, rings, (j, dist) => {
      if (map.waterBody[j] === OCEAN) return;
      const w = Math.exp(-(dist * dist) / (sigma * sigma));
      sum += w * surface[j]!;
      wsum += w;
    });
    smooth[i] = sum / wsum;
  }

  const level = new Float32Array(count);
  const parent = new Int32Array(count).fill(-1);
  const done = new Uint8Array(count);
  const order: number[] = [];
  const heap = new MinHeap();
  for (let i = 0; i < count; i++) {
    if (map.waterBody[i] === OCEAN) level[i] = 0;
    else if (map.isEdge(i)) level[i] = smooth[i]!;
    else continue;
    done[i] = 1;
    heap.push(i, level[i]!);
  }
  while (heap.size > 0) {
    const i = heap.pop()!;
    if (map.waterBody[i] !== OCEAN) order.push(i);
    for (let d = 0; d < 6; d++) {
      const n = neighbors[i * 6 + d]!;
      if (n < 0 || done[n]) continue;
      done[n] = 1;
      parent[n] = i;
      level[n] = Math.max(smooth[n]!, level[i]!);
      heap.push(n, level[n]!);
    }
  }
  return { level, parent, order };
}

/** A river must drop at least this far (m) into its next tile to count as a waterfall… */
const WATERFALL_MIN_DROP_M = 100;
/** …and that tile must have been carved this much deeper by ice (m)… */
const HANGING_VALLEY_MIN_M = 100;
/** …by a glacier carrying this many times more ice: a side valley meeting the main trough. */
const TRUNK_TO_TRIBUTARY_ICE = 4;

/**
 * Marks waterfalls where rivers leave hanging valleys: side valleys the ice
 * carved less than the main trough they join, so the river drops over the
 * trough wall. Run after the final hydrology. Returns the number found.
 */
export function markWaterfalls(map: HexMap, riverMinFlow: number): number {
  map.waterfall.fill(0);
  let n = 0;
  for (let i = 0; i < map.count; i++) {
    const j = map.downstream[i]!;
    if (j < 0 || map.isWater(i) || map.flow[i]! < riverMinFlow) continue;
    const drop = map.ground[i]! - map.surface(j);
    const hanging = map.glacialErosion[j]! - map.glacialErosion[i]!;
    const tributary = map.iceFlux[j]! >= TRUNK_TO_TRIBUTARY_ICE * map.iceFlux[i]!;
    if (drop >= WATERFALL_MIN_DROP_M && hanging >= HANGING_VALLEY_MIN_M && tributary) {
      map.waterfall[i] = drop;
      n++;
    }
  }
  return n;
}

/** Index of the neighbour of `t` in direction `d`, or -1. */
function neighbour(map: HexMap, t: number, d: number): number {
  return map.neighbors[t * 6 + (((d % 6) + 6) % 6)]!;
}

function directionTo(map: HexMap, from: number, to: number): number {
  for (let d = 0; d < 6; d++) if (map.neighbors[from * 6 + d] === to) return d;
  return -1;
}

/** The tile straight ahead when moving from `prev` into `t`, or -1. */
function straightOn(map: HexMap, prev: number, t: number): number {
  const d = directionTo(map, prev, t);
  return d < 0 ? -1 : neighbour(map, t, d);
}

/** Next tile for ice at sea: ahead or 60° either side, whichever is deepest; -1 if none is sea. */
function nextSeaTile(map: HexMap, prev: number, t: number): number {
  const d = directionTo(map, prev, t);
  if (d < 0) return -1;
  let best = -1;
  for (const dd of [d, d - 1, d + 1]) {
    const n = neighbour(map, t, dd);
    if (n < 0 || map.waterBody[n] !== OCEAN) continue;
    if (best < 0 || map.ground[n]! < map.ground[best]!) best = n;
  }
  return best;
}

/** Calls fn for every tile within `rings` steps of `centre` (including it), with its distance in tiles. */
function forEachWithin(map: HexMap, centre: number, rings: number, fn: (i: number, dist: number) => void): void {
  fn(centre, 0);
  if (rings <= 0) return;
  const cq = map.q[centre]!;
  const cr = map.r[centre]!;
  for (let dq = -rings; dq <= rings; dq++) {
    for (let dr = Math.max(-rings, -dq - rings); dr <= Math.min(rings, -dq + rings); dr++) {
      if (dq === 0 && dr === 0) continue;
      const j = map.indexOf(cq + dq, cr + dr);
      if (j < 0) continue;
      // Euclidean distance between hex centres, in tile widths.
      const dist = Math.sqrt(dq * dq + dr * dr + dq * dr);
      fn(j, dist);
    }
  }
}
