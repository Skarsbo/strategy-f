import { Biome } from './gen/biome';
import { hexToPixel, sizeForWidth } from './hex';
import { DRY, HexMap, OCEAN } from './map';

/**
 * Wildlife: where animals can live (habitat) and how many there are (population).
 *
 * Habitat is a carrying capacity per tile (animals per km² the land can feed),
 * from biome, climate, snow and water. Populations live on a square grid whose
 * cells are about one home range across — a few km for hares and deer, tens of
 * km for wolves, bears and reindeer — because an animal belongs to an area, not
 * to a tile. Each cell holds a number of animals; a tile's density is its
 * habitat times how full the surrounding cells are (interpolated), so good
 * ground within a cell still holds more animals than poor ground.
 *
 * Each year populations grow towards capacity (Ricker), spread from fuller to
 * emptier cells, and lose what is hunted or fished. Hunting in one tile takes
 * animals from the cells around it; animals from neighbouring cells then move
 * in. For a wide-ranging species that means one hunted valley drains a whole
 * region; for hares it is felt only nearby.
 */

export type SpeciesId =
  | 'hare'
  | 'deer'
  | 'elk'
  | 'boar'
  | 'reindeer'
  | 'beaver'
  | 'wolf'
  | 'bear'
  | 'lakeFish'
  | 'salmon'
  | 'seaFish'
  | 'shellfish'
  | 'seal';

export interface SpeciesInfo {
  id: SpeciesId;
  name: string;
  /** What they are to people. */
  use: string;
  /** Density on the best habitat (per km²), in `unit`. */
  maxDensity: number;
  unit: string;
  /** Typical home range across (km); sets the population grid. */
  rangeKm: number;
  /** Yearly growth rate at low density (Ricker r). */
  growth: number;
  /** Large predators, dangerous to people and herds. */
  dangerous?: boolean;
}

export const SPECIES: readonly SpeciesInfo[] = [
  { id: 'hare', name: 'hares', use: 'small game, furs', maxDensity: 20, unit: 'animals', rangeKm: 1, growth: 1.0 },
  { id: 'deer', name: 'red and roe deer', use: 'game, hides', maxDensity: 10, unit: 'animals', rangeKm: 4, growth: 0.35 },
  { id: 'elk', name: 'elk (moose)', use: 'big game, hides', maxDensity: 1.2, unit: 'animals', rangeKm: 10, growth: 0.25 },
  { id: 'boar', name: 'wild boar', use: 'game', maxDensity: 5, unit: 'animals', rangeKm: 5, growth: 0.8 },
  { id: 'reindeer', name: 'wild reindeer', use: 'big game, hides, antler', maxDensity: 3, unit: 'animals', rangeKm: 40, growth: 0.25 },
  { id: 'beaver', name: 'beavers', use: 'furs, castoreum', maxDensity: 0.8, unit: 'animals', rangeKm: 5, growth: 0.3 },
  { id: 'wolf', name: 'wolves', use: 'furs; take livestock', maxDensity: 0.03, unit: 'animals', rangeKm: 30, growth: 0.3, dangerous: true },
  { id: 'bear', name: 'brown bears', use: 'furs, meat; dangerous', maxDensity: 0.03, unit: 'animals', rangeKm: 25, growth: 0.1, dangerous: true },
  { id: 'lakeFish', name: 'lake fish', use: 'food', maxDensity: 8, unit: 't', rangeKm: 8, growth: 0.5 },
  { id: 'salmon', name: 'salmon', use: 'food, trade', maxDensity: 3, unit: 't', rangeKm: 20, growth: 0.4 },
  { id: 'seaFish', name: 'cod and herring', use: 'food, trade', maxDensity: 15, unit: 't', rangeKm: 40, growth: 0.5 },
  { id: 'shellfish', name: 'mussels, oysters and lobster', use: 'food', maxDensity: 10, unit: 't', rangeKm: 2, growth: 0.3 },
  { id: 'seal', name: 'seals', use: 'blubber, hides', maxDensity: 2, unit: 'animals', rangeKm: 40, growth: 0.15 },
];

export const SPECIES_BY_ID = Object.fromEntries(SPECIES.map((s) => [s.id, s])) as Record<SpeciesId, SpeciesInfo>;

/** Abundance relative to the species' best habitat, in words. */
export function abundanceLabel(relative: number): string {
  if (relative >= 0.5) return 'plentiful';
  if (relative >= 0.2) return 'common';
  if (relative >= 0.05) return 'scarce';
  return 'absent';
}

/** Prey weight (kg per animal) feeding wolves. */
const PREY_KG: Partial<Record<SpeciesId, number>> = { deer: 80, elk: 350, boar: 70, reindeer: 90 };
/** Wolves per kg of prey biomass (≈ one wolf per 60 t of ungulates). */
const WOLVES_PER_PREY_KG = 1 / 60000;
/** Share of the difference in fill that moves between neighbouring cells each year. */
const DISPERSAL = 0.2;
/** Years run at the start so populations settle across the grid. */
const SETTLE_YEARS = 8;

interface ClimateInput {
  tileSizeKm: number;
  riverMinFlow: number;
}

export class Wildlife {
  /** Carrying capacity per tile (per km², in the species' unit), by species. */
  readonly habitat: Record<SpeciesId, Float32Array>;
  /** Current density per tile (per km²), by species. */
  readonly density: Record<SpeciesId, Float32Array>;
  private readonly pops: Record<SpeciesId, PopulationGrid>;
  private readonly map: HexMap;
  private readonly tileKm2: number;

  constructor(map: HexMap, p: ClimateInput) {
    this.map = map;
    this.tileKm2 = HexMap.tileAreaM2(p.tileSizeKm) / 1e6;
    this.habitat = habitats(map, p);
    this.pops = {} as Record<SpeciesId, PopulationGrid>;
    this.density = {} as Record<SpeciesId, Float32Array>;
    for (const s of SPECIES) {
      this.pops[s.id] = new PopulationGrid(map, p.tileSizeKm, Math.max(s.rangeKm, p.tileSizeKm), this.habitat[s.id], this.tileKm2);
      this.density[s.id] = new Float32Array(map.count);
    }
    // Wolves start at the capacity their prey allows.
    this.updateWolfHabitat();
    this.pops.wolf.fillToCapacity();
    for (let y = 0; y < SETTLE_YEARS; y++) this.year();
    this.refresh();
  }

  /** One year: growth, dispersal, and wolf capacity following their prey. */
  step(): void {
    this.year();
    this.refresh();
  }

  private year(): void {
    for (const s of SPECIES) this.pops[s.id].step(s.growth);
    this.updateWolfHabitat();
  }

  /**
   * Hunt or fish `amount` (animals, or tonnes for fish) of a species in a tile.
   * Takes from the population around the tile; returns what was actually taken.
   */
  harvest(id: SpeciesId, tile: number, amount: number): number {
    const taken = this.pops[id].take(tile, amount);
    this.density[id].set(this.pops[id].densities());
    return taken;
  }

  /** Density relative to the species' best habitat (0–1). */
  relative(id: SpeciesId, tile: number): number {
    return this.density[id][tile]! / SPECIES_BY_ID[id].maxDensity;
  }

  /** Total population of a species on the map. */
  total(id: SpeciesId): number {
    return this.pops[id].total();
  }

  private refresh(): void {
    for (const s of SPECIES) this.density[s.id].set(this.pops[s.id].densities());
  }

  /** Wolves: capacity from the prey biomass within their range. */
  private updateWolfHabitat(): void {
    const prey = new Float32Array(this.map.count);
    for (const [id, kg] of Object.entries(PREY_KG) as [SpeciesId, number][]) {
      const d = this.pops[id].densities();
      for (let i = 0; i < prey.length; i++) prey[i] = prey[i]! + d[i]! * kg;
    }
    const wolf = this.habitat.wolf;
    const max = SPECIES_BY_ID.wolf.maxDensity;
    for (let i = 0; i < prey.length; i++) {
      wolf[i] = this.map.waterBody[i] === DRY ? Math.min(max, prey[i]! * WOLVES_PER_PREY_KG) : 0;
    }
    this.pops.wolf.setCapacity(wolf);
  }
}

/**
 * A population on a square grid of cells about one home range across. Cells
 * hold animals and capacity (sums over the tiles nearest them).
 */
class PopulationGrid {
  private readonly cols: number;
  private readonly rows: number;
  private readonly cellOf: Int32Array;
  private readonly capacity: Float64Array;
  private readonly count: Float64Array;
  /** Bilinear interpolation between cell centres: top-left cell and weights per tile. */
  private readonly corner: Int32Array;
  private readonly fx: Float32Array;
  private readonly fy: Float32Array;
  private habitat: Float32Array;

  constructor(
    map: HexMap,
    tileSizeKm: number,
    cellKm: number,
    habitat: Float32Array,
    private readonly tileKm2: number,
  ) {
    const size = sizeForWidth(tileSizeKm);
    const n = map.count;
    const xs = new Float32Array(n);
    const ys = new Float32Array(n);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
      xs[i] = x;
      ys[i] = y;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    // One spare cell on every side so interpolation never leaves the grid.
    this.cols = Math.ceil((maxX - minX) / cellKm) + 3;
    this.rows = Math.ceil((maxY - minY) / cellKm) + 3;
    const x0 = minX - cellKm;
    const y0 = minY - cellKm;
    this.cellOf = new Int32Array(n);
    this.corner = new Int32Array(n);
    this.fx = new Float32Array(n);
    this.fy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const gx = (xs[i]! - x0) / cellKm;
      const gy = (ys[i]! - y0) / cellKm;
      this.cellOf[i] = Math.floor(gy) * this.cols + Math.floor(gx);
      // Cell centres are at integer + 0.5.
      const cx = Math.floor(gx - 0.5);
      const cy = Math.floor(gy - 0.5);
      this.corner[i] = cy * this.cols + cx;
      this.fx[i] = gx - 0.5 - cx;
      this.fy[i] = gy - 0.5 - cy;
    }
    this.capacity = new Float64Array(this.cols * this.rows);
    this.count = new Float64Array(this.cols * this.rows);
    this.habitat = habitat;
    this.setCapacity(habitat);
    this.count.set(this.capacity);
  }

  setCapacity(habitat: Float32Array): void {
    this.habitat = habitat;
    this.capacity.fill(0);
    for (let i = 0; i < habitat.length; i++) {
      const c = this.cellOf[i]!;
      this.capacity[c] = this.capacity[c]! + habitat[i]! * this.tileKm2;
    }
  }

  fillToCapacity(): void {
    this.count.set(this.capacity);
  }

  step(growth: number): void {
    const { capacity, count, cols, rows } = this;
    // Growth towards capacity; cells without habitat empty out.
    for (let c = 0; c < count.length; c++) {
      const k = capacity[c]!;
      const n = count[c]!;
      count[c] = k > 1e-9 ? n * Math.exp(growth * (1 - n / k)) : 0;
    }
    // Dispersal: animals move from fuller to emptier cells (by fill, so towards habitat).
    const delta = new Float64Array(count.length);
    const fill = (c: number) => count[c]! / capacity[c]!;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const a = r * cols + col;
        if (capacity[a]! <= 1e-9) continue;
        for (const b of [col + 1 < cols ? a + 1 : -1, r + 1 < rows ? a + cols : -1]) {
          if (b < 0 || capacity[b]! <= 1e-9) continue;
          const flow = (DISPERSAL / 4) * (fill(a) - fill(b)) * Math.min(capacity[a]!, capacity[b]!);
          delta[a] = delta[a]! - flow;
          delta[b] = delta[b]! + flow;
        }
      }
    }
    for (let c = 0; c < count.length; c++) count[c] = Math.max(0, count[c]! + delta[c]!);
  }

  /** Remove up to `amount` from the cells around a tile; returns what was taken. */
  take(tile: number, amount: number): number {
    const cells = this.corners(tile);
    let available = 0;
    for (const [c, w] of cells) available += w * this.count[c]!;
    const share = available > 0 ? Math.min(1, amount / available) : 0;
    let taken = 0;
    for (const [c, w] of cells) {
      const t = this.count[c]! * w * share;
      this.count[c] = this.count[c]! - t;
      taken += t;
    }
    return taken;
  }

  /** Density per tile (per km²): habitat × interpolated fill of the cells around it. */
  densities(): Float32Array {
    const out = new Float32Array(this.habitat.length);
    for (let i = 0; i < out.length; i++) {
      const h = this.habitat[i]!;
      if (h <= 0) continue;
      const k = this.corner[i]!;
      const fx = this.fx[i]!;
      const fy = this.fy[i]!;
      let sum = 0;
      let weight = 0;
      const add = (c: number, w: number) => {
        const cap = this.capacity[c]!;
        if (cap <= 1e-9 || w <= 0) return;
        sum += (w * this.count[c]!) / cap;
        weight += w;
      };
      add(k, (1 - fx) * (1 - fy));
      add(k + 1, fx * (1 - fy));
      add(k + this.cols, (1 - fx) * fy);
      add(k + this.cols + 1, fx * fy);
      out[i] = weight > 0 ? h * (sum / weight) : 0;
    }
    return out;
  }

  total(): number {
    let s = 0;
    for (let c = 0; c < this.count.length; c++) s += this.count[c]!;
    return s;
  }

  private corners(i: number): [number, number][] {
    const k = this.corner[i]!;
    const fx = this.fx[i]!;
    const fy = this.fy[i]!;
    return [
      [k, (1 - fx) * (1 - fy)],
      [k + 1, fx * (1 - fy)],
      [k + this.cols, (1 - fx) * fy],
      [k + this.cols + 1, fx * fy],
    ];
  }
}

// --- Habitat ---------------------------------------------------------------

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Suitability of each biome (0–1) for the land species. */
const BIOME_SUIT: Partial<Record<SpeciesId, Partial<Record<number, number>>>> = {
  hare: {
    [Biome.GRASSLAND]: 1, [Biome.HEATH]: 0.8, [Biome.STEPPE]: 0.7, [Biome.MIXED]: 0.7, [Biome.DECIDUOUS]: 0.6,
    [Biome.BOREAL]: 0.4, [Biome.PINE]: 0.4, [Biome.TUNDRA]: 0.35, [Biome.BOG]: 0.3, [Biome.BARREN]: 0.05,
  },
  deer: {
    [Biome.DECIDUOUS]: 1, [Biome.MIXED]: 1, [Biome.GRASSLAND]: 0.6, [Biome.PINE]: 0.5, [Biome.BOREAL]: 0.35,
    [Biome.HEATH]: 0.3, [Biome.STEPPE]: 0.2, [Biome.BOG]: 0.15, [Biome.TUNDRA]: 0.1,
  },
  elk: {
    [Biome.BOREAL]: 1, [Biome.BOG]: 0.8, [Biome.PINE]: 0.8, [Biome.MIXED]: 0.6, [Biome.DECIDUOUS]: 0.3,
    [Biome.TUNDRA]: 0.1, [Biome.HEATH]: 0.1,
  },
  boar: { [Biome.DECIDUOUS]: 1, [Biome.MIXED]: 0.8, [Biome.GRASSLAND]: 0.3, [Biome.PINE]: 0.3, [Biome.BOREAL]: 0.15, [Biome.BOG]: 0.2 },
  reindeer: {
    [Biome.TUNDRA]: 1, [Biome.HEATH]: 0.6, [Biome.BARREN]: 0.4, [Biome.BOREAL]: 0.45, [Biome.BOG]: 0.3, [Biome.PINE]: 0.3,
  },
  bear: {
    [Biome.BOREAL]: 1, [Biome.MIXED]: 0.9, [Biome.PINE]: 0.8, [Biome.DECIDUOUS]: 0.7, [Biome.BOG]: 0.5,
    [Biome.TUNDRA]: 0.35, [Biome.HEATH]: 0.2,
  },
};

const FOREST = new Set<number>([Biome.BOREAL, Biome.PINE, Biome.MIXED, Biome.DECIDUOUS, Biome.BOG]);

/** Rivers steeper than this (m/m) are cascades salmon cannot climb. */
const SALMON_MAX_GRADIENT = 0.03;
/** Smallest stream salmon spawn in (m³/s). */
const SALMON_MIN_FLOW = 2;
/** Beavers dam streams and small rivers in this flow range (m³/s). */
const BEAVER_FLOW: [number, number] = [0.1, 40];

function habitats(map: HexMap, p: ClimateInput): Record<SpeciesId, Float32Array> {
  const n = map.count;
  const out = {} as Record<SpeciesId, Float32Array>;
  for (const s of SPECIES) out[s.id] = new Float32Array(n);
  const salmonRiver = salmonReach(map, p.tileSizeKm);

  for (let i = 0; i < n; i++) {
    const t = map.temperature[i]!;
    const swing = map.seasonality[i]!;
    const summer = t + swing;
    const winter = t - swing;
    const wb = map.waterBody[i]!;
    // Deep, lasting snow: cold winters with plenty of precipitation.
    const snow = smoothstep(0, 1, (map.precipitation[i]! / 1000) * smoothstep(-2, -12, winter) * 1.5);
    // Plant growth feeding grazers.
    const productivity = smoothstep(4, 16, summer);

    if (wb === DRY) {
      const biome = map.biome[i]!;
      const suit = (id: SpeciesId) => BIOME_SUIT[id]?.[biome] ?? 0;
      out.hare[i] = suit('hare') * (0.4 + 0.6 * productivity);
      out.deer[i] = suit('deer') * productivity * (1 - 0.7 * snow);
      // Elk like it cool: heat-stressed above ~17 °C summers.
      out.elk[i] = suit('elk') * smoothstep(5, 10, summer) * (1 - smoothstep(16, 20, summer)) * (1 - 0.3 * snow);
      // Boar root for food: shut out by frozen ground and deep snow.
      out.boar[i] = suit('boar') * productivity * (1 - snow) * smoothstep(-10, -3, winter);
      out.reindeer[i] = suit('reindeer') * (1 - smoothstep(12, 16, summer));
      out.bear[i] = suit('bear') * (0.7 + 0.3 * (salmonNearby(map, i, salmonRiver) ? 1 : 0));

      // Beavers: forest streams and lake shores.
      const f = map.flow[i]!;
      const nearLake = hasNeighbour(map, i, (j) => map.waterBody[j]! > OCEAN);
      const stream = f >= BEAVER_FLOW[0] && f <= BEAVER_FLOW[1];
      out.beaver[i] = FOREST.has(biome) && (stream || nearLake) ? (stream ? 1 : 0.6) * smoothstep(8, 12, summer) : 0;
    }

    if (wb > OCEAN) {
      // Lakes: warm and shallow are productive, deep cold ones poor.
      const depth = map.depth(i);
      out.lakeFish[i] = (0.25 + 0.75 * smoothstep(8, 18, summer)) * (1 - 0.6 * smoothstep(10, 60, depth));
    }
    if (salmonRiver[i]) {
      // Spawning rivers and lakes on the way: best in mid-sized rivers.
      out.salmon[i] = Math.min(1, 0.3 + 0.2 * Math.log10(map.flow[i]! / SALMON_MIN_FLOW + 1) * 3);
    }

    if (wb === OCEAN) {
      const depth = map.depth(i);
      // Banks and shelf; cold water is richer.
      const shelf = 1 - smoothstep(150, 400, depth);
      const cold = 0.6 + 0.4 * (1 - smoothstep(8, 16, t));
      out.seaFish[i] = shelf * cold * (0.5 + 0.5 * smoothstep(5, 40, depth));
      const coast = hasNeighbour(map, i, (j) => map.waterBody[j] !== OCEAN);
      out.shellfish[i] = coast ? 1 - smoothstep(20, 60, depth) : 0;
      // Seals haul out on coasts and ice; most where the water is cold.
      out.seal[i] = (coast ? 1 : 0.3 * shelf) * (0.4 + 0.6 * (1 - smoothstep(4, 12, summer)));
    }
  }

  for (const s of SPECIES) {
    const h = out[s.id];
    for (let i = 0; i < n; i++) h[i] = h[i]! * s.maxDensity;
  }
  return out;
}

function hasNeighbour(map: HexMap, i: number, test: (j: number) => boolean): boolean {
  for (let d = 0; d < 6; d++) {
    const j = map.neighbors[i * 6 + d]!;
    if (j >= 0 && test(j)) return true;
  }
  return false;
}

function salmonNearby(map: HexMap, i: number, river: Uint8Array): boolean {
  return river[i] === 1 || hasNeighbour(map, i, (j) => river[j] === 1);
}

/**
 * Rivers and lakes salmon can reach from the sea: follow each tile downstream
 * to the sea; waterfalls and steep cascades on the way block it.
 */
function salmonReach(map: HexMap, tileSizeKm: number): Uint8Array {
  const n = map.count;
  // 0 unknown, 1 reachable, 2 blocked.
  const state = new Uint8Array(n);
  const path: number[] = [];
  for (let start = 0; start < n; start++) {
    if (state[start] || map.waterBody[start] === OCEAN) continue;
    path.length = 0;
    let i = start;
    let result = 2;
    for (;;) {
      if (state[i]) {
        result = state[i]!;
        break;
      }
      path.push(i);
      const j = map.downstream[i]!;
      if (j < 0 || map.flow[i]! < SALMON_MIN_FLOW || map.waterfall[i]! > 0) break;
      const drop = map.surface(i) - map.surface(j);
      if (map.waterBody[i] === DRY && drop / (tileSizeKm * 1000) > SALMON_MAX_GRADIENT) break;
      if (map.waterBody[j] === OCEAN) {
        result = 1;
        break;
      }
      i = j;
    }
    // Everything on the path shares the verdict: below a block the walk would have
    // continued, and flow only grows downstream, so a too-small stream has only smaller ones above.
    for (const k of path) state[k] = result;
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = state[i] === 1 && map.flow[i]! >= SALMON_MIN_FLOW ? 1 : 0;
  return out;
}
