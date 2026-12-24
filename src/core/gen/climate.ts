import { hexToPixel, sizeForWidth } from '../hex';
import { type HexMap, OCEAN } from '../map';
import { blurField, NEIGHBOUR_OFFSETS, stepDistance } from '../neighbourhood';

/**
 * Present-day climate: temperature, its seasonal swing, precipitation and runoff.
 *
 * One temperature model serves the ice age (the same climate, colder), the
 * permanent snowline, biomes and, later, the seasons.
 */
export interface ClimateParams {
  tileSizeKm: number;
  /** Mean annual temperature at sea level in the middle of the map (°C). */
  seaLevelTempC: number;
  /** Seasonal swing on the coast (°C): warmest month ≈ mean + swing, coldest ≈ mean − swing. */
  seasonalSwingC: number;
  /** Extra seasonal swing far inland (°C), away from the sea's moderating influence. */
  continentalityC: number;
  /** Cooling towards the north (top of the map), °C per 100 km. */
  northCoolingPer100Km: number;
  /** Compass direction the prevailing wind blows from (degrees; 270 = west). */
  windFromDeg: number;
  /** Precipitation on low ground facing the wind, near the coast (mm/yr). */
  precipitationMm: number;
  /** Latitude of the map centre (°N), for the sun's height and day length. */
  latitudeDeg: number;
}

/** Air temperature falls this much per metre of height (°C/m). */
export const LAPSE_RATE_C_PER_M = 0.0065;
/** Mean temperature of the warmest month at the snowline (°C), where winter snow just outlasts the summer. */
const SNOWLINE_SUMMER_TEMP_C = 0;

/** Present-day snowline (m) in the middle of the map, where summers reach SNOWLINE_SUMMER_TEMP_C. */
export function presentSnowline(p: Pick<ClimateParams, 'seaLevelTempC' | 'seasonalSwingC'>): number {
  return (p.seaLevelTempC + p.seasonalSwingC - SNOWLINE_SUMMER_TEMP_C) / LAPSE_RATE_C_PER_M;
}

/** Distance over which the seasonal swing grows from coastal to continental (km). */
const CONTINENTALITY_KM = 120;
/** Over the sea, depleted air regains moisture over this distance (km). */
const RECHARGE_KM = 150;
/** Over flat land, rain at the base rate drains the air's moisture over this distance (km). */
const DEPLETION_KM = 400;
/** Rain multiplies by 1 + this × upslope gradient (m/m) on slopes facing the wind… */
const UPSLOPE_FACTOR = 40;
/** …and by 1 − this × downslope gradient in their lee, where descending air warms and dries. */
const LEE_FACTOR = 15;
const MIN_RAIN_FACTOR = 0.25;
const MAX_RAIN_FACTOR = 4;
/** Air rises over the terrain smoothed over this distance (km), not over every hill. */
export const OROGRAPHIC_SMOOTHING_KM = 6;
/** Fu's form of the Budyko curve: higher = more of the potential evaporation is met. */
const BUDYKO_W = 2.6;

/** Potential evaporation (mm/yr) for a mean annual temperature (°C). */
export function potentialEvaporation(tempC: number): number {
  return Math.max(100, 300 + 45 * tempC);
}

/** Evaporation and transpiration (mm/yr) from precipitation and potential evaporation (Budyko–Fu). */
export function actualEvaporation(precipMm: number, petMm: number): number {
  if (precipMm <= 0) return 0;
  const phi = petMm / precipMm;
  return precipMm * (1 + phi - Math.pow(1 + Math.pow(phi, BUDYKO_W), 1 / BUDYKO_W));
}

/**
 * Fills temperature, seasonality, precipitation and runoff. Needs the final
 * terrain and water (run after the last hydrology pass, then route the runoff).
 */
export function applyClimate(map: HexMap, p: ClimateParams): void {
  const { count, temperature, seasonality, precipitation, runoff } = map;
  const size = sizeForWidth(p.tileSizeKm);
  const isOcean = (i: number) => map.waterBody[i] === OCEAN;

  // Distance to the sea (km), for continentality.
  const coastKm = distanceToOcean(map, p.tileSizeKm);

  // Temperature.
  for (let i = 0; i < count; i++) {
    const { y } = hexToPixel(map.q[i]!, map.r[i]!, size);
    const alt = Math.max(0, map.surface(i));
    temperature[i] = p.seaLevelTempC - LAPSE_RATE_C_PER_M * alt + (p.northCoolingPer100Km * y) / 100;
    seasonality[i] = p.seasonalSwingC + p.continentalityC * (1 - Math.exp(-coastKm[i]! / CONTINENTALITY_KM));
  }

  const surface = Float32Array.from({ length: count }, (_, i) => Math.max(0, map.surface(i)));
  precipitation.set(precipitationOver(map, p, blurField(map, surface, OROGRAPHIC_SMOOTHING_KM, p.tileSizeKm)));

  // Runoff: what evaporation and plants leave.
  for (let i = 0; i < count; i++) {
    if (isOcean(i)) {
      runoff[i] = 0;
      continue;
    }
    const pet = potentialEvaporation(temperature[i]!);
    // Lakes evaporate freely.
    const et = map.isWater(i) ? Math.min(pet, precipitation[i]!) : actualEvaporation(precipitation[i]!, pet);
    runoff[i] = Math.max(0, precipitation[i]! - et);
  }
}

/**
 * Yearly precipitation (mm): moist air comes in on the prevailing wind, rains
 * out on slopes facing it and dries in their lee, and recharges over the sea.
 * `relief` is the surface (m, the sea at 0) smoothed over OROGRAPHIC_SMOOTHING_KM.
 */
export function precipitationOver(
  map: HexMap,
  p: Pick<ClimateParams, 'tileSizeKm' | 'windFromDeg' | 'precipitationMm'>,
  relief: Float32Array,
): Float32Array {
  const { count, neighbors } = map;
  const size = sizeForWidth(p.tileSizeKm);
  const isOcean = (i: number) => map.waterBody[i] === OCEAN;
  const precipitation = new Float32Array(count);
  const bearing = (p.windFromDeg * Math.PI) / 180;
  // Direction the air moves (x east, y south): opposite to where it comes from.
  const wind = { x: -Math.sin(bearing), y: Math.cos(bearing) };
  const proj = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
    proj[i] = x * wind.x + y * wind.y;
  }
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => proj[a]! - proj[b]!);
  /** Moisture of the air leaving each tile downwind, 1 = fresh off the open sea. */
  const moisture = new Float32Array(count);
  const tileKm = p.tileSizeKm;
  for (const i of order) {
    // Air arrives from the neighbours upwind, weighted by how directly upwind they are.
    let wsum = 0;
    let m = 0;
    let hUp = 0;
    let along = 0;
    for (let d = 0; d < 6; d++) {
      const off = NEIGHBOUR_OFFSETS[d]!;
      const c = -(off.x * wind.x + off.y * wind.y);
      if (c <= 0.1) continue;
      const n = neighbors[i * 6 + d]!;
      const w = c;
      wsum += w;
      along += w * c;
      if (n < 0) {
        m += w; // off the map: open sea
        hUp += 0;
      } else {
        m += w * moisture[n]!;
        hUp += w * relief[n]!;
      }
    }
    m = wsum > 0 ? m / wsum : 1;
    hUp = wsum > 0 ? hUp / wsum : 0;
    const stepKm = wsum > 0 ? (tileKm * along) / wsum : tileKm;

    if (isOcean(i)) {
      precipitation[i] = p.precipitationMm * m;
      moisture[i] = 1 - (1 - m) * Math.exp(-stepKm / RECHARGE_KM);
      continue;
    }
    const slope = (relief[i]! - hUp) / (stepKm * 1000);
    const factor = Math.min(
      MAX_RAIN_FACTOR,
      Math.max(MIN_RAIN_FACTOR, 1 + UPSLOPE_FACTOR * Math.max(0, slope) - LEE_FACTOR * Math.max(0, -slope)),
    );
    precipitation[i] = p.precipitationMm * m * factor;
    moisture[i] = m * Math.exp(-(m * factor * stepKm) / DEPLETION_KM);
  }
  return precipitation;
}

/** Distance (km) from each tile to the nearest ocean tile, along tile steps. */
export function distanceToOcean(map: HexMap, tileSizeKm: number): Float32Array {
  return stepDistance(map, tileSizeKm, (i) => map.waterBody[i] === OCEAN);
}
