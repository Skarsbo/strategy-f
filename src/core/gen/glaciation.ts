import { MinHeap } from '../heap';
import { HexMap, OCEAN } from '../map';
import { blurField, forEachWithin, smoothWide } from '../neighbourhood';
import { hexToPixel, sizeForWidth } from '../hex';
import { LAPSE_RATE_C_PER_M, OROGRAPHIC_SMOOTHING_KM, precipitationOver, presentSnowline } from './climate';
import { clamp, SECONDS_PER_YEAR } from '../math';
import { priorityFlood, type Flood } from './hydrology';

export interface GlaciationParams {
  tileSizeKm: number;
  seaLevelTempC: number;
  seasonalSwingC: number;
  northCoolingPer100Km: number;
  iceAgeCoolingC: number;
  iceAgeDurationKyr: number;
  iceBalanceGradient: number;
  iceMaxAccumulation: number;
  iceSnowlinePerDoublingM: number;
  windFromDeg: number;
  precipitationMm: number;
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

/** Snowline at the glacial maximum in the middle of the map: today's, lowered by the ice-age cooling. */
export function iceAgeSnowline(
  p: Pick<GlaciationParams, 'seaLevelTempC' | 'seasonalSwingC' | 'iceAgeCoolingC'>,
): number {
  return presentSnowline(p) - p.iceAgeCoolingC / LAPSE_RATE_C_PER_M;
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
/** Snowfall patterns are smoothed over this distance (km)… */
const SNOW_DRIFT_KM = 5;
/** …and stay within this factor of the average. */
const SNOW_RANGE = 3;
/** Ice reaching the front (m³ a year per m of its width) that builds an end moraine of full height; less builds a lower one. */
const FULL_MORAINE_ICE = 2500;
/** End moraines lower than this (m) are lost in the landscape. */
const MIN_MORAINE_M = 8;
/** Moraine ridges are this many times wider than high: a big one is several hundred metres across. */
const MORAINE_WIDTH_RATIO = 12;
/** Mean height of a ridge across its width, as a share of its crest. */
const RIDGE_FILL = 0.6;
/**
 * Meltwater streams at least this big (m³/s over the year) kept a way open
 * through the end moraine. It counts only the ice's net loss, so the streams
 * were several times bigger in summer.
 */
export const MELT_STREAM_FLOW = 0.1;
const SECONDS_PER_YEAR_ICE = SECONDS_PER_YEAR * (1000 / ICE_DENSITY);
/** Ice-age duration (kyr) for which glacialErosionM is given; erosion grows linearly with time. */
const REFERENCE_KYR = 100;

/**
 * Glaciers of the ice ages, and the valleys, lakes and fjords they carved.
 *
 * A deliberately simple model, run on the pre-glacial landscape:
 *
 * 1. Mass balance: above the ice-age snowline each tile gains ice in proportion
 *    to the height of the ice surface above it (up to a maximum); below it ice
 *    melts likewise. The side facing the wind gets more snow, which lowers its
 *    snowline and lets it gather more ice; the lee gets less.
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
 * 6. The melting ice feeds streams that run off the way the land falls. End
 *    moraines are deposited just beyond the glacier fronts, higher the more ice
 *    arrived there, except where a meltwater stream kept its way open. The ice
 *    thickness at the maximum is then recomputed on the carved bed.
 *
 * Needs the ocean from a preceding hydrology pass. Hydrology must be run again
 * afterwards to settle the new lakes, fjords and rivers.
 */
export function applyGlaciation(map: HexMap, p: GlaciationParams): GlaciationResult {
  const { count, ground, iceFlux, iceThickness, iceSurface, glacialErosion } = map;
  glacialErosion.fill(0);
  map.moraine.fill(0);
  map.meltwater.fill(0);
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
    const snow = snowfall(map, p, surface);
    flow = flowIce(map, p, snowline, routingSurface(map, p.tileSizeKm, surface, smoothing), surface, snow);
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
    map.sediment[i] = Math.max(0, map.sediment[i]! - carve[i]!);
  }

  // 6. Meltwater, then end moraines.
  routeMeltwater(map, flow.melt, surface);
  const raise = (m: number, by: number) => {
    glacialErosion[m] = glacialErosion[m]! - by;
    ground[m] = ground[m]! + by;
  };
  // On the seabed they fill the end of the trough and stay below the surface: the sill of the fjord.
  for (const m of flow.seaMoraines) {
    const by = Math.min(p.moraineHeightM, -20 - ground[m]!);
    if (by > 0) raise(m, by);
  }
  // On land they are ridges, narrower than a tile.
  for (const [m, ice] of flow.moraines) {
    if (iceFlux[m]! > 0 || map.meltwater[m]! >= MELT_STREAM_FLOW) continue;
    const crest = p.moraineHeightM * Math.min(1, Math.sqrt(ice / (tileKm * 1000) / FULL_MORAINE_ICE));
    if (crest < MIN_MORAINE_M) continue;
    map.moraine[m] = Math.min(1, (crest * MORAINE_WIDTH_RATIO) / (tileKm * 1000));
    raise(m, crest * RIDGE_FILL * map.moraine[m]!);
  }
  iceThicknessFromMargins(map, p.tileSizeKm);
  smoothIceSurface(map, p.tileSizeKm);

  return { glaciatedTiles, termini: flow.termini, tidewater: flow.tidewater };
}

/**
 * Routes ice from the heads of the valleys down `route` and out to sea, filling
 * map.iceFlux. Mass balance is taken at `surface` (the ice surface where there is ice),
 * with `snow` falling relative to the average over the land.
 */
function flowIce(
  map: HexMap,
  p: GlaciationParams,
  snowline: number,
  route: Flood,
  surface: Float32Array,
  snow: Float32Array,
) {
  const { count, neighbors, iceFlux } = map;
  const { level, parent, order } = route;
  const area = HexMap.tileAreaM2(p.tileSizeKm);
  // The snowline is lower to the north, where it is colder.
  const size = sizeForWidth(p.tileSizeKm);
  const snowlineAt = (i: number) =>
    snowline -
    p.iceSnowlinePerDoublingM * Math.log2(snow[i]!) +
    (p.northCoolingPer100Km * hexToPixel(map.q[i]!, map.r[i]!, size).y) / 100 / LAPSE_RATE_C_PER_M;
  iceFlux.fill(0);

  const inflow = new Float64Array(count);
  /** Tiles just beyond a glacier front on land, where the end moraine goes, and the ice (m³/yr) that reached it. */
  const moraines = new Map<number, number>();
  /** The same at sea. */
  const seaMoraines = new Set<number>();
  /** Ice melting in each tile (m³/yr). */
  const melt = new Float64Array(count);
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
    const balance = Math.min(p.iceMaxAccumulation * snow[i]!, p.iceBalanceGradient * (surface[i]! - snowlineAt(i)));
    const qIn = inflow[i]!;
    const qOut = Math.max(0, qIn + balance * area);
    if (qIn <= 0 && qOut <= 0) continue;
    iceFlux[i] = (qIn + qOut) / 2;
    melt[i] = Math.max(0, qIn - qOut);
    const j = parent[i]!;
    if (qOut <= 0) {
      termini++;
      if (j >= 0 && map.waterBody[j] !== OCEAN) moraines.set(j, (moraines.get(j) ?? 0) + qIn);
      else if (j >= 0) seaMoraines.add(j);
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
        if (beyond >= 0) seaMoraines.add(beyond);
        break;
      }
      prev = t;
      t = next;
      q = qOut;
    }
  }
  return { moraines, seaMoraines, melt, termini, tidewater };
}

/**
 * Meltwater (from `melt`, m³ of ice a year per tile) into map.meltwater, for
 * tiles outside the ice. Under the ice the weight of the ice drives it down the
 * slope of the ice surface, whatever the bed does; outside it follows the land,
 * as it was before any moraines.
 */
function routeMeltwater(map: HexMap, melt: Float64Array, iceSurface: Float32Array): void {
  const { level, parent, order } = priorityFlood(
    map,
    map.ground.map((h, i) => (map.iceThickness[i]! > 0 ? iceSurface[i]! : h)),
  );
  const flow = Float64Array.from(melt, (m) => m / SECONDS_PER_YEAR_ICE);
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k]!;
    if (map.iceFlux[i] === 0) map.meltwater[i] = flow[i]!;
    // To the lowest neighbour, or out of a hollow the way it fills.
    let to = parent[i]!;
    let lowest = level[i]!;
    for (let d = 0; d < 6; d++) {
      const n = map.neighbors[i * 6 + d]!;
      if (n >= 0 && level[n]! < lowest) {
        lowest = level[n]!;
        to = n;
      }
    }
    if (to >= 0) flow[to]! += flow[i]!;
  }
}

/**
 * Snowfall relative to the average over the land (1), from the wind and the lie
 * of the land and ice: more on the side facing the wind, less in the lee. Even
 * everywhere if the snowline doesn't depend on it.
 */
function snowfall(map: HexMap, p: GlaciationParams, surface: Float32Array): Float32Array {
  const even = new Float32Array(map.count).fill(1);
  if (p.iceSnowlinePerDoublingM === 0) return even;
  const relief = smoothWide(map, surface.map((h) => Math.max(0, h)), OROGRAPHIC_SMOOTHING_KM * Math.SQRT1_2, p.tileSizeKm);
  // Wind drifts and mixes snow over some distance.
  const snow = smoothWide(map, precipitationOver(map, p, relief), SNOW_DRIFT_KM, p.tileSizeKm);
  let sum = 0;
  let land = 0;
  for (let i = 0; i < map.count; i++) {
    if (map.waterBody[i] === OCEAN) continue;
    sum += Math.log(Math.max(1, snow[i]!));
    land++;
  }
  if (land === 0) return even;
  // The geometric mean, so that the snowline is as high as before on average.
  const mean = Math.exp(sum / land);
  return snow.map((s) => clamp(s / mean, 1 / SNOW_RANGE, SNOW_RANGE));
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
  if (ICE_SURFACE_SMOOTHING_KM / tileSizeKm < 0.5) return;
  const iced = (i: number) => iceThickness[i]! > 0;
  const smooth = blurField(map, iceSurface, ICE_SURFACE_SMOOTHING_KM, tileSizeKm, iced);
  for (let i = 0; i < count; i++) {
    if (!iced(i)) continue;
    const s = Math.max(smooth[i]!, ground[i]! + 1);
    iceSurface[i] = s;
    iceThickness[i] = s - ground[i]!;
  }
}

/**
 * The surface ice is routed down: `surface` blurred over `smoothingKm`, with
 * hollows filled (priority-flood from the sea and the map edge) so ice can always
 * flow on. Returns the filled level, the tile each was reached from, and the
 * non-ocean tiles in order of increasing level (receivers before givers).
 */
function routingSurface(map: HexMap, tileSizeKm: number, surface: Float32Array, smoothingKm: number): Flood {
  const smooth = blurField(map, surface, smoothingKm, tileSizeKm, (i) => map.waterBody[i] !== OCEAN);
  return priorityFlood(map, smooth);
}

/** A stream needs this much water (m³/s) to count as a waterfall: far less than a river, since hanging valleys are small. */
const WATERFALL_MIN_FLOW = 1;
/** It must drop at least this far (m) into its next tile… */
const WATERFALL_MIN_DROP_M = 150;
/** …which the ice carved at least this much deeper (m). */
const HANGING_VALLEY_MIN_M = 50;

/**
 * Marks waterfalls where streams leave hanging valleys: valleys the ice carved
 * less than the trough they drain into, so the water drops over the trough's
 * wall. Run after the final hydrology. Returns the number found.
 */
export function markWaterfalls(map: HexMap): number {
  map.waterfall.fill(0);
  let n = 0;
  for (let i = 0; i < map.count; i++) {
    const j = map.downstream[i]!;
    if (j < 0 || map.isWater(i) || map.flow[i]! < WATERFALL_MIN_FLOW) continue;
    const drop = map.ground[i]! - map.surface(j);
    const hanging = map.glacialErosion[j]! - map.glacialErosion[i]!;
    if (drop >= WATERFALL_MIN_DROP_M && hanging >= HANGING_VALLEY_MIN_M) {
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

/** The tile straight ahead when moving from `prev` into `t`, or -1. */
function straightOn(map: HexMap, prev: number, t: number): number {
  const d = map.directionTo(prev, t);
  return d < 0 ? -1 : neighbour(map, t, d);
}

/** Next tile for ice at sea: ahead or 60° either side, whichever is deepest; -1 if none is sea. */
function nextSeaTile(map: HexMap, prev: number, t: number): number {
  const d = map.directionTo(prev, t);
  if (d < 0) return -1;
  let best = -1;
  for (const dd of [d, d - 1, d + 1]) {
    const n = neighbour(map, t, dd);
    if (n < 0 || map.waterBody[n] !== OCEAN) continue;
    if (best < 0 || map.ground[n]! < map.ground[best]!) best = n;
  }
  return best;
}
