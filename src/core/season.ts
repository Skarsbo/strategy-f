import { createNoise3D, type NoiseFunction3D } from 'simplex-noise';
import { hexToPixel, sizeForWidth } from './hex';
import { DRY, HexMap, OCEAN } from './map';
import type { ClimateParams } from './gen/climate';
import { SUN_WARMING_C, sunDay, SunlightTable, surfaceGradients } from './gen/insolation';
import { createRng } from './rng';

/**
 * Seasons and weather, one week at a time.
 *
 * Builds on the yearly climate (map.temperature, seasonality, precipitation):
 * temperature follows the seasonal cycle plus weather anomalies; precipitation
 * follows a seasonal pattern times passing weather; snow builds up below
 * freezing and melts by positive degree-days; lakes freeze and thaw; water
 * runs off through soil and groundwater into the rivers; plants leaf out,
 * colour and go dormant.
 *
 * Deterministic: the weather depends only on the seed and the week number, so
 * every year differs but replays exactly. Week 0 starts on 1 January.
 */
export const WEEKS_PER_YEAR = 52;

export interface SeasonParams extends ClimateParams {
  seed: string;
}

export interface SeasonOptions {
  /** Weather anomalies on top of the seasonal cycle (default true). */
  weather?: boolean;
  /** Sunny and shady slopes (default true). */
  sun?: boolean;
}

/** Week (0-based) with the warmest mean temperature: late July. */
const WARMEST_WEEK = 29;
/** Day-to-day temperature spread within a week (°C), for snowfall and melt. */
const DAILY_SPREAD_C = 3.5;
/** Precipitation falls as snow on days colder than this (°C). */
const SNOW_BELOW_C = 1;
/** Snowmelt per positive degree-day (mm of water) on level ground… */
const MELT_MM_PER_DEGREE_DAY = 4;
/** …of which this share is driven by sunshine and scales with the sunlight a slope gets. */
const MELT_SUN_SHARE = 0.5;
/** Snow this deep (mm of water) covers about two thirds of a tile. */
const COVER_SCALE_MM = 25;
/** Permanent snow stops piling up here (mm of water); deeper ice is a glacier. */
const MAX_SNOW_MM = 3000;
/** Soil water capacity (mm); wetter than this drains to the groundwater. */
const SOIL_CAPACITY_MM = 150;
/** Groundwater empties into the rivers over this many weeks. */
const GROUNDWATER_WEEKS = 4;
/** Lake ice forms after this many freezing degree-days (for a 20 m deep lake). */
const LAKE_FREEZE_DEGREE_DAYS = 60;
/** Sea water freezes at this temperature (°C). */
const SEA_FREEZING_C = -1.8;
/**
 * Sea ice forms after this many degree-days below freezing in water 10 m deep;
 * deeper water holds more heat (up to 12× in the deep sea, from 1.4 km).
 */
const SEA_FREEZE_DEGREE_DAYS = 80;
/** Freezing degree-days beyond those that form the ice, at most, that a thaw must undo (thick ice). */
const SEA_ICE_MAX_EXTRA = 300;
/** Sea ice melts this many times as fast as it formed (sun and waves). */
const SEA_THAW_FACTOR = 2;
/** Weather patterns: temperature anomalies span this distance (km)… */
const WEATHER_TEMP_KM = 300;
/** …and precipitation anomalies (storm tracks) this. */
const WEATHER_RAIN_KM = 150;
/** Weekly temperature anomalies last about this many weeks… */
const TEMP_ANOMALY_WEEKS = 2;
/** …and slow ones (a mild winter, a cold spring) this many. */
const SLOW_ANOMALY_WEEKS = 10;
/** Anomaly sizes (°C); winter anomalies are larger. */
const TEMP_ANOMALY_C = 2;
const SLOW_ANOMALY_C = 1.2;
const WINTER_ANOMALY_EXTRA = 0.7;
/** How strongly a week's precipitation varies with the passing weather. */
const RAIN_VARIABILITY = 0.9;
/** Seasonal precipitation pattern: ±this share, peaking in autumn on the coast and in summer inland. */
const RAIN_SEASONALITY = 0.3;
const COASTAL_RAIN_PEAK_WEEK = 45;
const INLAND_RAIN_PEAK_WEEK = 28;
/** Weather noise is sampled on a grid this coarse (km) and interpolated. */
const WEATHER_GRID_KM = 15;

/** Growing degree-days above this temperature (°C). */
const GROWTH_BASE_C = 5;
/** Autumn: chilling degree-days below this temperature (°C) after midsummer. */
const CHILL_BASE_C = 10;
const MIDSUMMER_WEEK = 26;

/** The simulation state that carries from week to week. */
interface State {
  year: number;
  week: number;
  snow: Float32Array;
  lakeIceIndex: Float32Array;
  seaIceIndex: Float32Array;
  soilWater: Float32Array;
  groundwater: Float32Array;
  growth: Float32Array;
  chill: Float32Array;
}

export class SeasonSim {
  /** Current year (from 1). */
  year = 1;
  /** Next week to simulate (0–52); the arrays describe the week before it. */
  private week = 0;
  /** This week's mean air temperature (°C). */
  readonly temperature: Float32Array;
  /** Precipitation this week (mm). */
  readonly precipitation: Float32Array;
  /** Snow on the ground (mm of water). */
  readonly snow: Float32Array;
  /** Share of the tile under snow, 0–1. */
  readonly snowCover: Float32Array;
  /** Share of a lake under ice, 0–1. */
  readonly lakeIce: Float32Array;
  /** Share of a sea tile under ice, 0–1. */
  readonly seaIce: Float32Array;
  /** River and stream flow out of each tile this week (m³/s). */
  readonly flow: Float32Array;
  /** Water in the soil (mm, 0 to SOIL_CAPACITY_MM). */
  readonly soilWater: Float32Array;
  /** Growing degree-days since 1 January (°C·days above 5 °C). */
  readonly growth: Float32Array;
  /** Chilling degree-days since midsummer (°C·days below 10 °C). */
  readonly chill: Float32Array;
  /** This week's sunlight relative to level ground (1 = level). */
  readonly sunlight: Float32Array;

  private readonly map: HexMap;
  private readonly weather: boolean;
  private readonly sun: boolean;
  private readonly latitudeDeg: number;
  /** Surface gradient (east, south) per tile, for sunlight. */
  private readonly slopes: Float32Array;
  private readonly lakeDepthFactor: Float32Array;
  private readonly continental: Float32Array;
  private readonly order: Int32Array;
  private readonly toM3s: number;
  private readonly groundwater: Float32Array;
  private readonly lakeIceIndex: Float32Array;
  private readonly seaIceIndex: Float32Array;
  private readonly seaFreeze: Float32Array;
  private readonly grid: WeatherGrid;
  private readonly noiseTemp: NoiseFunction3D;
  private readonly noiseSlow: NoiseFunction3D;
  private readonly noiseRain: NoiseFunction3D;
  /** State at the start of the current year, to go back to. */
  private yearStart: State;

  constructor(map: HexMap, p: SeasonParams, options: SeasonOptions = {}) {
    const n = map.count;
    this.map = map;
    this.weather = options.weather ?? true;
    this.sun = options.sun ?? true;
    this.latitudeDeg = p.latitudeDeg;
    this.slopes = surfaceGradients(map, p.tileSizeKm);
    this.sunlight = new Float32Array(n).fill(1);
    this.temperature = new Float32Array(n);
    this.precipitation = new Float32Array(n);
    this.snow = new Float32Array(n);
    this.snowCover = new Float32Array(n);
    this.lakeIce = new Float32Array(n);
    this.seaIce = new Float32Array(n);
    this.seaIceIndex = new Float32Array(n);
    this.seaFreeze = new Float32Array(n);
    this.flow = new Float32Array(n);
    this.soilWater = new Float32Array(n).fill(SOIL_CAPACITY_MM / 2);
    this.growth = new Float32Array(n);
    this.chill = new Float32Array(n);
    this.groundwater = new Float32Array(n);
    this.lakeIceIndex = new Float32Array(n);
    this.toM3s = HexMap.tileAreaM2(p.tileSizeKm) / 1000 / (7 * 86400);

    this.lakeDepthFactor = new Float32Array(n);
    this.continental = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const depth = map.depth(i);
      this.lakeDepthFactor[i] = Math.min(4, Math.max(1, Math.sqrt(depth / 20)));
      this.seaFreeze[i] = SEA_FREEZE_DEGREE_DAYS * Math.min(12, Math.max(1, Math.sqrt(depth / 10)));
      this.continental[i] =
        p.continentalityC > 0 ? clamp01((map.seasonality[i]! - p.seasonalSwingC) / p.continentalityC) : 0;
    }
    this.order = upstreamFirst(map);

    const rng = createRng(p.seed).fork('weather');
    this.noiseTemp = createNoise3D(rng.fork('temperature').next);
    this.noiseSlow = createNoise3D(rng.fork('slow').next);
    this.noiseRain = createNoise3D(rng.fork('rain').next);
    this.grid = new WeatherGrid(map, p.tileSizeKm);

    // Spin up: one year from bare ground, so snow and soil start realistic.
    this.year = 0;
    this.week = 0;
    this.yearStart = this.save();
    for (let w = 0; w < WEEKS_PER_YEAR; w++) this.step();
    this.nextYear();
  }

  /** Simulate the next week, moving on to a new year after the last week. */
  step(): void {
    if (this.week === WEEKS_PER_YEAR) this.nextYear();
    this.simulateWeek();
    this.week++;
  }

  private nextYear(): void {
    this.year++;
    this.week = 0;
    this.yearStart = this.save();
  }

  /**
   * Show the given week of the current year: steps forward, or rewinds to the
   * start of the year and steps from there.
   */
  goToWeek(week: number): void {
    const target = Math.max(0, Math.min(WEEKS_PER_YEAR - 1, Math.floor(week)));
    const shown = this.shownWeek;
    if (target === shown) return;
    if (target < shown) this.restore(this.yearStart);
    while (this.shownWeek < target) this.step();
  }

  /** The week (0–51) the output arrays describe, or -1 before the first week of the year. */
  get shownWeek(): number {
    return this.week - 1;
  }

  private simulateWeek(): void {
    const { map } = this;
    const n = map.count;
    const absWeek = this.year * WEEKS_PER_YEAR + this.week;
    const phase = (2 * Math.PI * (this.week + 0.5 - WARMEST_WEEK)) / WEEKS_PER_YEAR;
    const seasonal = Math.cos(phase);
    // 0 in high summer, 1 in midwinter.
    const winterness = (1 - seasonal) / 2;
    const coastRain = Math.cos((2 * Math.PI * (this.week - COASTAL_RAIN_PEAK_WEEK)) / WEEKS_PER_YEAR);
    const inlandRain = Math.cos((2 * Math.PI * (this.week - INLAND_RAIN_PEAK_WEEK)) / WEEKS_PER_YEAR);

    if (this.weather) {
      const g = this.grid;
      g.sample(0, (x, y) => this.noiseTemp(x / WEATHER_TEMP_KM, y / WEATHER_TEMP_KM, absWeek / TEMP_ANOMALY_WEEKS));
      g.sample(1, (x, y) => this.noiseSlow(x / WEATHER_TEMP_KM, y / WEATHER_TEMP_KM, absWeek / SLOW_ANOMALY_WEEKS));
      g.sample(2, (x, y) => this.noiseRain(x / WEATHER_RAIN_KM, y / WEATHER_RAIN_KM, absWeek));
    }
    const anomalySize = TEMP_ANOMALY_C * (1 + WINTER_ANOMALY_EXTRA * winterness);
    const isFirstWeek = this.week === 0;
    const afterMidsummer = this.week >= MIDSUMMER_WEEK;
    const day = this.sun ? sunDay(this.latitudeDeg, this.week + 0.5) : null;
    const sunWarming = day ? SUN_WARMING_C * day.strength : 0;
    const sunTable = day ? new SunlightTable(day) : null;

    for (let i = 0; i < n; i++) {
      let t = map.temperature[i]! + map.seasonality[i]! * seasonal;
      if (this.weather) t += anomalySize * this.grid.at(0, i) + SLOW_ANOMALY_C * this.grid.at(1, i);
      this.temperature[i] = t;
      if (map.waterBody[i] === OCEAN) {
        // Sea ice: freezing degree-days below the freezing point of sea water, melting faster than it forms.
        const freeze = this.seaFreeze[i]!;
        const index = Math.max(
          0,
          Math.min(freeze + SEA_ICE_MAX_EXTRA, this.seaIceIndex[i]! + degreeDays(SEA_FREEZING_C - t) - SEA_THAW_FACTOR * degreeDays(t - SEA_FREEZING_C)),
        );
        this.seaIceIndex[i] = index;
        this.seaIce[i] = smoothstep(freeze * 0.7, freeze * 1.3, index);
        continue;
      }
      // Sunny slopes warm up, shady ones stay cold, the more so the stronger the sun.
      let sun = 1;
      if (sunTable) {
        sun = sunTable.at(this.slopes[2 * i]!, this.slopes[2 * i + 1]!);
        t += sunWarming * (sun - 1);
        this.temperature[i] = t;
      }
      this.sunlight[i] = sun;
      const rainFactor = this.weather ? Math.max(0.05, 1 + RAIN_VARIABILITY * this.grid.at(2, i)) : 1;
      const c = this.continental[i]!;
      const shape = 1 + RAIN_SEASONALITY * ((1 - c) * coastRain + c * inlandRain);
      const precip = (map.precipitation[i]! / WEEKS_PER_YEAR) * shape * rainFactor;
      this.precipitation[i] = precip;

      // Snow and rain: the share of days colder than SNOW_BELOW_C.
      const snowShare = normalCdf((SNOW_BELOW_C - t) / DAILY_SPREAD_C);
      const snowfall = precip * snowShare;
      const rain = precip - snowfall;
      const pdd = degreeDays(t);
      let snow = this.snow[i]! + snowfall;
      const meltRate = MELT_MM_PER_DEGREE_DAY * (1 - MELT_SUN_SHARE + MELT_SUN_SHARE * sun);
      const melt = Math.min(snow, meltRate * pdd);
      snow = Math.min(MAX_SNOW_MM, snow - melt);
      this.snow[i] = snow;
      this.snowCover[i] = 1 - Math.exp(-snow / COVER_SCALE_MM);

      // Plants: growth since 1 January, chilling since midsummer.
      if (isFirstWeek) {
        this.growth[i] = 0;
        this.chill[i] = 0;
      }
      this.growth[i] = this.growth[i]! + degreeDays(t - GROWTH_BASE_C);
      if (afterMidsummer) this.chill[i] = this.chill[i]! + degreeDays(CHILL_BASE_C - t);

      // Water: soil first, then groundwater, which feeds the rivers.
      const pet = (Math.max(0, 300 + 45 * t) / WEEKS_PER_YEAR) * (snow > 0 ? 0.2 : 1);
      let excess = 0;
      if (map.waterBody[i] === DRY) {
        let w = this.soilWater[i]! + rain + melt;
        w -= Math.min(w, pet * Math.min(1, w / (SOIL_CAPACITY_MM * 0.6)));
        if (w > SOIL_CAPACITY_MM) {
          excess = w - SOIL_CAPACITY_MM;
          w = SOIL_CAPACITY_MM;
        }
        this.soilWater[i] = w;
        this.lakeIce[i] = 0;
      } else {
        // Lakes: rain and melt in, evaporation out (none under ice); ice from freezing degree-days.
        const iceIndex = Math.max(
          0,
          Math.min(250, this.lakeIceIndex[i]! + degreeDays(-t) - 2.5 * pdd),
        );
        this.lakeIceIndex[i] = iceIndex;
        const freeze = LAKE_FREEZE_DEGREE_DAYS * this.lakeDepthFactor[i]!;
        this.lakeIce[i] = smoothstep(freeze * 0.6, freeze * 1.6, iceIndex);
        excess = Math.max(0, rain + melt - pet * (1 - this.lakeIce[i]!));
        this.soilWater[i] = SOIL_CAPACITY_MM;
      }
      const gw = this.groundwater[i]! + excess;
      const out = gw * (1 - Math.exp(-1 / GROUNDWATER_WEEKS));
      this.groundwater[i] = gw - out;
      this.flow[i] = out * this.toM3s;
    }

    // Route the week's runoff downstream.
    const { order } = this;
    for (let k = 0; k < order.length; k++) {
      const i = order[k]!;
      const j = map.downstream[i]!;
      if (j >= 0 && map.waterBody[j] !== OCEAN) this.flow[j] = this.flow[j]! + this.flow[i]!;
    }
  }

  private save(): State {
    return {
      year: this.year,
      week: this.week,
      snow: this.snow.slice(),
      lakeIceIndex: this.lakeIceIndex.slice(),
      seaIceIndex: this.seaIceIndex.slice(),
      soilWater: this.soilWater.slice(),
      groundwater: this.groundwater.slice(),
      growth: this.growth.slice(),
      chill: this.chill.slice(),
    };
  }

  private restore(s: State): void {
    this.year = s.year;
    this.week = s.week;
    this.snow.set(s.snow);
    this.lakeIceIndex.set(s.lakeIceIndex);
    this.seaIceIndex.set(s.seaIceIndex);
    this.soilWater.set(s.soilWater);
    this.groundwater.set(s.groundwater);
    this.growth.set(s.growth);
    this.chill.set(s.chill);
  }
}

/** Snow depth (m) for a water equivalent (mm), at a typical settled density of 300 kg/m³. */
export function snowDepthM(waterMm: number): number {
  return waterMm / 300;
}

/** Week number → a short date such as "mid-March". */
export function weekLabel(week: number): string {
  const day = (week + 0.5) * 7;
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let m = 0;
  let d = day;
  while (m < 11 && d >= lengths[m]!) d -= lengths[m++]!;
  const part = d < 10 ? 'early' : d < 20 ? 'mid' : 'late';
  return `${part} ${months[m]}`;
}

/**
 * Degree-days (°C·days) above 0 over a week with mean temperature t, allowing
 * for day-to-day spread (the expected positive part of a normal distribution).
 */
function degreeDays(t: number): number {
  const s = DAILY_SPREAD_C;
  const z = t / s;
  return 7 * (s * normalPdf(z) + t * normalCdf(z));
}

function normalPdf(z: number): number {
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

/** Standard normal CDF (Abramowitz & Stegun 26.2.17, error < 7.5e-8). */
export function normalCdf(z: number): number {
  const x = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * x);
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = normalPdf(x) * poly;
  return z >= 0 ? 1 - tail : tail;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Non-ocean tiles ordered so every tile comes before its downstream tile. */
function upstreamFirst(map: HexMap): Int32Array {
  const n = map.count;
  const pending = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const j = map.downstream[i]!;
    if (j >= 0 && map.waterBody[i] !== OCEAN) pending[j]!++;
  }
  const order: number[] = [];
  for (let i = 0; i < n; i++) if (map.waterBody[i] !== OCEAN && pending[i] === 0) order.push(i);
  for (let k = 0; k < order.length; k++) {
    const j = map.downstream[order[k]!]!;
    if (j >= 0 && map.waterBody[j] !== OCEAN && --pending[j]! === 0) order.push(j);
  }
  return Int32Array.from(order);
}

/**
 * Weather noise on a coarse square grid over the map, bilinearly interpolated
 * to the tiles: the patterns are hundreds of km across, so this loses nothing
 * and saves most of the noise evaluations.
 */
class WeatherGrid {
  private readonly cols: number;
  private readonly rows: number;
  private readonly x0: number;
  private readonly y0: number;
  private readonly cell: number;
  private readonly fields: Float32Array[];
  private readonly corner: Int32Array;
  private readonly fx: Float32Array;
  private readonly fy: Float32Array;

  constructor(map: HexMap, tileSizeKm: number) {
    const size = sizeForWidth(tileSizeKm);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const xs = new Float32Array(map.count);
    const ys = new Float32Array(map.count);
    for (let i = 0; i < map.count; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
      xs[i] = x;
      ys[i] = y;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    this.cell = WEATHER_GRID_KM;
    this.x0 = minX;
    this.y0 = minY;
    this.cols = Math.ceil((maxX - minX) / this.cell) + 2;
    this.rows = Math.ceil((maxY - minY) / this.cell) + 2;
    this.fields = [0, 1, 2].map(() => new Float32Array(this.cols * this.rows));
    this.corner = new Int32Array(map.count);
    this.fx = new Float32Array(map.count);
    this.fy = new Float32Array(map.count);
    for (let i = 0; i < map.count; i++) {
      const gx = (xs[i]! - minX) / this.cell;
      const gy = (ys[i]! - minY) / this.cell;
      const cx = Math.floor(gx);
      const cy = Math.floor(gy);
      this.corner[i] = cy * this.cols + cx;
      this.fx[i] = gx - cx;
      this.fy[i] = gy - cy;
    }
  }

  sample(field: number, fn: (xKm: number, yKm: number) => number): void {
    const f = this.fields[field]!;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) f[r * this.cols + c] = fn(this.x0 + c * this.cell, this.y0 + r * this.cell);
    }
  }

  at(field: number, i: number): number {
    const f = this.fields[field]!;
    const k = this.corner[i]!;
    const fx = this.fx[i]!;
    const fy = this.fy[i]!;
    const top = f[k]! * (1 - fx) + f[k + 1]! * fx;
    const bottom = f[k + this.cols]! * (1 - fx) + f[k + this.cols + 1]! * fx;
    return top * (1 - fy) + bottom * fy;
  }
}
