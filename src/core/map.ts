import { DIRECTIONS, hexLength, hexagonTileCount } from './hex';

/** waterBody value for dry land. */
export const DRY = 0;
/** waterBody value for the sea. Lakes are numbered from FIRST_LAKE upwards. */
export const OCEAN = 1;
export const FIRST_LAKE = 2;

/**
 * A hexagon-shaped map of radius `radius` (2·radius + 1 tiles across).
 *
 * Tiles are stored in flat typed arrays indexed 0…count-1, row by row
 * (r = -radius … radius, q ascending within each row). All altitudes are in
 * metres relative to sea level.
 */
export class HexMap {
  readonly radius: number;
  readonly count: number;
  readonly q: Int16Array;
  readonly r: Int16Array;
  /** 6 neighbour indices per tile, in DIRECTIONS order; -1 where off the map. */
  readonly neighbors: Int32Array;
  /** Ground altitude (m). For water tiles this is the seabed or lakebed. */
  readonly ground: Float32Array;
  /**
   * Water level (m). For ocean and lake tiles: the water surface. For land: the
   * water table, the top of the groundwater (≤ ground; equal to it along rivers).
   */
  readonly water: Float32Array;
  /** DRY, OCEAN, or a lake id ≥ FIRST_LAKE. */
  readonly waterBody: Int32Array;
  /**
   * Where surface water from this tile goes next: the receiving tile's index, or
   * -1 for the ocean and for land on the map edge (drains off the map).
   */
  readonly downstream: Int32Array;
  /** Surface water flowing out of this tile (m³/s): its own runoff plus everything upstream. */
  readonly flow: Float32Array;
  /** Mean ice discharge through this tile at the last glacial maximum (m³/yr); 0 if never glaciated. */
  readonly iceFlux: Float32Array;
  /** Ice thickness (m) at the last glacial maximum; 0 if never glaciated. */
  readonly iceThickness: Float32Array;
  /** Altitude (m) of the ice surface at the last glacial maximum; only meaningful where iceThickness > 0. */
  readonly iceSurface: Float32Array;
  /** Depth of rock removed by glaciers (m). Negative where moraine was deposited. */
  readonly glacialErosion: Float32Array;
  /** Share (0–1) of the tile covered by an end moraine: gravel ridges left at the front of the ice. */
  readonly moraine: Float32Array;
  /** Meltwater running through this tile outside the ice at the glacial maximum (m³/s). */
  readonly meltwater: Float32Array;
  /** Height (m) of the waterfall where this tile's stream drops out of a hanging valley; 0 if none. */
  readonly waterfall: Float32Array;
  /** Sediment filling a former closed basin (m); 0 elsewhere. */
  readonly sediment: Float32Array;

  /** Mean annual air temperature at the surface (°C). */
  readonly temperature: Float32Array;
  /** Seasonal swing (°C): the warmest month is about temperature + seasonality, the coldest − seasonality. */
  readonly seasonality: Float32Array;
  /** Precipitation (mm/yr). */
  readonly precipitation: Float32Array;
  /** Growing-season sunlight relative to level ground (1 = level; south-facing slopes more). */
  readonly insolation: Float32Array;
  /** Precipitation left after evaporation and transpiration (mm/yr); feeds the rivers. */
  readonly runoff: Float32Array;
  /** Today's altitude (m) of the highest shoreline after the ice age; ≤ 0 where the land was not pushed down. */
  readonly marineLimit: Float32Array;
  /** 1 where the sea flooded the land after the ice age (below the old shoreline). */
  readonly postglacialSea: Uint8Array;
  /** Soil class (see soil.ts); 0 for water. */
  readonly soil: Uint8Array;
  /** Soil depth to bedrock (m). */
  readonly soilDepth: Float32Array;
  /** Biome (see biome.ts); 0 for water. */
  readonly biome: Uint8Array;
  /** Share of the ground under trees, 0–1. */
  readonly treeCover: Float32Array;
  /** Shares of the trees (summing to 1 on land): broadleaf (oak, ash, elm, lime), conifer (pine, spruce), birch. */
  readonly broadleaf: Float32Array;
  readonly conifer: Float32Array;
  readonly birch: Float32Array;
  /** Bedrock type (see geology.ts), under water too. */
  readonly bedrock: Uint8Array;
  /** The rock most of the soil was made from: the bedrock, or rock carried in by ice or rivers. */
  readonly parentRock: Uint8Array;
  /** Lime and plant nutrients in the soil's mineral material, 0–1 (from the rocks it came from). */
  readonly soilBase: Float32Array;

  private readonly rowStart: Int32Array;

  constructor(radius: number) {
    this.radius = radius;
    this.count = hexagonTileCount(radius);
    this.q = new Int16Array(this.count);
    this.r = new Int16Array(this.count);
    this.rowStart = new Int32Array(2 * radius + 1);

    let i = 0;
    for (let r = -radius; r <= radius; r++) {
      this.rowStart[r + radius] = i;
      const qMin = Math.max(-radius, -r - radius);
      const qMax = Math.min(radius, -r + radius);
      for (let q = qMin; q <= qMax; q++, i++) {
        this.q[i] = q;
        this.r[i] = r;
      }
    }

    this.neighbors = new Int32Array(this.count * 6);
    for (let t = 0; t < this.count; t++) {
      for (let d = 0; d < 6; d++) {
        const dir = DIRECTIONS[d]!;
        this.neighbors[t * 6 + d] = this.indexOf(this.q[t]! + dir.q, this.r[t]! + dir.r);
      }
    }

    this.ground = new Float32Array(this.count);
    this.water = new Float32Array(this.count);
    this.waterBody = new Int32Array(this.count);
    this.downstream = new Int32Array(this.count).fill(-1);
    this.flow = new Float32Array(this.count);
    this.iceFlux = new Float32Array(this.count);
    this.iceThickness = new Float32Array(this.count);
    this.iceSurface = new Float32Array(this.count);
    this.glacialErosion = new Float32Array(this.count);
    this.moraine = new Float32Array(this.count);
    this.meltwater = new Float32Array(this.count);
    this.waterfall = new Float32Array(this.count);
    this.sediment = new Float32Array(this.count);
    this.temperature = new Float32Array(this.count);
    this.seasonality = new Float32Array(this.count);
    this.precipitation = new Float32Array(this.count);
    this.insolation = new Float32Array(this.count).fill(1);
    this.runoff = new Float32Array(this.count);
    this.marineLimit = new Float32Array(this.count);
    this.postglacialSea = new Uint8Array(this.count);
    this.soil = new Uint8Array(this.count);
    this.soilDepth = new Float32Array(this.count);
    this.biome = new Uint8Array(this.count);
    this.treeCover = new Float32Array(this.count);
    this.broadleaf = new Float32Array(this.count);
    this.conifer = new Float32Array(this.count);
    this.birch = new Float32Array(this.count);
    this.bedrock = new Uint8Array(this.count);
    this.parentRock = new Uint8Array(this.count);
    this.soilBase = new Float32Array(this.count);
  }

  /** Area of one tile (m²). */
  static tileAreaM2(tileSizeKm: number): number {
    return (Math.sqrt(3) / 2) * (tileSizeKm * 1000) ** 2;
  }

  /** Tile index for (q, r), or -1 if outside the map. */
  indexOf(q: number, r: number): number {
    const R = this.radius;
    if (hexLength(q, r) > R) return -1;
    const qMin = Math.max(-R, -r - R);
    return this.rowStart[r + R]! + (q - qMin);
  }

  /** True for tiles on the outermost ring. */
  isEdge(i: number): boolean {
    return hexLength(this.q[i]!, this.r[i]!) === this.radius;
  }

  isWater(i: number): boolean {
    return this.waterBody[i] !== DRY;
  }

  isLake(i: number): boolean {
    return this.waterBody[i]! >= FIRST_LAKE;
  }

  /** Direction (DIRECTIONS order) from tile i to its neighbour j, or -1 if they aren't neighbours. */
  directionTo(i: number, j: number): number {
    for (let d = 0; d < 6; d++) if (this.neighbors[i * 6 + d] === j) return d;
    return -1;
  }

  /** Whether any neighbour of tile i passes `test`. */
  hasNeighbour(i: number, test: (j: number) => boolean): boolean {
    for (let d = 0; d < 6; d++) {
      const j = this.neighbors[i * 6 + d]!;
      if (j >= 0 && test(j)) return true;
    }
    return false;
  }

  /** Water depth (m); 0 for dry land. */
  depth(i: number): number {
    return this.isWater(i) ? this.water[i]! - this.ground[i]! : 0;
  }

  /** Altitude of the visible surface: the water surface for water tiles, else the ground. */
  surface(i: number): number {
    return this.isWater(i) ? this.water[i]! : this.ground[i]!;
  }
}
