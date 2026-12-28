import { Biome } from '../gen/biome';
import { declination, surfaceGradients } from '../gen/insolation';
import { Soil } from '../gen/soil';
import { TypedMinHeap } from '../heap';
import { DRY, type HexMap, OCEAN } from '../map';
import { clamp, clamp01, smoothstep } from '../math';
import { NEIGHBOUR_OFFSETS, stepDistance } from '../neighbourhood';
import { type SeasonSim, snowDepthM, WEEKS_PER_YEAR } from '../season';

/**
 * How long it takes to get from a tile to its neighbour, by different means,
 * and so how far people get in a number of days.
 *
 * People walk through the wild, or on the paths and roads they have made
 * (`setRoads`). On foot the speed is Tobler's hiking function for the slope, times how good the ground is to
 * walk on (1 = a path). The slope between two tile centres 1 km apart hides the
 * ups and downs between them, so the pace is averaged over a spread of slopes
 * around it; that also rounds off the sharp peak Tobler's function has and
 * measured walks don't. The sources are in PLAN.md (settling simulation, step B).
 *
 * Tile paths zigzag, on average about 10% longer than the straight line. Walkers
 * in the wild make detours of that order too, so nothing is added or taken off.
 */

export type TravelMode = 'foot' | 'ski' | 'horse' | 'boat' | 'ship';

export interface TravelModeInfo {
  id: TravelMode;
  name: string;
  note: string;
  /** Hours on the move in a day, if there is light enough. */
  hoursPerDay: number;
  /** A good speed (km/h), the top of the map's colour scale. */
  goodKmh: number;
}

export const TRAVEL_MODES: readonly TravelModeInfo[] = [
  { id: 'foot', name: 'on foot', hoursPerDay: 8, goodKmh: 5, note: 'Walking through land without paths, with a light load. Slow in dense forest, bog, deep snow and up steep slopes; big rivers take time to cross.' },
  { id: 'ski', name: 'on skis', hoursPerDay: 8, goodKmh: 6, note: 'Skis where there is snow enough, on foot elsewhere. Choose a winter week in the time bar.' },
  { id: 'horse', name: 'on horseback', hoursPerDay: 7, goodKmh: 7, note: 'Riding where the ground allows, leading the horse where it is rough or steep. Bogs and deep snow stop it.' },
  { id: 'boat', name: 'rowing boat', hoursPerDay: 8, goodKmh: 5.5, note: 'A small boat for two to four people, on the sea near land and on lakes. It can be dragged over low necks of land, or left on the shore to walk on.' },
  { id: 'ship', name: 'sailing ship', hoursPerDay: 12, goodKmh: 9, note: 'A trading ship on the sea: fast with the prevailing wind, slow against it. People walk on from where they land.' },
];

export const TRAVEL_MODE_BY_ID = Object.fromEntries(TRAVEL_MODES.map((m) => [m.id, m])) as Record<TravelMode, TravelModeInfo>;

// ---- Slopes ---------------------------------------------------------------

/** Tobler's hiking function: 6 km/h on a gentle descent, falling off with the slope (m/m). */
const TOBLER_TOP_KMH = 6;
const TOBLER_FALLOFF = 3.5;
const TOBLER_OFFSET = 0.05;
/**
 * Steeper than this, zigzagging is quicker than going straight up or down: where
 * Tobler's function climbs fastest, 16°. Measured walks turn at 14–18°.
 */
const ZIGZAG_SLOPE = 1 / TOBLER_FALLOFF;
/** Average slopes over a whole tile step steeper than this are cliffs. */
const CLIFF_SLOPE = 1;
/** Crossing a hillside sideways slows walkers by this share per degree of its slope. */
const SIDE_SLOPE_PER_DEGREE = 0.0073;

function toblerKmh(slope: number): number {
  return TOBLER_TOP_KMH * Math.exp(-TOBLER_FALLOFF * Math.abs(slope + TOBLER_OFFSET));
}

/** Old wooden skis (km/h): up like a walker, down a gentle slope faster, down a steep one with care. */
function skiKmh(slope: number): number {
  if (slope >= 0) return SKI_LEVEL_KMH * Math.exp(-TOBLER_FALLOFF * slope);
  const best = SKI_LEVEL_KMH * Math.exp(SKI_GLIDE * SKI_BEST_SLOPE);
  return slope > -SKI_BEST_SLOPE ? SKI_LEVEL_KMH * Math.exp(-SKI_GLIDE * slope) : best * Math.exp(TOBLER_FALLOFF * (slope + SKI_BEST_SLOPE));
}
const SKI_LEVEL_KMH = 6;
const SKI_GLIDE = 4;
const SKI_BEST_SLOPE = 0.1;

/** Hours per km of map distance along an even slope, zigzagging where it is steep. */
export function hoursPerKm(slope: number, kmh: (slope: number) => number = toblerKmh): number {
  const s = clamp(slope, -ZIGZAG_SLOPE, ZIGZAG_SLOPE);
  return Math.max(1, Math.abs(slope) / ZIGZAG_SLOPE) / kmh(s);
}

/** Five slopes (in standard deviations) that stand for a normal spread, each a fifth of the way. */
const SPREAD = [-1.4, -0.53, 0, 0.53, 1.4];

/** Hours per km for a mean slope and the spread of slopes around it, as a table. */
class PaceTable {
  private static readonly SLOPE_STEP = 0.01;
  private static readonly SPREAD_STEP = 0.02;
  private static readonly SLOPES = 201;
  private static readonly SPREADS = 21;
  private readonly table = new Float32Array(PaceTable.SLOPES * PaceTable.SPREADS);

  constructor(kmh: (slope: number) => number) {
    for (let b = 0; b < PaceTable.SPREADS; b++) {
      for (let a = 0; a < PaceTable.SLOPES; a++) {
        const mean = (a - (PaceTable.SLOPES - 1) / 2) * PaceTable.SLOPE_STEP;
        let sum = 0;
        for (const z of SPREAD) sum += hoursPerKm(mean + z * b * PaceTable.SPREAD_STEP, kmh);
        this.table[b * PaceTable.SLOPES + a] = sum / SPREAD.length;
      }
    }
  }

  at(slope: number, spread: number): number {
    const a = clamp(slope / PaceTable.SLOPE_STEP + (PaceTable.SLOPES - 1) / 2, 0, PaceTable.SLOPES - 1.001);
    const b = clamp(spread / PaceTable.SPREAD_STEP, 0, PaceTable.SPREADS - 1.001);
    const a0 = Math.floor(a);
    const b0 = Math.floor(b);
    const k = b0 * PaceTable.SLOPES + a0;
    const low = this.table[k]! + (a - a0) * (this.table[k + 1]! - this.table[k]!);
    const m = k + PaceTable.SLOPES;
    const high = this.table[m]! + (a - a0) * (this.table[m + 1]! - this.table[m]!);
    return low + (b - b0) * (high - low);
  }
}

/** How uneven the ground is between the tile centres (0–1), by soil: rock is broken, clay plains are smooth. */
const UNEVEN: Partial<Record<number, number>> = {
  [Soil.ROCK]: 1,
  [Soil.MORAINE]: 0.8,
  [Soil.TILL]: 0.6,
  [Soil.RESIDUAL]: 0.6,
  [Soil.OUTWASH]: 0.35,
  [Soil.BEACH]: 0.3,
  [Soil.ALLUVIUM]: 0.2,
  [Soil.LAKE_CLAY]: 0.2,
  [Soil.MARINE_CLAY]: 0.2,
  [Soil.PEAT]: 0.1,
};
/** Spread of slopes on uneven ground: this much on a plain, and this share of the steps to the neighbouring tiles. */
const UNEVEN_BASE = 0.03;
const UNEVEN_SHARE = 0.5;

// ---- Ground ---------------------------------------------------------------

/**
 * Walking speed off the path, as a share of that on a path. The same effort
 * gives 0.96 in light brush, 0.86 in heavy brush, 0.78 in a swamp (0.56 in a
 * very soft one); walks timed in natural terrain average 0.67, Tobler took 0.6.
 */
const OPEN_GOING: Partial<Record<number, number>> = {
  [Biome.ICE]: 0.55,
  [Biome.BARREN]: 0.6,
  [Biome.TUNDRA]: 0.8,
  [Biome.HEATH]: 0.7,
  [Biome.BOG]: 0.5,
  [Biome.GRASSLAND]: 0.9,
  [Biome.STEPPE]: 0.95,
};
const GLADE_GOING = 0.85;
/** In untouched forest: windfalls and undergrowth; birch thickets are worst, dry pine woods open. */
const FOREST_GOING = { broadleaf: 0.65, conifer: 0.65, birch: 0.55, pine: 0.8 };
/** Thin soil on rock is this much slower; so is a tile covered in moraine boulders. */
const ROCKY = 0.9;
const BOULDERS = 0.8;
/** Bog and streams once frozen hard. */
const FROZEN_BOG_GOING = 0.85;
/** Freezing degree-days that make a bog bear people: not at all, wholly. */
const BOG_FREEZE: [number, number] = [20, 80];
/** Lake and sea ice, on foot. */
const ICE_GOING = 0.9;

/** Riding: speed on a good path (km/h), and shares of it by ground. Rough or steep ground: leading the horse. */
const HORSE_KMH = 7;
const HORSE_FOREST = 0.6;
const HORSE_OPEN = 0.9;
const HORSE_STEEP = 0.35;
const LEADING = 0.9;
/** A soft bog lets a horse through this much slower than a walker. */
const HORSE_IN_BOG = 0.3;
const HORSE_SNOW_M: [number, number] = [0.15, 0.6];

/** Skis glide from this much snow (m): barely, freely. */
const SKI_SNOW_M: [number, number] = [0.1, 0.3];
/** Skiing between trees, against open ground. */
const SKI_FOREST = 0.7;

/**
 * Walking speed in snow this deep (m), as a share of that on bare ground: the
 * effort grows with how deep the feet sink (Richmond et al. 2019), taken as half
 * of the settled snow, at most 30 cm.
 */
export function snowGoing(depthM: number): number {
  const z = Math.min(MAX_SINK_CM, 50 * depthM);
  if (z < 0.5) return 1;
  const effort = 1.2604 + z * (0.1072 + z * (0.0001 + z * 0.0005));
  return Math.min(1, Math.sqrt(PATH_EFFORT / effort));
}
const MAX_SINK_CM = 30;
/** Effort on a dirt path, on the same scale (1 = paved road). */
const PATH_EFFORT = 1.1;

// ---- Rivers and ice ---------------------------------------------------------

/** Streams smaller than this (m³/s) can be stepped over. */
const STEP_OVER_FLOW = 0.2;
/**
 * Rivers up to EASY_FORD (m³/s) are waded without trouble, up to HARD_FORD only
 * after looking for a good place. Water too strong to stand in has depth × speed
 * above 0.93 m²/s; with a width of 4.5 m × √flow that is reached at 17 m³/s.
 */
const EASY_FORD = 5;
const HARD_FORD = 17;
/** Hours to cross them: a big stream, the hardest ford, and a river that takes a raft. */
const EASY_FORD_H = 0.25;
const HARD_FORD_H = 1;
const RAFT_H = 2.5;
const RAFT_FLOW = 30;
/** A horse wades rivers this many times as big. */
const HORSE_FORD = 2.5;
/** Rivers freeze over after this many freezing degree-days, more the bigger they are (per m³/s). */
const RIVER_FREEZE_DEGREE_DAYS = 60;
const RIVER_FREEZE_PER_FLOW = 6;

/** Hours to get across a river of this flow (m³/s) on foot. */
export function fordHours(flow: number): number {
  if (flow < STEP_OVER_FLOW) return 0;
  if (flow <= EASY_FORD) return 0.05 + (EASY_FORD_H - 0.05) * (flow / EASY_FORD);
  if (flow <= HARD_FORD) return EASY_FORD_H + ((HARD_FORD_H - EASY_FORD_H) * (flow - EASY_FORD)) / (HARD_FORD - EASY_FORD);
  return Math.min(RAFT_H, HARD_FORD_H + ((RAFT_H - HARD_FORD_H) * (flow - HARD_FORD)) / (RAFT_FLOW - HARD_FORD));
}

/** Ice covering this share of the water carries people; boats need less than the second. */
const ICE_BEARS = 0.9;
const ICE_STOPS_BOATS = 0.3;

// ---- Paths and roads ---------------------------------------------------------

/** Footpath, pack trail, cart track: how good they are to walk on, whatever the ground beneath. */
export type RoadLevel = 0 | 1 | 2 | 3;
export const ROAD_NAMES = ['no path', 'footpath', 'pack trail', 'cart track'] as const;
const ROAD_GOING = [0, 0.85, 0.95, 1] as const;
/** From this level on, streams are bridged and big rivers have a ferry. */
export const BRIDGED_LEVEL = 2;
/** Rivers up to this (m³/s; some 25 m wide) get a bridge of timber. */
export const BRIDGE_FLOW = 30;
export const BRIDGE_H = 0.02;
export const FERRY_H = 0.5;

/** The edge between tile i and its neighbour j in direction d has one number, from whichever side one looks. */
export function edgeId(i: number, j: number, d: number): number {
  return d < 3 ? 3 * i + d : 3 * j + d - 3;
}

// ---- Boats ------------------------------------------------------------------

/** Rowing all day (km/h, 3 knots): a day's row was six sea miles (vikur), 45–65 km. */
export const ROW_KMH = 5.5;
/** Small boats go slower far from land (km), and no further out than the second. */
const OPEN_SEA_KM: [number, number] = [3, 15];
const OPEN_SEA_SPEED = 0.6;
/** Rivers deep and gentle enough for a boat: flow (m³/s), slope (m/m). */
const BOAT_RIVER_FLOW = 5;
const BOAT_RIVER_SLOPE = 0.005;
/** Slowest progress against the current, poling or towing (km/h). */
const POLING_KMH = 1.5;
/** Getting a small boat, or a ship's crew, out from the shore and onto it (h). */
export const LAUNCH_H = 0.25;
export const LAND_H = 0.15;
/** Dragging a small boat overland (km/h on good level ground), not up steeper slopes than this. */
const DRAG_KMH = 1;
const DRAG_SLOPE = 0.12;
const DRAG_SLOPE_COST = 10;

/**
 * A trading ship (km/h): 5 knots with the prevailing wind, 2 against it (tacking,
 * rowing or waiting). About 100 km in a good 12-hour day.
 */
const SHIP_WITH_WIND_KMH = 9.3;
const SHIP_AGAINST_WIND_KMH = 3.7;

/** Travellers use the daylight and an hour of dusk. */
const DUSK_H = 1;
/** Journeys longer than this (days) aren't worked out. */
export const MAX_DAYS = 7;

/** Hours of daylight at a latitude (°) in a week of the year. */
export function daylightHours(latitudeDeg: number, week: number): number {
  const c = -Math.tan((latitudeDeg * Math.PI) / 180) * Math.tan(declination(week));
  return (24 / Math.PI) * Math.acos(clamp(c, -1, 1));
}

export interface TravelParams {
  tileSizeKm: number;
  latitudeDeg: number;
  /** Compass direction the wind blows from (°). */
  windFromDeg: number;
}

/** How far people get from one tile: days to each tile, and the way there. */
export interface Reach {
  from: number;
  mode: TravelMode;
  /** Days of travel to each tile; Infinity beyond MAX_DAYS or where they can't go. */
  days: Float32Array;
  /** The state each state was reached from (see Travel.reach). */
  prev: Int32Array;
  /** The quickest state at each tile. */
  state: Int32Array;
}

export class Travel {
  private readonly map: HexMap;
  private readonly p: TravelParams;
  private readonly walk = new PaceTable(toblerKmh);
  private readonly skiing = new PaceTable(skiKmh);
  /** Spread of slopes around the tile's mean. */
  private readonly uneven: Float32Array;
  private readonly gradients: Float32Array;
  /** Distance to the nearest land (km), for water tiles. */
  private readonly offshoreKm: Float32Array;
  /** Speed of a ship towards each neighbour (km/h). */
  private readonly shipKmh: number[];

  // The state of the land this week, or in a typical summer.
  private season: SeasonSim | null = null;
  /** Speed as a share of that on a path: on foot, on skis (0: too little snow), riding (0: can't). */
  private readonly footGoing: Float32Array;
  private readonly skiGoing: Float32Array;
  private readonly rideGoing: Float32Array;
  /** Speed of a horse led by hand, as a share of the walking speed (0: can't). */
  private readonly leadGoing: Float32Array;
  /** Hours to cross the tile's river. */
  private readonly ford: Float32Array;
  private readonly horseFord: Float32Array;
  /** The road along each edge (edgeId), once there are any. */
  private roads: Uint8Array | null = null;
  private daylight = 24;
  /** The week the land's state was last worked out for. */
  private shown: { sim: SeasonSim | null; week: number } | null = null;

  constructor(map: HexMap, p: TravelParams) {
    this.map = map;
    this.p = p;
    const n = map.count;
    this.footGoing = new Float32Array(n);
    this.skiGoing = new Float32Array(n);
    this.rideGoing = new Float32Array(n);
    this.leadGoing = new Float32Array(n);
    this.ford = new Float32Array(n);
    this.horseFord = new Float32Array(n);
    this.gradients = surfaceGradients(map, p.tileSizeKm);
    this.offshoreKm = stepDistance(map, p.tileSizeKm, (i) => map.waterBody[i] === DRY);
    this.uneven = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (map.isWater(i)) continue;
      let sum = 0;
      let k = 0;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0 || map.isWater(j)) continue;
        sum += (map.ground[j]! - map.ground[i]!) ** 2;
        k++;
      }
      const steps = k > 0 ? Math.sqrt(sum / k) / (p.tileSizeKm * 1000) : 0;
      this.uneven[i] = (UNEVEN[map.soil[i]!] ?? 0.5) * (UNEVEN_BASE + UNEVEN_SHARE * steps);
    }
    // The wind blows towards this direction (x east, y south).
    const to = ((p.windFromDeg + 180) * Math.PI) / 180;
    const wind = { x: Math.sin(to), y: -Math.cos(to) };
    this.shipKmh = NEIGHBOUR_OFFSETS.map((o) => {
      const along = o.x * wind.x + o.y * wind.y;
      return SHIP_AGAINST_WIND_KMH + (SHIP_WITH_WIND_KMH - SHIP_AGAINST_WIND_KMH) * smoothstep(-0.9, 0.6, along);
    });
    this.setSeason(null);
  }

  /** Distance between neighbouring tiles (km). */
  get tileKm(): number {
    return this.p.tileSizeKm;
  }

  /** Another one for the same land, in a typical summer and without roads. */
  untouched(): Travel {
    return new Travel(this.map, this.p);
  }

  /** The paths and roads there are now (level by edgeId), or null for none. */
  setRoads(level: Uint8Array | null): void {
    this.roads = level;
  }

  /** The road from tile i to its neighbour in direction d. */
  road(i: number, d: number): RoadLevel {
    const j = this.map.neighbors[i * 6 + d]!;
    return this.roads && j >= 0 ? (this.roads[edgeId(i, j, d)] as RoadLevel) : 0;
  }

  /** Take the snow, ice, rivers and daylight of the week the simulation shows; with null, a typical summer. */
  setSeason(sim: SeasonSim | null): void {
    const { map } = this;
    const s = sim && sim.shownWeek >= 0 ? sim : null;
    const week = s ? s.year * WEEKS_PER_YEAR + s.shownWeek : -1;
    if (this.shown && this.shown.sim === s && this.shown.week === week) return;
    this.shown = { sim: s, week };
    this.season = s;
    this.daylight = s ? daylightHours(this.p.latitudeDeg, s.shownWeek + 0.5) : 24;
    for (let i = 0; i < map.count; i++) {
      const snow = s ? this.snowM(i) : 0;
      const onSkis = smoothstep(SKI_SNOW_M[0], SKI_SNOW_M[1], snow);
      const horseSnow = 1 - smoothstep(HORSE_SNOW_M[0], HORSE_SNOW_M[1], snow);
      if (map.isWater(i)) {
        const bears = this.iceShare(i) >= ICE_BEARS;
        this.footGoing[i] = bears ? ICE_GOING * snowGoing(snow) : 0;
        this.skiGoing[i] = bears ? onSkis : 0;
        this.rideGoing[i] = bears ? HORSE_OPEN * horseSnow : 0;
        this.leadGoing[i] = this.rideGoing[i]! > 0 ? LEADING : 0;
        this.ford[i] = 0;
        this.horseFord[i] = 0;
        continue;
      }
      const frost = s ? s.freezing[i]! : 0;
      const frozenBog = smoothstep(BOG_FREEZE[0], BOG_FREEZE[1], frost);
      const biome = map.biome[i]!;
      const trees = map.treeCover[i]!;
      const bog = biome === Biome.BOG;
      let open = OPEN_GOING[biome] ?? GLADE_GOING;
      if (bog) open += (FROZEN_BOG_GOING - open) * frozenBog;
      const woods =
        map.broadleaf[i]! * FOREST_GOING.broadleaf +
        map.conifer[i]! * (biome === Biome.PINE ? FOREST_GOING.pine : FOREST_GOING.conifer) +
        map.birch[i]! * FOREST_GOING.birch;
      let going = open + (woods - open) * trees;
      if (map.soil[i] === Soil.ROCK) going *= ROCKY;
      going *= 1 - (1 - BOULDERS) * map.moraine[i]!;
      this.footGoing[i] = going * snowGoing(snow);
      this.skiGoing[i] = onSkis * (1 - (1 - SKI_FOREST) * trees);
      // A horse sinks where a walker only gets wet feet.
      const sinks = bog ? HORSE_IN_BOG + (1 - HORSE_IN_BOG) * frozenBog : 1;
      this.rideGoing[i] = biome === Biome.ICE ? 0 : Math.min(going / GLADE_GOING, HORSE_OPEN + (HORSE_FOREST - HORSE_OPEN) * trees) * sinks * horseSnow;
      this.leadGoing[i] = biome === Biome.ICE || horseSnow <= 0 ? 0 : LEADING * sinks;
      const flow = s ? s.flow[i]! : map.flow[i]!;
      const frozen = frost > RIVER_FREEZE_DEGREE_DAYS + RIVER_FREEZE_PER_FLOW * flow;
      this.ford[i] = frozen ? 0 : fordHours(flow);
      this.horseFord[i] = frozen ? 0 : fordHours(flow / HORSE_FORD);
    }
  }

  /** Snow on the ground (m); none on ice-free water. */
  snowM(i: number): number {
    return this.season ? snowDepthM(this.season.snow[i]!) : 0;
  }

  /** Share of a water tile under ice (0–1). */
  iceShare(i: number): number {
    if (!this.season) return 0;
    return this.map.waterBody[i] === OCEAN ? this.season.seaIce[i]! : this.season.lakeIce[i]!;
  }

  /** Hours of travel in a day, as daylight allows. */
  hoursPerDay(mode: TravelMode): number {
    return Math.min(TRAVEL_MODE_BY_ID[mode].hoursPerDay, this.daylight + DUSK_H);
  }

  /** How good the ground of a tile is to walk on: speed as a share of that on a path; 0 for open water. */
  going(i: number): number {
    return this.footGoing[i]!;
  }

  /** Hours to cross the tile's river on foot; 0 if there is none to speak of, or it is frozen. */
  fordHours(i: number): number {
    return this.ford[i]!;
  }

  /** Whether the ice on this water tile carries people. */
  iceBears(i: number): boolean {
    return this.iceShare(i) >= ICE_BEARS;
  }

  /**
   * Hours from tile i to its neighbour in direction d (DIRECTIONS order);
   * Infinity where this means of travel can't go. Uphill takes longer than down.
   * `road`: as if there were such a road; by default the one there is.
   */
  hours(mode: TravelMode, i: number, d: number, road: RoadLevel = this.road(i, d)): number {
    const j = this.map.neighbors[i * 6 + d]!;
    if (j < 0) return Infinity;
    switch (mode) {
      case 'foot':
        return this.footHours(i, j, d, road);
      case 'ski':
        return Math.min(this.skiHours(i, j), this.footHours(i, j, d, road));
      case 'horse':
        return this.horseHours(i, j, d, road);
      case 'boat':
        return this.boatHours(i, j);
      case 'ship':
        return this.shipHours(i, j, d);
    }
  }

  private rise(i: number, j: number): number {
    return (this.map.surface(j) - this.map.surface(i)) / (this.p.tileSizeKm * 1000);
  }

  /** Crossing the rivers of both tiles by half each, unless the way follows the river. */
  private crossing(ford: Float32Array, i: number, j: number, road: RoadLevel = 0): number {
    if (this.map.downstream[i] === j || this.map.downstream[j] === i) return 0;
    if (road >= BRIDGED_LEVEL) return (this.bridged(ford, i) + this.bridged(ford, j)) / 2;
    return (ford[i]! + ford[j]!) / 2;
  }

  private bridged(ford: Float32Array, i: number): number {
    return Math.min(ford[i]!, this.map.flow[i]! <= BRIDGE_FLOW ? BRIDGE_H : FERRY_H);
  }

  /** How good the ground is on a road through this tile; the snow on it is half trodden down. */
  private onRoad(going: number, i: number, road: RoadLevel): number {
    return road === 0 || going <= 0 ? going : Math.max(going, ROAD_GOING[road] * (this.season ? snowGoing(this.snowM(i) / 2) : 1));
  }

  private footHours(i: number, j: number, d: number, road: RoadLevel = this.road(i, d)): number {
    const a = this.onRoad(this.footGoing[i]!, i, road);
    const b = this.onRoad(this.footGoing[j]!, j, road);
    const slope = this.rise(i, j);
    if (a <= 0 || b <= 0 || Math.abs(slope) > CLIFF_SLOPE) return Infinity;
    return this.p.tileSizeKm * this.walk.at(slope, (this.uneven[i]! + this.uneven[j]!) / 2) * 0.5 * (1 / a + 1 / b) * (road >= BRIDGED_LEVEL ? 1 : this.sideSlope(i, j, d)) + this.crossing(this.ford, i, j, road);
  }

  /** How much longer it takes because the ground falls off to one side. */
  private sideSlope(i: number, j: number, d: number): number {
    const g = this.gradients;
    const o = NEIGHBOUR_OFFSETS[d]!;
    const across = ((g[2 * i]! + g[2 * j]!) * -o.y + (g[2 * i + 1]! + g[2 * j + 1]!) * o.x) / 2;
    return Math.exp(SIDE_SLOPE_PER_DEGREE * (180 / Math.PI) * Math.atan(Math.abs(across)));
  }

  private skiHours(i: number, j: number): number {
    const a = this.skiGoing[i]!;
    const b = this.skiGoing[j]!;
    const slope = this.rise(i, j);
    if (a <= 0 || b <= 0 || Math.abs(slope) > CLIFF_SLOPE) return Infinity;
    return this.p.tileSizeKm * this.skiing.at(slope, (this.uneven[i]! + this.uneven[j]!) / 2) * 0.5 * (1 / a + 1 / b) + this.crossing(this.ford, i, j);
  }

  private horseHours(i: number, j: number, d: number, road: RoadLevel): number {
    const slope = this.rise(i, j);
    const la = this.onRoad(this.leadGoing[i]!, i, road);
    const lb = this.onRoad(this.leadGoing[j]!, j, road);
    if (la <= 0 || lb <= 0 || Math.abs(slope) > HORSE_STEEP) return Infinity;
    const crossing = this.crossing(this.horseFord, i, j, road);
    const uneven = (this.uneven[i]! + this.uneven[j]!) / 2;
    const pace = this.p.tileSizeKm * this.walk.at(slope, uneven) * (road >= BRIDGED_LEVEL ? 1 : this.sideSlope(i, j, d));
    const lead = pace * 0.5 * (1 / (la * this.onRoad(this.footGoing[i]!, i, road)) + 1 / (lb * this.onRoad(this.footGoing[j]!, j, road)));
    const ra = this.onRoad(this.rideGoing[i]!, i, road);
    const rb = this.onRoad(this.rideGoing[j]!, j, road);
    // Hills slow a rider as they do a walker.
    const ride = ra > 0 && rb > 0 ? pace * (toblerKmh(0) / HORSE_KMH) * 0.5 * (1 / ra + 1 / rb) : Infinity;
    return Math.min(lead, ride) + crossing;
  }

  /** Whether a boat floats here: the sea near land and lakes, without ice. */
  private boatWater(i: number): boolean {
    return this.map.isWater(i) && this.iceShare(i) < ICE_STOPS_BOATS && this.offshoreKm[i]! <= OPEN_SEA_KM[1];
  }

  private rowKmh(i: number): number {
    return ROW_KMH * (1 - (1 - OPEN_SEA_SPEED) * smoothstep(OPEN_SEA_KM[0], OPEN_SEA_KM[1], this.offshoreKm[i]!));
  }

  private boatHours(i: number, j: number): number {
    const { map } = this;
    const km = this.p.tileSizeKm;
    const wi = map.isWater(i);
    const wj = map.isWater(j);
    if (wi && wj) return this.boatWater(i) && this.boatWater(j) ? (km / 2) * (1 / this.rowKmh(i) + 1 / this.rowKmh(j)) : Infinity;
    if (wi !== wj) {
      // The shore: rowing half the way. The boat stays there; walking up to the tile's centre is another matter.
      const w = wi ? i : j;
      return this.boatWater(w) ? km / 2 / this.rowKmh(w) + (wi ? LAND_H : LAUNCH_H) : Infinity;
    }
    const slope = this.rise(i, j);
    const river = this.riverHours(i, j, slope);
    if (Math.abs(slope) > DRAG_SLOPE || this.footGoing[i]! <= 0 || this.footGoing[j]! <= 0) return river;
    const drag = (km / DRAG_KMH) * (1 + DRAG_SLOPE_COST * Math.abs(slope)) * 0.5 * (1 / this.footGoing[i]! + 1 / this.footGoing[j]!);
    return Math.min(river, drag + this.crossing(this.ford, i, j));
  }

  /** Rowing along a river, with or against the current. */
  private riverHours(i: number, j: number, slope: number): number {
    const { map } = this;
    const down = map.downstream[i] === j;
    if (!down && map.downstream[j] !== i) return Infinity;
    const upper = down ? i : j;
    const flow = this.season ? this.season.flow[upper]! : map.flow[upper]!;
    if (flow < BOAT_RIVER_FLOW || Math.abs(slope) > BOAT_RIVER_SLOPE || map.waterfall[upper]! > 0) return Infinity;
    if (this.season && this.ford[upper] === 0) return Infinity; // frozen
    // Manning's formula, for a channel 4.5 m × √flow wide.
    const depth = 0.37 * Math.pow(flow, 0.4);
    const current = 3.6 * 25 * Math.pow(depth, 2 / 3) * Math.sqrt(Math.abs(slope));
    return this.p.tileSizeKm / (down ? ROW_KMH + current : Math.max(POLING_KMH, ROW_KMH - current));
  }

  private shipHours(i: number, j: number, d: number): number {
    const { map } = this;
    const km = this.p.tileSizeKm;
    const wi = map.isWater(i);
    const wj = map.isWater(j);
    if (!wi && !wj) return Infinity;
    if ((wi && !this.shipWater(i)) || (wj && !this.shipWater(j))) return Infinity;
    const kmh = this.shipKmh[d]!;
    return wi && wj ? km / kmh : km / 2 / kmh + (wi ? LAND_H : LAUNCH_H);
  }

  private shipWater(i: number): boolean {
    return this.map.waterBody[i] === OCEAN && this.iceShare(i) < ICE_STOPS_BOATS;
  }

  /** Walking up from the shore of land tile j to its centre, after landing from water tile i (h). */
  private ashoreHours(i: number, j: number): number {
    const slope = 2 * this.rise(i, j);
    if (this.footGoing[j]! <= 0 || Math.abs(slope) > 2 * CLIFF_SLOPE) return Infinity;
    return (this.p.tileSizeKm / 2) * hoursPerKm(slope, toblerKmh) / this.footGoing[j]!;
  }

  /** Typical speed out of a tile (km/h of map distance), over the directions one can go; 0 if none. */
  speed(mode: TravelMode, i: number): number {
    let hours = 0;
    let n = 0;
    for (let d = 0; d < 6; d++) {
      const h = this.hours(mode, i, d);
      if (h === Infinity) continue;
      hours += h;
      n++;
    }
    return n > 0 ? (n * this.p.tileSizeKm) / hours : 0;
  }

  /**
   * Days to every tile within `maxDays` of `from` by the quickest way (Dijkstra).
   *
   * People with a boat or ship can leave it and walk on, but not get it back
   * further along, so each tile has two states: with the boat (i) and on foot
   * (count + i). By other means only the first is used.
   */
  reach(mode: TravelMode, from: number, maxDays = MAX_DAYS): Reach {
    const { map } = this;
    const n = map.count;
    const afloat = mode === 'boat' || mode === 'ship';
    const cost = new Float32Array(2 * n).fill(Infinity);
    const prev = new Int32Array(2 * n).fill(-1);
    const settled = new Uint8Array(2 * n);
    const heap = new TypedMinHeap(4096);
    const perDay = this.hoursPerDay(mode);
    const footPerDay = this.hoursPerDay('foot');
    const relax = (to: number, days: number, via: number) => {
      if (days < cost[to]! && days <= maxDays) {
        cost[to] = days;
        prev[to] = via;
        heap.push(to, cost[to]!);
      }
    };
    relax(from, 0, -1);
    if (afloat && !map.isWater(from)) relax(n + from, 0, -1);
    for (;;) {
      // The heap keeps outdated entries: skip states already settled more cheaply.
      const at = heap.pop();
      if (at < 0) break;
      if (settled[at]) continue;
      settled[at] = 1;
      const days = cost[at]!;
      const onFoot = at >= n;
      const i = onFoot ? at - n : at;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0) continue;
        if (onFoot) {
          const h = this.footHours(i, j, d);
          if (h < Infinity) relax(n + j, days + h / footPerDay, at);
          continue;
        }
        const h = this.hours(mode, i, d);
        if (h === Infinity) continue;
        relax(j, days + h / perDay, at);
        if (afloat && map.isWater(i) && !map.isWater(j)) relax(n + j, days + h / perDay + this.ashoreHours(i, j) / footPerDay, at);
      }
    }
    const days = new Float32Array(n);
    const state = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const a = cost[i]!;
      const b = cost[n + i]!;
      days[i] = Math.min(a, b);
      state[i] = b < a ? n + i : i;
    }
    return { from, mode, days, prev, state };
  }

  /** The tiles on the way of a reach to `to`, from the start; empty if it can't be reached. */
  route(reach: Reach, to: number): { tile: number; onFoot: boolean }[] {
    if (reach.days[to] === Infinity) return [];
    const n = this.map.count;
    const way: { tile: number; onFoot: boolean }[] = [];
    for (let s = reach.state[to]!; s >= 0; s = reach.prev[s]!) way.push({ tile: s % n, onFoot: s >= n });
    return way.reverse();
  }
}

/** Share of the scale (0–1) for a speed by a means of travel. */
export function relativeSpeed(mode: TravelMode, kmh: number): number {
  return clamp01(kmh / TRAVEL_MODE_BY_ID[mode].goodKmh);
}
