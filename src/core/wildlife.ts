import { Biome } from './gen/biome';
import { potentialEvaporation } from './gen/climate';
import { SUN_WARMING_C } from './gen/insolation';
import { hexToPixel, sizeForWidth } from './hex';
import { DRY, HexMap, OCEAN } from './map';

/**
 * Wildlife: where animals can live (habitat) and how many there are (population).
 *
 * Habitat is a carrying capacity per tile (animals per km² the land can feed),
 * from ground cover, climate, snow and water. Populations live on a square grid whose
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
 *
 * Predators follow their food but never eat into it: wolves' capacity comes from
 * the deer, moose, boar and reindeer there are, bears' partly from salmon, seals'
 * partly from sea fish. Prey numbers depend only on their habitat and on people,
 * so there is no predator–prey cycle; hunting the prey lowers the predators a
 * few years later.
 *
 * Migration is seasonal and leaves the yearly numbers alone. Some species move
 * between a summer and a winter range (reindeer to the mountains, deer and moose
 * down from deep snow): the animals within the migration distance are spread
 * over the summer or the winter range by the calendar. Others leave the map or
 * hibernate outside their season (geese, seabirds, salmon at sea, bears in
 * dens), except where the winter lets some stay.
 */

export type SpeciesId =
  | 'hare'
  | 'deer'
  | 'moose'
  | 'boar'
  | 'reindeer'
  | 'beaver'
  | 'marten'
  | 'fox'
  | 'squirrel'
  | 'otter'
  | 'wolf'
  | 'bear'
  | 'grouse'
  | 'ptarmigan'
  | 'duck'
  | 'goose'
  | 'eider'
  | 'seabird'
  | 'lakeFish'
  | 'salmon'
  | 'seaFish'
  | 'shellfish'
  | 'seal';

export type SpeciesGroup = 'game' | 'fur' | 'predator' | 'bird' | 'water';

export const SPECIES_GROUPS: Record<SpeciesGroup, string> = {
  game: 'Game',
  fur: 'Fur animals',
  predator: 'Predators',
  bird: 'Birds',
  water: 'Fish and sea',
};

export interface Migration {
  /**
   * shift: moves between a summer and a winter range within `distanceKm`.
   * away: leaves the map (or hibernates) outside its season, except where the
   * winter lets some stay.
   */
  kind: 'shift' | 'away';
  distanceKm?: number;
  /** Weeks (0–51) over which they move to the summer range, or arrive. */
  spring: [number, number];
  /** Weeks over which they move to the winter range, or leave. */
  autumn: [number, number];
  /** What they do, for the player. */
  note: string;
  /** Where they are when not here, in a word or two. */
  absent: string;
}

export interface SpeciesInfo {
  id: SpeciesId;
  group: SpeciesGroup;
  name: string;
  /** What they are to people. */
  use: string;
  /** Density on the best habitat (per km²), in `unit`. */
  maxDensity: number;
  unit: string;
  /** Typical home range across (km); sets the population grid. */
  rangeKm: number;
  /** Yearly growth rate at low density (Ricker r; at most 1 so numbers settle without overshooting). */
  growth: number;
  /** Large predators, dangerous to people and herds. */
  dangerous?: boolean;
  migration?: Migration;
}

export const SPECIES: readonly SpeciesInfo[] = [
  { id: 'hare', group: 'game', name: 'hares', use: 'small game, furs', maxDensity: 20, unit: 'animals', rangeKm: 1, growth: 0.9 },
  {
    id: 'deer', group: 'game', name: 'deer', use: 'game, hides, antler', maxDensity: 8, unit: 'animals', rangeKm: 4, growth: 0.35,
    migration: { kind: 'shift', distanceKm: 20, spring: [16, 22], autumn: [44, 50], note: 'graze high ground in summer; down to the valleys when the snow comes', absent: 'elsewhere this season' },
  },
  {
    id: 'moose', group: 'game', name: 'moose', use: 'big game, hides', maxDensity: 1.2, unit: 'animals', rangeKm: 10, growth: 0.25,
    migration: { kind: 'shift', distanceKm: 40, spring: [14, 20], autumn: [44, 50], note: 'winter in lower forest with less snow', absent: 'elsewhere this season' },
  },
  { id: 'boar', group: 'game', name: 'wild boar', use: 'game', maxDensity: 5, unit: 'animals', rangeKm: 5, growth: 0.8 },
  {
    id: 'reindeer', group: 'game', name: 'wild reindeer', use: 'big game, hides, antler', maxDensity: 3, unit: 'animals', rangeKm: 40, growth: 0.25,
    migration: { kind: 'shift', distanceKm: 150, spring: [15, 21], autumn: [40, 46], note: 'calve and summer in the mountains; winter in the lichen forests', absent: 'elsewhere this season' },
  },
  { id: 'beaver', group: 'fur', name: 'beavers', use: 'furs, castoreum', maxDensity: 0.8, unit: 'animals', rangeKm: 5, growth: 0.3 },
  { id: 'marten', group: 'fur', name: 'pine martens', use: 'the finest furs', maxDensity: 0.6, unit: 'animals', rangeKm: 4, growth: 0.4 },
  { id: 'fox', group: 'fur', name: 'foxes', use: 'furs', maxDensity: 1.5, unit: 'animals', rangeKm: 3, growth: 0.6 },
  { id: 'squirrel', group: 'fur', name: 'red squirrels', use: 'grey winter pelts, traded by the thousand', maxDensity: 60, unit: 'animals', rangeKm: 1, growth: 0.8 },
  { id: 'otter', group: 'fur', name: 'otters', use: 'furs', maxDensity: 0.4, unit: 'animals', rangeKm: 10, growth: 0.3 },
  { id: 'wolf', group: 'predator', name: 'wolves', use: 'furs; take livestock', maxDensity: 0.03, unit: 'animals', rangeKm: 30, growth: 0.3, dangerous: true },
  {
    id: 'bear', group: 'predator', name: 'brown bears', use: 'furs, meat; dangerous', maxDensity: 0.03, unit: 'animals', rangeKm: 25, growth: 0.1, dangerous: true,
    migration: { kind: 'away', spring: [14, 18], autumn: [44, 48], note: 'hibernate in dens from November to April', absent: 'hibernating' },
  },
  { id: 'grouse', group: 'bird', name: 'grouse', use: 'game birds (capercaillie, black grouse)', maxDensity: 8, unit: 'birds', rangeKm: 3, growth: 0.5 },
  { id: 'ptarmigan', group: 'bird', name: 'ptarmigan', use: 'game birds, winter food', maxDensity: 10, unit: 'birds', rangeKm: 2, growth: 0.7 },
  {
    id: 'duck', group: 'bird', name: 'ducks', use: 'game birds, eggs', maxDensity: 15, unit: 'birds', rangeKm: 5, growth: 0.6,
    migration: { kind: 'away', spring: [11, 16], autumn: [41, 47], note: 'most leave when the water freezes', absent: 'gone south' },
  },
  {
    id: 'goose', group: 'bird', name: 'geese', use: 'game birds, feathers', maxDensity: 4, unit: 'birds', rangeKm: 10, growth: 0.35,
    migration: { kind: 'away', spring: [13, 18], autumn: [37, 43], note: 'summer visitors; only mild coasts and meadows keep some in winter', absent: 'gone south' },
  },
  {
    id: 'eider', group: 'bird', name: 'eider ducks', use: 'down, eggs', maxDensity: 15, unit: 'birds', rangeKm: 10, growth: 0.25,
    migration: { kind: 'away', spring: [9, 13], autumn: [46, 51], note: 'leave coasts that freeze over', absent: 'gone to open water' },
  },
  {
    id: 'seabird', group: 'bird', name: 'seabirds', use: 'eggs, birds, feathers (guillemots, puffins)', maxDensity: 60, unit: 'birds', rangeKm: 20, growth: 0.1,
    migration: { kind: 'away', spring: [10, 15], autumn: [30, 35], note: 'at the bird cliffs from March to August; out at sea in winter', absent: 'out at sea' },
  },
  { id: 'lakeFish', group: 'water', name: 'lake fish', use: 'food', maxDensity: 8, unit: 't', rangeKm: 8, growth: 0.5 },
  {
    id: 'salmon', group: 'water', name: 'salmon', use: 'food, trade', maxDensity: 3, unit: 't', rangeKm: 20, growth: 0.4,
    migration: { kind: 'away', spring: [22, 30], autumn: [44, 50], note: 'run up the rivers from June; spawn and go in November', absent: 'at sea' },
  },
  { id: 'seaFish', group: 'water', name: 'cod and herring', use: 'food, trade', maxDensity: 15, unit: 't', rangeKm: 40, growth: 0.5 },
  { id: 'shellfish', group: 'water', name: 'mussels, oysters and lobster', use: 'food', maxDensity: 10, unit: 't', rangeKm: 2, growth: 0.3 },
  { id: 'seal', group: 'water', name: 'seals', use: 'blubber, hides', maxDensity: 2, unit: 'animals', rangeKm: 40, growth: 0.15 },
];

export const SPECIES_BY_ID = Object.fromEntries(SPECIES.map((s) => [s.id, s])) as Record<SpeciesId, SpeciesInfo>;

/** Abundance relative to the species' best habitat, in words. */
export function abundanceLabel(relative: number): string {
  if (relative >= 0.5) return 'plentiful';
  if (relative >= 0.2) return 'common';
  if (relative >= 0.05) return 'scarce';
  return 'absent';
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** How far a species is into its summer range or season in a week (0 = winter, 1 = summer). */
export function summerShare(id: SpeciesId, week: number): number {
  const m = SPECIES_BY_ID[id].migration;
  if (!m) return 1;
  const w = week + 0.5;
  return smoothstep(m.spring[0], m.spring[1], w) - smoothstep(m.autumn[0], m.autumn[1], w);
}

/** Prey weight (kg per animal) feeding wolves. */
const PREY_KG: Partial<Record<SpeciesId, number>> = { deer: 80, moose: 350, boar: 70, reindeer: 90 };
/** Wolves per kg of prey biomass (≈ one wolf per 60 t of ungulates). */
const WOLVES_PER_PREY_KG = 1 / 60000;
/** Share of the bears' capacity that depends on salmon in a river next to them. */
const BEAR_SALMON_SHARE = 0.3;
/** Share of the seals' capacity that depends on sea fish. */
const SEAL_FISH_SHARE = 0.5;
/** Share of the difference in fill that moves between neighbouring cells each year. */
const DISPERSAL = 0.2;
/** Years run at the start so populations settle across the grid. */
const SETTLE_YEARS = 8;

interface ClimateInput {
  tileSizeKm: number;
  riverMinFlow: number;
}

/** Tile centres (km) and their bounds. */
interface TilePositions {
  xs: Float32Array;
  ys: Float32Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Seasonal ranges of a species that moves between them. */
interface Ranges {
  summer: Float32Array;
  winter: Float32Array;
  layout: CellLayout;
}

export class Wildlife {
  /** Carrying capacity per tile (per km², in the species' unit) over the year, by species. */
  readonly habitat: Record<SpeciesId, Float32Array>;
  /** Density per tile (per km²) over the year, by species; see densityAt() for a given week. */
  readonly density: Record<SpeciesId, Float32Array>;
  private readonly pops: Record<SpeciesId, PopulationGrid>;
  private readonly map: HexMap;
  /** Species moving between summer and winter ranges. */
  private readonly ranges: Partial<Record<SpeciesId, Ranges>> = {};
  /** Species that leave or hibernate: the share that stays (active) in winter, per tile. */
  private readonly stay: Partial<Record<SpeciesId, Float32Array>> = {};
  private readonly summerDensity: Partial<Record<SpeciesId, Float32Array>> = {};
  private readonly winterDensity: Partial<Record<SpeciesId, Float32Array>> = {};
  private readonly weekly: Partial<Record<SpeciesId, { week: number; data: Float32Array }>> = {};
  /** Habitat of the predators before their food is counted. */
  private readonly bearBase: Float32Array;
  private readonly sealBase: Float32Array;
  /** A salmon river tile next to each tile (or the tile itself), or -1. */
  private readonly salmonNear: Int32Array;
  private readonly scratch: Float32Array;
  private readonly prey: Float32Array;

  constructor(map: HexMap, p: ClimateInput) {
    this.map = map;
    const n = map.count;
    const tileKm2 = HexMap.tileAreaM2(p.tileSizeKm) / 1e6;
    const pos = tilePositions(map, p.tileSizeKm);
    const h = habitats(map, p);
    this.habitat = h.habitat;
    this.salmonNear = h.salmonNear;
    this.bearBase = new Float32Array(h.habitat.bear);
    this.sealBase = new Float32Array(h.habitat.seal);
    this.scratch = new Float32Array(n);
    this.prey = new Float32Array(n);

    for (const s of SPECIES) {
      const m = s.migration;
      if (m?.kind === 'shift') {
        // The population lives on both ranges over the year.
        const summer = h.habitat[s.id];
        const winter = h.winter[s.id]!;
        const annual = new Float32Array(n);
        for (let i = 0; i < n; i++) annual[i] = 0.5 * (summer[i]! + winter[i]!);
        this.habitat[s.id] = annual;
        this.ranges[s.id] = { summer, winter, layout: new CellLayout(pos, Math.max(m.distanceKm! / 2, p.tileSizeKm)) };
      } else if (m?.kind === 'away') {
        this.stay[s.id] = h.stay[s.id] ?? new Float32Array(n);
      }
    }

    this.pops = {} as Record<SpeciesId, PopulationGrid>;
    this.density = {} as Record<SpeciesId, Float32Array>;
    for (const s of SPECIES) {
      const layout = new CellLayout(pos, Math.max(s.rangeKm, p.tileSizeKm));
      this.pops[s.id] = new PopulationGrid(layout, this.habitat[s.id], tileKm2);
      this.density[s.id] = new Float32Array(n);
      if (s.migration) {
        this.summerDensity[s.id] = new Float32Array(n);
        this.winterDensity[s.id] = new Float32Array(n);
      }
    }
    // Predators start at the capacity their food allows.
    this.updatePredators();
    for (const id of ['wolf', 'bear', 'seal'] as const) this.pops[id].fillToCapacity();
    for (let y = 0; y < SETTLE_YEARS; y++) this.year();
    for (const s of SPECIES) this.refresh(s.id);
  }

  /** One year: growth and dispersal, then the predators' capacity follows their food. */
  step(): void {
    this.year();
    for (const s of SPECIES) this.refresh(s.id);
  }

  private year(): void {
    for (const s of SPECIES) this.pops[s.id].step(s.growth);
    this.updatePredators();
  }

  /**
   * Hunt or fish `amount` (animals, or tonnes for fish) of a species in a tile.
   * Takes from the population around the tile; returns what was actually taken.
   * With a week, a migrant can only be taken as far as it is there that week.
   */
  harvest(id: SpeciesId, tile: number, amount: number, week = -1): number {
    let limit = 1;
    if (week >= 0 && SPECIES_BY_ID[id].migration) {
      const year = this.density[id][tile]!;
      limit = year > 0 ? Math.min(1, this.densityOf(id, tile, week) / year) : 0;
    }
    const taken = this.pops[id].take(tile, amount, limit);
    this.refresh(id);
    return taken;
  }

  /** Density per tile (per km²) in a week (0–51); the yearly density for week < 0. */
  densityAt(id: SpeciesId, week: number): Float32Array {
    if (week < 0 || !SPECIES_BY_ID[id].migration) return this.density[id];
    const cached = this.weekly[id];
    if (cached && cached.week === week) return cached.data;
    const data = cached?.data ?? new Float32Array(this.map.count);
    const m = summerShare(id, week);
    const s = this.summerDensity[id]!;
    const w = this.winterDensity[id]!;
    for (let i = 0; i < data.length; i++) data[i] = m * s[i]! + (1 - m) * w[i]!;
    this.weekly[id] = { week, data };
    return data;
  }

  /** Density in one tile in a week (yearly for week < 0). */
  densityOf(id: SpeciesId, tile: number, week = -1): number {
    if (week < 0 || !SPECIES_BY_ID[id].migration) return this.density[id][tile]!;
    const m = summerShare(id, week);
    return m * this.summerDensity[id]![tile]! + (1 - m) * this.winterDensity[id]![tile]!;
  }

  /** Density relative to the species' best habitat (0–1, more where migrants gather). */
  relative(id: SpeciesId, tile: number, week = -1): number {
    return this.densityOf(id, tile, week) / SPECIES_BY_ID[id].maxDensity;
  }

  /** Total population of a species on the map. */
  total(id: SpeciesId): number {
    return this.pops[id].total();
  }

  private refresh(id: SpeciesId): void {
    const year = this.density[id];
    this.pops[id].densities(year);
    const weekly = this.weekly[id];
    if (weekly) weekly.week = -1;
    const ranges = this.ranges[id];
    if (ranges) {
      // Spread the animals within the migration distance over each seasonal range.
      ranges.layout.spread(year, ranges.summer, this.summerDensity[id]!);
      ranges.layout.spread(year, ranges.winter, this.winterDensity[id]!);
      return;
    }
    const stay = this.stay[id];
    if (stay) {
      this.summerDensity[id]!.set(year);
      const winter = this.winterDensity[id]!;
      for (let i = 0; i < year.length; i++) winter[i] = year[i]! * stay[i]!;
    }
  }

  /**
   * Predators' capacity from their food this year: wolves from the prey biomass,
   * bears partly from salmon next to them, seals partly from sea fish. One way
   * only — the prey never feel the predators.
   */
  private updatePredators(): void {
    const map = this.map;
    const n = map.count;
    const tmp = this.scratch;
    const prey = this.prey;
    prey.fill(0);
    for (const [id, kg] of Object.entries(PREY_KG) as [SpeciesId, number][]) {
      this.pops[id].densities(tmp);
      for (let i = 0; i < n; i++) prey[i] = prey[i]! + tmp[i]! * kg;
    }
    const wolf = this.habitat.wolf;
    const maxWolf = SPECIES_BY_ID.wolf.maxDensity;
    for (let i = 0; i < n; i++) wolf[i] = map.waterBody[i] === DRY ? Math.min(maxWolf, prey[i]! * WOLVES_PER_PREY_KG) : 0;
    this.pops.wolf.setCapacity(wolf);

    const fill = (habitat: Float32Array, density: Float32Array, j: number) =>
      j >= 0 && habitat[j]! > 0 ? Math.min(1, density[j]! / habitat[j]!) : 0;

    this.pops.salmon.densities(tmp);
    const bear = this.habitat.bear;
    for (let i = 0; i < n; i++) {
      const salmon = fill(this.habitat.salmon, tmp, this.salmonNear[i]!);
      bear[i] = this.bearBase[i]! * (1 - BEAR_SALMON_SHARE + BEAR_SALMON_SHARE * salmon);
    }
    this.pops.bear.setCapacity(bear);

    this.pops.seaFish.densities(tmp);
    const seal = this.habitat.seal;
    for (let i = 0; i < n; i++) {
      seal[i] = this.sealBase[i]! * (1 - SEAL_FISH_SHARE + SEAL_FISH_SHARE * fill(this.habitat.seaFish, tmp, i));
    }
    this.pops.seal.setCapacity(seal);
  }
}

function tilePositions(map: HexMap, tileSizeKm: number): TilePositions {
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
  return { xs, ys, minX, minY, maxX, maxY };
}

/**
 * A square grid of cells laid over the tiles, with each tile's cell and its
 * bilinear weights between the four nearest cell centres.
 */
class CellLayout {
  readonly cols: number;
  readonly rows: number;
  readonly cellOf: Int32Array;
  /** Top-left of the four cells around each tile, and the weights towards the others. */
  private readonly corner: Int32Array;
  private readonly fx: Float32Array;
  private readonly fy: Float32Array;
  private readonly num: Float64Array;
  private readonly den: Float64Array;
  private readonly tmp: Float64Array;

  constructor(pos: TilePositions, cellKm: number) {
    const n = pos.xs.length;
    // One spare cell on every side so interpolation never leaves the grid.
    this.cols = Math.ceil((pos.maxX - pos.minX) / cellKm) + 3;
    this.rows = Math.ceil((pos.maxY - pos.minY) / cellKm) + 3;
    const x0 = pos.minX - cellKm;
    const y0 = pos.minY - cellKm;
    this.cellOf = new Int32Array(n);
    this.corner = new Int32Array(n);
    this.fx = new Float32Array(n);
    this.fy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const gx = (pos.xs[i]! - x0) / cellKm;
      const gy = (pos.ys[i]! - y0) / cellKm;
      this.cellOf[i] = Math.floor(gy) * this.cols + Math.floor(gx);
      // Cell centres are at integer + 0.5.
      const cx = Math.floor(gx - 0.5);
      const cy = Math.floor(gy - 0.5);
      this.corner[i] = cy * this.cols + cx;
      this.fx[i] = gx - 0.5 - cx;
      this.fy[i] = gy - 0.5 - cy;
    }
    this.num = new Float64Array(this.cells);
    this.den = new Float64Array(this.cells);
    this.tmp = new Float64Array(this.cells);
  }

  get cells(): number {
    return this.cols * this.rows;
  }

  /** The four cells around a tile with their weights. */
  corners(i: number): [number, number][] {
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

  /** Interpolated num/den at a tile, over the cells around it that have any den. */
  ratioAt(i: number, num: Float64Array, den: Float64Array): number {
    const k = this.corner[i]!;
    const fx = this.fx[i]!;
    const fy = this.fy[i]!;
    let sum = 0;
    let weight = 0;
    const add = (c: number, w: number) => {
      const d = den[c]!;
      if (d <= 1e-9 || w <= 0) return;
      sum += (w * num[c]!) / d;
      weight += w;
    };
    add(k, (1 - fx) * (1 - fy));
    add(k + 1, fx * (1 - fy));
    add(k + this.cols, (1 - fx) * fy);
    add(k + this.cols + 1, fx * fy);
    return weight > 0 ? sum / weight : 0;
  }

  /**
   * Move the animals of `density` onto the habitat `target` nearby: each cell's
   * animals go to the target capacity within reach (a smooth kernel over the
   * cells around), in proportion to it. Animals with no target within reach are
   * shared out over the rest, so the total stays the same.
   */
  spread(density: Float32Array, target: Float32Array, out: Float32Array): void {
    const { num, den, cellOf } = this;
    num.fill(0);
    den.fill(0);
    let before = 0;
    for (let i = 0; i < density.length; i++) {
      const c = cellOf[i]!;
      num[c] = num[c]! + density[i]!;
      den[c] = den[c]! + target[i]!;
      before += density[i]!;
    }
    // Target capacity within reach of each cell, then animals per unit of it…
    this.blur(den);
    for (let c = 0; c < num.length; c++) num[c] = den[c]! > 1e-12 ? num[c]! / den[c]! : 0;
    // …gathered back from every cell in reach (the kernel is symmetric, so this keeps the number).
    this.blur(num);
    let after = 0;
    for (let i = 0; i < out.length; i++) {
      out[i] = target[i]! > 0 ? target[i]! * this.interpolate(i, num) : 0;
      after += out[i]!;
    }
    if (after > 0) {
      const k = before / after;
      for (let i = 0; i < out.length; i++) out[i] = out[i]! * k;
    }
  }

  /** Cell values interpolated at a tile. */
  private interpolate(i: number, v: Float64Array): number {
    const k = this.corner[i]!;
    const fx = this.fx[i]!;
    const fy = this.fy[i]!;
    return (
      (1 - fy) * ((1 - fx) * v[k]! + fx * v[k + 1]!) + fy * ((1 - fx) * v[k + this.cols]! + fx * v[k + this.cols + 1]!)
    );
  }

  /** Smooth over two cells each way ([1 2 3 2 1] in x and in y), in place. */
  private blur(v: Float64Array): void {
    const { cols, rows, tmp } = this;
    const w = [1, 2, 3, 2, 1];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        for (let d = -2; d <= 2; d++) {
          const cc = c + d;
          if (cc >= 0 && cc < cols) sum += w[d + 2]! * v[r * cols + cc]!;
        }
        tmp[r * cols + c] = sum;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        for (let d = -2; d <= 2; d++) {
          const rr = r + d;
          if (rr >= 0 && rr < rows) sum += w[d + 2]! * tmp[rr * cols + c]!;
        }
        v[r * cols + c] = sum;
      }
    }
  }

}

/**
 * A population on a square grid of cells about one home range across. Cells
 * hold animals and capacity (sums over the tiles nearest them).
 */
class PopulationGrid {
  private readonly capacity: Float64Array;
  private readonly count: Float64Array;
  private readonly delta: Float64Array;
  private habitat: Float32Array;

  constructor(
    private readonly layout: CellLayout,
    habitat: Float32Array,
    private readonly tileKm2: number,
  ) {
    this.capacity = new Float64Array(layout.cells);
    this.count = new Float64Array(layout.cells);
    this.delta = new Float64Array(layout.cells);
    this.habitat = habitat;
    this.setCapacity(habitat);
    this.count.set(this.capacity);
  }

  setCapacity(habitat: Float32Array): void {
    this.habitat = habitat;
    this.capacity.fill(0);
    const cellOf = this.layout.cellOf;
    for (let i = 0; i < habitat.length; i++) {
      const c = cellOf[i]!;
      this.capacity[c] = this.capacity[c]! + habitat[i]! * this.tileKm2;
    }
  }

  fillToCapacity(): void {
    this.count.set(this.capacity);
  }

  step(growth: number): void {
    const { capacity, count, delta } = this;
    const { cols, rows } = this.layout;
    // Growth towards capacity; cells without habitat empty out.
    for (let c = 0; c < count.length; c++) {
      const k = capacity[c]!;
      const n = count[c]!;
      count[c] = k > 1e-9 ? n * Math.exp(growth * (1 - n / k)) : 0;
    }
    // Dispersal: animals move from fuller to emptier cells (by fill, so towards habitat).
    delta.fill(0);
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

  /**
   * Remove up to `amount` from the cells around a tile, and at most `limit` of
   * what they hold; returns what was taken.
   */
  take(tile: number, amount: number, limit = 1): number {
    const cells = this.layout.corners(tile);
    let available = 0;
    for (const [c, w] of cells) available += w * this.count[c]!;
    const share = available > 0 ? Math.min(limit, amount / available) : 0;
    let taken = 0;
    for (const [c, w] of cells) {
      const t = this.count[c]! * w * share;
      this.count[c] = this.count[c]! - t;
      taken += t;
    }
    return taken;
  }

  /** Density per tile (per km²) into `out`: habitat × interpolated fill of the cells around it. */
  densities(out: Float32Array): void {
    for (let i = 0; i < out.length; i++) {
      const h = this.habitat[i]!;
      out[i] = h > 0 ? h * this.layout.ratioAt(i, this.count, this.capacity) : 0;
    }
  }

  total(): number {
    let s = 0;
    for (let c = 0; c < this.count.length; c++) s += this.count[c]!;
    return s;
  }
}

// --- Habitat ---------------------------------------------------------------

type Suitability = Partial<Record<number, number>>;

/**
 * How well a species does on each kind of ground cover (0–1): open ground by
 * type, and the three tree groups. A tile's suitability is the mix of its open
 * ground and its trees by tree cover, plus `edge` × 4c(1 − c) for species that
 * like woods broken by clearings.
 */
interface Cover {
  open: Suitability;
  broadleaf?: number;
  conifer?: number;
  birch?: number;
  edge?: number;
}

/** Habitat by ground cover for the land species (the summer range for migrants). */
const COVER: Partial<Record<SpeciesId, Cover>> = {
  hare: {
    open: { [Biome.GRASSLAND]: 1, [Biome.HEATH]: 0.8, [Biome.STEPPE]: 0.7, [Biome.TUNDRA]: 0.35, [Biome.BOG]: 0.3, [Biome.BARREN]: 0.05 },
    broadleaf: 0.6, conifer: 0.4, birch: 0.6, edge: 0.3,
  },
  deer: {
    open: { [Biome.GRASSLAND]: 0.6, [Biome.HEATH]: 0.3, [Biome.STEPPE]: 0.2, [Biome.BOG]: 0.15, [Biome.TUNDRA]: 0.1 },
    broadleaf: 1, conifer: 0.4, birch: 0.45, edge: 0.3,
  },
  moose: {
    open: { [Biome.BOG]: 0.8, [Biome.TUNDRA]: 0.25, [Biome.HEATH]: 0.15, [Biome.GRASSLAND]: 0.1 },
    broadleaf: 0.4, conifer: 0.9, birch: 1, edge: 0.2,
  },
  boar: { open: { [Biome.GRASSLAND]: 0.3, [Biome.BOG]: 0.2 }, broadleaf: 1, conifer: 0.2, birch: 0.2, edge: 0.2 },
  reindeer: {
    open: { [Biome.TUNDRA]: 1, [Biome.HEATH]: 0.7, [Biome.BARREN]: 0.6, [Biome.BOG]: 0.3 },
    conifer: 0.1, birch: 0.4,
  },
  bear: {
    open: { [Biome.BOG]: 0.5, [Biome.TUNDRA]: 0.35, [Biome.HEATH]: 0.2, [Biome.GRASSLAND]: 0.2 },
    broadleaf: 0.7, conifer: 1, birch: 0.8,
  },
  grouse: { open: { [Biome.BOG]: 0.6, [Biome.HEATH]: 0.4, [Biome.TUNDRA]: 0.15 }, broadleaf: 0.3, conifer: 1, birch: 0.7 },
  ptarmigan: { open: { [Biome.TUNDRA]: 1, [Biome.HEATH]: 0.8, [Biome.BARREN]: 0.4, [Biome.BOG]: 0.4 }, conifer: 0.1, birch: 0.5 },
  goose: { open: { [Biome.BOG]: 1, [Biome.TUNDRA]: 0.7, [Biome.GRASSLAND]: 0.5, [Biome.HEATH]: 0.3, [Biome.STEPPE]: 0.2 } },
  // Martens: old conifer and mixed forest; squirrels: conifer seeds, some broadleaf nuts; foxes: anywhere, best at edges.
  marten: { open: {}, conifer: 1, birch: 0.5, broadleaf: 0.6 },
  squirrel: { open: {}, conifer: 1, broadleaf: 0.6, birch: 0.3 },
  fox: {
    open: { [Biome.GRASSLAND]: 0.7, [Biome.HEATH]: 0.6, [Biome.TUNDRA]: 0.5, [Biome.STEPPE]: 0.5, [Biome.BOG]: 0.4, [Biome.BARREN]: 0.1 },
    broadleaf: 0.6, conifer: 0.5, birch: 0.5, edge: 0.4,
  },
};

/** Open summer pasture deer climb to above the forest (where summers are cool). */
const DEER_SUMMER_PASTURE: Cover = { open: { [Biome.HEATH]: 0.9, [Biome.TUNDRA]: 0.8, [Biome.BOG]: 0.4 } };
/** Reindeer winter range: lichen in open pine and spruce forest and on heath. */
const REINDEER_WINTER: Cover = {
  open: { [Biome.HEATH]: 0.6, [Biome.TUNDRA]: 0.5, [Biome.BOG]: 0.4 },
  conifer: 1, birch: 0.5, broadleaf: 0.1,
};
/** Geese winter on open grass. */
const GRAZING: Cover = { open: { [Biome.GRASSLAND]: 1, [Biome.STEPPE]: 0.6 } };

/**
 * The open ground of a tile as a blend of open types, so habitat changes
 * smoothly with the climate: bare rock to tundra with summer warmth, tundra to
 * grass below the tree line, steppe to grass with moisture. Bogs, heath and
 * permanent snow are what they are.
 */
interface OpenGround {
  /** Fixed open type, or -1 for the climate blend. */
  fixed: number;
  /** Weights of barren, tundra, steppe and grassland. */
  barren: number;
  tundra: number;
  steppe: number;
  grass: number;
}

function openGround(map: HexMap, i: number, out: OpenGround): OpenGround {
  const b = map.biome[i]!;
  if (b === Biome.ICE || b === Biome.BOG || b === Biome.HEATH) {
    out.fixed = b;
    return out;
  }
  out.fixed = -1;
  const t = map.temperature[i]!;
  const summer = t + map.seasonality[i]! + SUN_WARMING_C * (map.insolation[i]! - 1);
  const moisture = map.precipitation[i]! / potentialEvaporation(t);
  const alive = smoothstep(3, 5, summer);
  const lowland = smoothstep(9.5, 12.5, summer);
  const wet = smoothstep(0.4, 0.6, moisture);
  out.barren = 1 - alive;
  out.tundra = alive * (1 - lowland);
  out.steppe = alive * lowland * (1 - wet);
  out.grass = alive * lowland * wet;
  return out;
}

const scratchOpen: OpenGround = { fixed: -1, barren: 0, tundra: 0, steppe: 0, grass: 0 };

/** Suitability (0–1) of a land tile's cover for a species, from its open ground and its trees. */
function coverSuit(map: HexMap, i: number, c: Cover | undefined, ground: OpenGround): number {
  if (!c) return 0;
  const o = c.open;
  const open =
    ground.fixed >= 0
      ? (o[ground.fixed] ?? 0)
      : ground.barren * (o[Biome.BARREN] ?? 0) +
        ground.tundra * (o[Biome.TUNDRA] ?? 0) +
        ground.steppe * (o[Biome.STEPPE] ?? 0) +
        ground.grass * (o[Biome.GRASSLAND] ?? 0);
  const cover = map.treeCover[i]!;
  const trees = map.broadleaf[i]! * (c.broadleaf ?? 0) + map.conifer[i]! * (c.conifer ?? 0) + map.birch[i]! * (c.birch ?? 0);
  return Math.min(1, (1 - cover) * open + cover * trees + (c.edge ?? 0) * 4 * cover * (1 - cover));
}

/** Rivers steeper than this (m/m) are cascades salmon cannot climb. */
const SALMON_MAX_GRADIENT = 0.03;
/** Smallest stream salmon spawn in (m³/s). */
const SALMON_MIN_FLOW = 2;
/** Beavers dam streams and small rivers in this flow range (m³/s). */
const BEAVER_FLOW: [number, number] = [0.1, 40];
/** Coasts this high next to the sea (m) have bird cliffs. */
const BIRD_CLIFF_M = 80;

interface HabitatResult {
  /** Habitat per km² (the summer range for migrants that shift). */
  habitat: Record<SpeciesId, Float32Array>;
  /** Winter range of the species that shift. */
  winter: Partial<Record<SpeciesId, Float32Array>>;
  /** Share staying active in winter, for species that leave or hibernate (none if missing). */
  stay: Partial<Record<SpeciesId, Float32Array>>;
  salmonNear: Int32Array;
}

function habitats(map: HexMap, p: ClimateInput): HabitatResult {
  const n = map.count;
  const out = {} as Record<SpeciesId, Float32Array>;
  for (const s of SPECIES) out[s.id] = new Float32Array(n);
  const winterRange: Partial<Record<SpeciesId, Float32Array>> = {
    deer: new Float32Array(n),
    moose: new Float32Array(n),
    reindeer: new Float32Array(n),
  };
  const deerW = winterRange.deer!;
  const mooseW = winterRange.moose!;
  const reindeerW = winterRange.reindeer!;
  const stayDuck = new Float32Array(n);
  const stayGoose = new Float32Array(n);
  const stayEider = new Float32Array(n);
  const salmonRiver = salmonReach(map, p.tileSizeKm);
  const salmonNear = new Int32Array(n).fill(-1);
  const isRiver = (j: number) => map.waterBody[j] === DRY && map.flow[j]! >= p.riverMinFlow;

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

    if (salmonRiver[i]) salmonNear[i] = i;
    else {
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j >= 0 && salmonRiver[j]) salmonNear[i] = j;
      }
    }

    if (wb === DRY) {
      const biome = map.biome[i]!;
      const ground = openGround(map, i, scratchOpen);
      const suit = (id: SpeciesId) => coverSuit(map, i, COVER[id], ground);
      const trees = map.treeCover[i]!;
      const nearLake = hasNeighbour(map, i, (j) => map.waterBody[j]! > OCEAN);
      const nearSea = hasNeighbour(map, i, (j) => map.waterBody[j] === OCEAN);

      out.hare[i] = suit('hare') * (0.4 + 0.6 * productivity);
      // Deer: forest all year, open high pasture in summer; deep snow drives them down.
      out.deer[i] = Math.max(
        suit('deer') * productivity,
        coverSuit(map, i, DEER_SUMMER_PASTURE, ground) * smoothstep(4, 7, summer) * (1 - smoothstep(10, 13, summer)),
      );
      deerW[i] = suit('deer') * productivity * (1 - 0.9 * snow) * smoothstep(-14, -4, winter);
      // Moose like it cool: heat-stressed above ~17 °C summers; they wade deep snow, but not the deepest.
      const mooseClimate = smoothstep(5, 10, summer) * (1 - smoothstep(16, 20, summer));
      out.moose[i] = suit('moose') * mooseClimate;
      mooseW[i] = suit('moose') * mooseClimate * (1 - 0.7 * snow);
      // Boar root for food: shut out by frozen ground and deep snow.
      out.boar[i] = suit('boar') * productivity * (1 - snow) * smoothstep(-10, -3, winter);
      // Reindeer: cool mountain summers away from heat and insects, lichen forests in winter.
      out.reindeer[i] = suit('reindeer') * (1 - smoothstep(12, 16, summer)) * smoothstep(1, 4, summer);
      reindeerW[i] = coverSuit(map, i, REINDEER_WINTER, ground) * (1 - 0.5 * snow) * (1 - smoothstep(15, 19, summer));
      // Bears: the salmon share is added each year from the salmon there are.
      out.bear[i] = suit('bear');

      // Beavers: streams and lake shores with trees to fell, birch and broadleaf best.
      const f = map.flow[i]!;
      const stream = f >= BEAVER_FLOW[0] && f <= BEAVER_FLOW[1];
      const wood = smoothstep(0.05, 0.4, trees) * (0.6 + 0.4 * (map.birch[i]! + map.broadleaf[i]!));
      out.beaver[i] = stream || nearLake ? (stream ? 1 : 0.6) * wood * smoothstep(8, 12, summer) : 0;

      // Fur animals. Martens and squirrels need real forest; otters fish rivers, lakes and sheltered coasts.
      out.marten[i] = suit('marten') * smoothstep(0.3, 0.7, trees) * smoothstep(8, 12, summer);
      out.squirrel[i] = suit('squirrel') * smoothstep(0.3, 0.7, trees) * smoothstep(9, 12, summer);
      out.fox[i] = suit('fox') * (0.5 + 0.5 * productivity);
      out.otter[i] = (isRiver(i) ? 1 : nearLake ? 0.7 : nearSea ? 0.5 : stream ? 0.3 : 0) * smoothstep(4, 9, summer);

      // Birds: grouse in old forest, ptarmigan above it, geese and ducks by water.
      out.grouse[i] = suit('grouse') * smoothstep(7, 12, summer);
      out.ptarmigan[i] = suit('ptarmigan') * (1 - smoothstep(13, 17, summer));
      out.goose[i] = suit('goose') * (nearLake || nearSea || isRiver(i) ? 1 : 0.3) * smoothstep(3, 8, summer);
      stayGoose[i] = smoothstep(-2, 4, winter) * (nearSea ? 1 : 0.3 + 0.7 * coverSuit(map, i, GRAZING, ground));
      out.duck[i] = (biome === Biome.BOG ? 0.5 : nearLake || isRiver(i) ? 0.3 : 0) * smoothstep(5, 10, summer);
      // Ducks stay where lakes and rivers keep open water.
      stayDuck[i] = smoothstep(-6, 1, winter);
    }

    if (wb > OCEAN) {
      // Lakes: warm and shallow are productive, deep cold ones poor.
      const depth = map.depth(i);
      const rich = 0.25 + 0.75 * smoothstep(8, 18, summer);
      out.lakeFish[i] = rich * (1 - 0.6 * smoothstep(10, 60, depth));
      out.duck[i] = rich * (1 - 0.7 * smoothstep(5, 30, depth));
      stayDuck[i] = smoothstep(-6, 1, winter);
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
      const shallow = 1 - smoothstep(10, 40, depth);
      out.shellfish[i] = coast ? 1 - smoothstep(20, 60, depth) : 0;
      // Seals haul out on coasts and ice; most where the water is cold. The fish share is added each year.
      out.seal[i] = (coast ? 1 : 0.3 * shelf) * (0.4 + 0.6 * (1 - smoothstep(4, 12, summer)));
      // Sea birds: eiders on shallow coasts, auks at bird cliffs fishing over the shelf.
      const coldSea = 0.5 + 0.5 * (1 - smoothstep(8, 15, summer));
      out.eider[i] = (coast ? 1 : 0.2) * shallow * coldSea;
      stayEider[i] = smoothstep(-14, -6, winter);
      const cliff = hasNeighbour(map, i, (j) => map.waterBody[j] === DRY && map.ground[j]! >= BIRD_CLIFF_M);
      out.seabird[i] = shelf * coldSea * (cliff ? 1 : coast ? 0.3 : 0.1);
      out.duck[i] = coast ? 0.2 * shallow : 0;
      stayDuck[i] = smoothstep(-10, -2, winter);
    }
  }

  for (const s of SPECIES) {
    for (const h of [out[s.id], winterRange[s.id]]) {
      if (h) for (let i = 0; i < n; i++) h[i] = h[i]! * s.maxDensity;
    }
  }
  return { habitat: out, winter: winterRange, stay: { duck: stayDuck, goose: stayGoose, eider: stayEider }, salmonNear };
}

function hasNeighbour(map: HexMap, i: number, test: (j: number) => boolean): boolean {
  for (let d = 0; d < 6; d++) {
    const j = map.neighbors[i * 6 + d]!;
    if (j >= 0 && test(j)) return true;
  }
  return false;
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
