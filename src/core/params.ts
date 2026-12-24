/** Everything that determines a generated map. Same params → same map. */
export interface MapParams {
  seed: string;
  /** Tiles across the map, corner to corner through the centre (rounded down to odd). */
  tilesAcross: number;
  /**
   * Tile width, flat side to flat side, which is also the distance between
   * neighbouring tile centres (km). Always TILE_SIZE_KM in the game; tests use
   * coarser tiles for speed, which the generator allows because it works in km.
   */
  tileSizeKm: number;

  /** Altitude the highest peaks approach (m); hills can add a little more. */
  maxElevationM: number;
  /** Depth of the deepest open ocean (m, positive). */
  maxDepthM: number;
  /** Depth at the outer edge of the continental shelf (m, positive). */
  shelfDepthM: number;

  /** Main island nominal radius, as a fraction of the map radius. */
  mainIslandSize: number;
  /** How ragged the main island's coastline is (0 = circle). */
  coastRoughness: number;
  /** Strength of mountain ranges on land. */
  mountainStrength: number;

  /** Number of outlying islands; 'auto' scales with the map's size in km. */
  islandCount: number | 'auto';
  /** Inner and outer edge of the band island centres are placed in, as fractions of
   *  the distance from the map centre to the middle of a map side. */
  islandBandInner: number;
  islandBandOuter: number;
  /** Range of outlying island radii (km). */
  islandSizeKm: [min: number, max: number];

  /**
   * Closed inland basins become lakes only if at least this deep (m) and at most
   * `maxLakeAreaKm2` in area; others fill with sediment and become flat basin floors.
   * Basins carved by glaciers are exempt from the area limit.
   */
  minLakeDepthM: number;
  maxLakeAreaKm2: number;

  /** Mean annual temperature at sea level in the middle of the map (°C). */
  seaLevelTempC: number;
  /** Seasonal swing on the coast (°C): warmest month ≈ mean + swing, coldest ≈ mean − swing. */
  seasonalSwingC: number;
  /** Extra seasonal swing far inland (°C). */
  continentalityC: number;
  /** Cooling towards the north (top of the map), °C per 100 km. */
  northCoolingPer100Km: number;
  /** Compass direction the prevailing wind blows from (degrees; 270 = west). */
  windFromDeg: number;
  /** Precipitation on low ground facing the wind, near the coast (mm/yr). */
  precipitationMm: number;
  /** Latitude of the map centre (°N), for the sun's height and day length. */
  latitudeDeg: number;
  /** Flow (m³/s) from which surface water counts as a river (an obstacle; floodplains). Smaller streams are drawn too. */
  riverMinFlow: number;
  /**
   * How deep the water table lies: depth below ground = factor × (drop to the
   * downstream tile + that tile's water-table depth).
   */
  waterTableDepthFactor: number;

  /**
   * How much colder (°C) the glacial maximum was than today. Lowers the snowline
   * by cooling / 6.5 °C per km, and so sets how much of the land the ice covered.
   */
  iceAgeCoolingC: number;
  /**
   * Total time (thousands of years) under ice-age conditions, over all glacial
   * cycles. Sets how deep the ice carved; 0 for a world without an ice-age history.
   */
  iceAgeDurationKyr: number;
  /** Ice gained or lost per metre above or below the snowline (m/yr per m). */
  iceBalanceGradient: number;
  /**
   * How much lower (m) the ice-age snowline is for each doubling of snowfall:
   * the side facing the wind gets more snow and so more ice. 0: snow falls evenly.
   */
  iceSnowlinePerDoublingM: number;
  /** Highest net snow accumulation, where an average amount of snow falls (m of ice per year). */
  iceMaxAccumulation: number;
  /**
   * Glacial erosion: depth carved (m) by a glacier discharging 1 km³ of ice a year
   * over a 100 000-year ice age. Grows with √discharge and linearly with duration.
   */
  glacialErosionM: number;
  /** Deepest a glacier can carve (m). */
  glacialMaxCarveM: number;
  /** Height of the biggest end moraines, where most ice arrived (m). */
  moraineHeightM: number;
}

/** The game's tile size: 1 km between neighbouring tile centres (0.87 km² per tile). */
export const TILE_SIZE_KM = 1;

export const DEFAULT_PARAMS: MapParams = {
  seed: 'strategy',
  tilesAcross: 275,
  tileSizeKm: TILE_SIZE_KM,

  maxElevationM: 3000,
  maxDepthM: 4000,
  shelfDepthM: 150,

  mainIslandSize: 0.48,
  coastRoughness: 0.35,
  mountainStrength: 1,

  islandCount: 'auto',
  islandBandInner: 0.66,
  islandBandOuter: 0.82,
  islandSizeKm: [8, 22],

  minLakeDepthM: 30,
  maxLakeAreaKm2: 1000,

  seaLevelTempC: 7,
  seasonalSwingC: 10,
  continentalityC: 5,
  northCoolingPer100Km: 0.7,
  windFromDeg: 250,
  precipitationMm: 1000,
  latitudeDeg: 60,
  riverMinFlow: 5,
  waterTableDepthFactor: 0.25,

  iceAgeCoolingC: 14,
  iceAgeDurationKyr: 500,
  iceBalanceGradient: 0.007,
  iceSnowlinePerDoublingM: 300,
  iceMaxAccumulation: 2,
  glacialErosionM: 450,
  glacialMaxCarveM: 1500,
  moraineHeightM: 60,
};

export const MIN_TILES_ACROSS = 11;
export const MAX_TILES_ACROSS = 301;
