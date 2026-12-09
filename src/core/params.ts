/** Everything that determines a generated map. Same params → same map. */
export interface MapParams {
  seed: string;
  /** Tiles across the map, corner to corner through the centre (rounded down to odd). */
  tilesAcross: number;
  /** Tile width, flat side to flat side (km). */
  tileSizeKm: number;

  /** Altitude of the highest peak (m). */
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

  /** Precipitation on every land and lake tile (mm/year); for now all of it runs off. */
  precipitationMm: number;
  /** Flow (m³/s) from which surface water counts as a river and is drawn. */
  riverMinFlow: number;
  /**
   * How deep the water table lies: depth below ground = factor × (drop to the
   * downstream tile + that tile's water-table depth).
   */
  waterTableDepthFactor: number;

  /**
   * Ice age. At the last glacial maximum, snow accumulated above this altitude (m),
   * the equilibrium-line altitude. Glaciers flowed down the valleys from there.
   */
  iceAgeSnowlineM: number;
  /** Ice gained or lost per metre above or below the snowline (m/yr per m). */
  iceBalanceGradient: number;
  /** Highest net snow accumulation (m of ice per year). */
  iceMaxAccumulation: number;
  /**
   * Glacial erosion: depth carved (m) by a glacier discharging 1 km³ of ice a year.
   * Depth grows with the square root of discharge.
   */
  glacialErosionM: number;
  /** Deepest a glacier can carve (m). */
  glacialMaxCarveM: number;
  /** Height of the end moraine left in front of each glacier terminus (m). */
  moraineHeightM: number;
}

export const DEFAULT_PARAMS: MapParams = {
  seed: 'strategy',
  tilesAcross: 55,
  tileSizeKm: 10,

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

  precipitationMm: 800,
  riverMinFlow: 15,
  waterTableDepthFactor: 0.25,

  iceAgeSnowlineM: 1000,
  iceBalanceGradient: 0.007,
  iceMaxAccumulation: 2,
  glacialErosionM: 450,
  glacialMaxCarveM: 1500,
  moraineHeightM: 60,
};

export const MIN_TILE_SIZE_KM = 1;
export const MAX_TILE_SIZE_KM = 20;

export const MIN_TILES_ACROSS = 11;
export const MAX_TILES_ACROSS = 301;
