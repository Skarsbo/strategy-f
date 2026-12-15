import type { HexMap } from '../map';
import { gradient } from '../neighbourhood';

/**
 * Sunlight on sloping ground relative to level ground.
 *
 * A slope facing the sun gets more of it per square metre, one facing away
 * less, and the difference grows as the sun gets lower: at 60° N in December a
 * north-facing slope may get no direct sun at all. We integrate clear-sky
 * direct sunlight over the day (thinned by the longer path through the air
 * when the sun is low) and add a share of diffuse skylight that reaches every
 * slope alike. Shadows cast by nearby mountains are ignored.
 *
 * Coordinates: x east, y south (map), z up; tile slopes come from the surface
 * gradient in metres per metre.
 */

/** Share of daily sunlight that is diffuse (from the whole sky), the rest direct. */
const DIFFUSE_SHARE = 0.3;
/** Clear-sky transmissivity of the atmosphere for direct sunlight (per air mass). */
const TRANSMISSIVITY = 0.7;
/** Hour-angle samples over the day. */
const HOURS = 24;
/** Earth's axial tilt (°). */
const OBLIQUITY_DEG = 23.44;
/** Week (0-based) of the June solstice. */
const SOLSTICE_WEEK = 24.5;

/** The sun's position through one day, as weighted direction vectors (east, south, up). */
export interface SunDay {
  /** Flat x,y,z triples, each scaled by the direct sunlight it brings over its time step. */
  rays: Float32Array;
  /** Direct sunlight on level ground (sum of the up-components). */
  level: number;
  /** Direct sunlight on level ground relative to midsummer's (0–1): how strong the sun is this week. */
  strength: number;
}

/** Sun declination (radians) for a week of the year. */
export function declination(week: number): number {
  return ((OBLIQUITY_DEG * Math.PI) / 180) * Math.cos((2 * Math.PI * (week - SOLSTICE_WEEK)) / 52);
}

/** The sun's daily path at a latitude (°) in a given week. */
export function sunDay(latitudeDeg: number, week: number): SunDay {
  const day = sunPath(latitudeDeg, declination(week));
  const summer = sunPath(latitudeDeg, declination(SOLSTICE_WEEK));
  return { ...day, strength: summer.level > 0 ? day.level / summer.level : 0 };
}

function sunPath(latitudeDeg: number, decl: number): Omit<SunDay, 'strength'> {
  const lat = (latitudeDeg * Math.PI) / 180;
  const rays: number[] = [];
  let level = 0;
  for (let k = 0; k < HOURS; k++) {
    const h = (2 * Math.PI * (k + 0.5)) / HOURS - Math.PI;
    // Local east, north, up.
    const e = -Math.cos(decl) * Math.sin(h);
    const n = Math.cos(lat) * Math.sin(decl) - Math.sin(lat) * Math.cos(decl) * Math.cos(h);
    const up = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(h);
    if (up <= 0.01) continue;
    const w = Math.pow(TRANSMISSIVITY, 1 / up);
    rays.push(e * w, -n * w, up * w);
    level += up * w;
  }
  return { rays: Float32Array.from(rays), level };
}

/**
 * Sunlight on a slope relative to level ground (1 = the same) for one day.
 * `gx`, `gy`: surface gradient (m/m) towards east and south.
 */
export function slopeSunlight(day: SunDay, gx: number, gy: number): number {
  if (day.level <= 0) return 1;
  // Upward surface normal (unnormalised): (−gx, −gy, 1).
  const norm = Math.hypot(gx, gy, 1);
  const { rays } = day;
  let direct = 0;
  for (let k = 0; k < rays.length; k += 3) {
    const d = -gx * rays[k]! - gy * rays[k + 1]! + rays[k + 2]!;
    if (d > 0) direct += d;
  }
  direct /= norm * day.level;
  return DIFFUSE_SHARE + (1 - DIFFUSE_SHARE) * direct;
}

/** Gradients covered by SunlightTable (m/m, each direction); steeper slopes are clamped. */
const TABLE_MAX_GRADIENT = 1;
const TABLE_STEPS = 40;

/**
 * slopeSunlight for one day, tabulated over gradients and bilinearly
 * interpolated: much cheaper per tile than summing over the day.
 */
export class SunlightTable {
  private readonly values: Float32Array;
  private readonly n = TABLE_STEPS + 1;

  constructor(day: SunDay) {
    this.values = new Float32Array(this.n * this.n);
    for (let r = 0; r < this.n; r++) {
      for (let c = 0; c < this.n; c++) {
        this.values[r * this.n + c] = slopeSunlight(day, this.gradientAt(c), this.gradientAt(r));
      }
    }
  }

  private gradientAt(k: number): number {
    return -TABLE_MAX_GRADIENT + (2 * TABLE_MAX_GRADIENT * k) / TABLE_STEPS;
  }

  at(gx: number, gy: number): number {
    const scale = TABLE_STEPS / (2 * TABLE_MAX_GRADIENT);
    const fx = Math.min(TABLE_STEPS - 1e-6, Math.max(0, (gx + TABLE_MAX_GRADIENT) * scale));
    const fy = Math.min(TABLE_STEPS - 1e-6, Math.max(0, (gy + TABLE_MAX_GRADIENT) * scale));
    const c = Math.floor(fx);
    const r = Math.floor(fy);
    const tx = fx - c;
    const ty = fy - r;
    const v = this.values;
    const k = r * this.n + c;
    const top = v[k]! + (v[k + 1]! - v[k]!) * tx;
    const bottom = v[k + this.n]! + (v[k + this.n + 1]! - v[k + this.n]!) * tx;
    return top + (bottom - top) * ty;
  }
}

/** Surface gradient (m/m, east and south) of every tile; level for water. */
export function surfaceGradients(map: HexMap, tileSizeKm: number): Float32Array {
  const g = new Float32Array(2 * map.count);
  for (let i = 0; i < map.count; i++) {
    if (map.isWater(i)) continue;
    const { x, y } = gradient(map, i, tileSizeKm, (j) => map.surface(j));
    g[2 * i] = x;
    g[2 * i + 1] = y;
  }
  return g;
}

/** Growing season used for the yearly sunlight figure: April to September. */
const SUMMER_WEEKS = [14, 18, 22, 26, 30, 34, 38];

/**
 * Fills map.insolation: sunlight relative to level ground over the growing
 * season, which sets how much warmer sunny slopes are for plants.
 */
export function applyInsolation(map: HexMap, p: { tileSizeKm: number; latitudeDeg: number }): Float32Array {
  const grad = surfaceGradients(map, p.tileSizeKm);
  const days = SUMMER_WEEKS.map((w) => sunDay(p.latitudeDeg, w));
  const total = days.reduce((s, d) => s + d.level, 0);
  for (let i = 0; i < map.count; i++) {
    if (map.isWater(i)) {
      map.insolation[i] = 1;
      continue;
    }
    let sum = 0;
    for (const d of days) sum += slopeSunlight(d, grad[2 * i]!, grad[2 * i + 1]!) * d.level;
    map.insolation[i] = total > 0 ? sum / total : 1;
  }
  return grad;
}

/**
 * Warming of the ground and the air near it (°C) on a slope getting `relative`
 * sunlight, when the sun is at full summer strength.
 */
export const SUN_WARMING_C = 4;
