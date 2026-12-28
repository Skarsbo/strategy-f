import { beyondShore, shoreEdges } from '../coastGeometry';
import { FineKind } from '../gen/fineTerrain';
import { buildFineMap } from '../gen/fineWater';
import { hexToPixel, pixelToHex, sizeForWidth, SQRT3 } from '../hex';
import { DRY, type HexMap } from '../map';
import { clamp } from '../math';
import { makeFbm } from '../noise';
import { createRng } from '../rng';
import { fordHours, LAND_H, LAUNCH_H, ROW_KMH, type Travel } from './travel';

/**
 * The ground people walk on, in small squares (50 m), for the trails they
 * wear (Trails): how high it lies, how good it is to walk on and what it takes to
 * cross the streams. It is the fine heightmap with its streams and bogs, only
 * finer, and it never changes.
 *
 * Only land has squares, and a fringe of water two squares wide around it that
 * nobody can walk on (going 0): so every square one can step to from land has a number,
 * and those side by side in a row follow each other. Over the sea and the lakes people row from tile to
 * tile; where a square borders on water one can get into a boat. Squares and
 * water tiles are the nodes of one network: squares first, then water.
 */

/** Width of the squares (km). */
export const SQUARE_KM = 0.05;

/** Where the squares lie: square (x, y) has its centre at x0 + x·cellKm, y0 + y·cellKm (km), and number y·width + x. */
export interface GroundGrid {
  cellKm: number;
  width: number;
  height: number;
  x0: number;
  y0: number;
}

export interface GroundParams {
  seed: string;
  tileSizeKm: number;
  riverMinFlow: number;
}

/** Off the trail people go this much slower than the ground alone tells: with loads, children or cattle, looking for the way. */
const UNTRODDEN = 0.7;
/** Bogs too small for the tiles to know of: speed as a share of that on a path. */
const BOG_GOING = 0.4;
/** How much the ground differs over some 100–500 m (thickets, stones, wet spots): by a factor of e to about half this, either way. */
const PATCHES = 1.1;
const PATCH_KM = 0.5;
/** The edges between forest and open ground wander by about this much (km) from those of the tiles. */
const EDGE_KM = 0.35;
/** Rowing right along the shore takes this much longer, for shallows, skerries and every bay: boats rather keep a little way out. */
const INSHORE = 0.2;
/** Squares this near the edge of the grid are left out, so that nobody walks off it. */
const MARGIN = 3;

export class Ground {
  readonly grid: GroundGrid;
  /** Number of squares, fringe included, and of nodes in all. */
  readonly squares: number;
  readonly nodes: number;
  /** The number of the square at each place on the grid, or -1; and the other way round. */
  private readonly squareAt: Int32Array;
  readonly gridAt: Int32Array;
  /** For land square i, 4 entries: the squares two rows up, one up, one down and two down. */
  readonly rows: Int32Array;
  /** By square: height (m), speed as a share of that on a good road (0: water), hours to cross the stream in it. */
  readonly ground: Float32Array;
  readonly going: Float32Array;
  readonly ford: Float32Array;
  /** The water node one can row out on from a square (-1: none), and the hours to get there. */
  readonly dock: Int32Array;
  readonly dockHours: Float32Array;
  /** For water node w (counted from 0): the squares by its shore, from shoreStart[w] on. */
  readonly shoreStart: Int32Array;
  readonly shore: Int32Array;
  /** For water node w, 6 entries: the next water node (-1: none) and the hours. */
  readonly rowTo: Int32Array;
  readonly rowHours: Float32Array;
  /** The tile of each water node, and the node of each water tile (-1: none). */
  readonly waterTile: Int32Array;
  readonly waterNode: Int32Array;
  private readonly size: number;

  constructor(
    private readonly map: HexMap,
    p: GroundParams,
    travel: Travel,
    cellKm = SQUARE_KM,
  ) {
    const { fine: f } = buildFineMap(map, p, cellKm, Infinity);
    const { width: W, height: H } = f;
    this.size = sizeForWidth(p.tileSizeKm);
    this.grid = { cellKm: f.cellKm, width: W, height: H, x0: f.x0, y0: f.y0 };
    const summer = travel.untouched();

    // Land by the fine map, by the tiles and by the shore as it is drawn, so that trails and farms lie on dry ground on any of them.
    const LAND = 1;
    const FRINGE = 2;
    const BEYOND = 4;
    const what = new Uint8Array(W * H);
    beyondShore(shoreEdges(map, this.size, p.tileSizeKm), f.x0, f.y0, f.cellKm, (x, y) => {
      if (x >= 0 && x < W && y >= 0 && y < H) what[y * W + x] = BEYOND;
    });
    for (let y = MARGIN; y < H - MARGIN; y++) {
      for (let x = MARGIN; x < W - MARGIN; x++) {
        const c = y * W + x;
        const t = f.tile[c]!;
        if (what[c]! & BEYOND || t < 0 || map.waterBody[t] !== DRY || (f.kind[c] !== FineKind.LAND && f.kind[c] !== FineKind.BOG)) continue;
        if (map.waterBody[this.tileOf(c)] !== DRY) continue;
        what[c] = LAND;
        for (let k = -2; k <= 2; k++) for (let o = c + k * W - 2; o <= c + k * W + 2; o++) if (!(what[o]! & LAND)) what[o] = what[o]! | FRINGE;
      }
    }
    this.squareAt = new Int32Array(W * H).fill(-1);
    let n = 0;
    for (let c = 0; c < W * H; c++) if (what[c]! & (LAND | FRINGE)) this.squareAt[c] = n++;
    this.squares = n;
    this.gridAt = new Int32Array(n);
    this.rows = new Int32Array(4 * n);
    this.ground = new Float32Array(n);
    this.going = new Float32Array(n);
    this.ford = new Float32Array(n);
    const rng = createRng(p.seed).fork('ground');
    const patches = makeFbm(rng.fork('patches'), { octaves: 3 });
    const east = makeFbm(rng.fork('east'), { octaves: 2 });
    const south = makeFbm(rng.fork('south'), { octaves: 2 });
    for (let c = 0; c < W * H; c++) {
      const i = this.squareAt[c]!;
      if (i < 0) continue;
      this.gridAt[i] = c;
      if (what[c] !== LAND) continue;
      [-2, -1, 1, 2].forEach((k, e) => (this.rows[4 * i + e] = this.squareAt[c + k * W]!));
      this.ground[i] = f.ground[c]!;
      const x = f.x0 + (c % W) * f.cellKm;
      const y = f.y0 + Math.floor(c / W) * f.cellKm;
      const u = x / PATCH_KM;
      const v = y / PATCH_KM;
      const near = pixelToHex(x + EDGE_KM * east(u / 2, v / 2), y + EDGE_KM * south(u / 2, v / 2), this.size);
      let t = map.indexOf(near.q, near.r);
      if (t < 0 || map.waterBody[t] !== DRY) t = f.tile[c]!;
      let going = summer.going(t);
      if (f.kind[c] === FineKind.BOG) going = Math.min(going, BOG_GOING);
      this.going[i] = clamp(going * UNTRODDEN * Math.exp(PATCHES * patches(u, v)), 0.05, 0.95);
      const hours = fordHours(Math.max(f.flow[c]!, f.channelFlow[c]!));
      if (hours <= 0) continue;
      this.ford[i] = Math.max(this.ford[i]!, hours);
      // Streams run slantwise too: close the gap at the corner, or people would slip through dry-shod.
      const r = f.receiver[c]!;
      if (r < 0) continue;
      const dx = (r % W) - (c % W);
      const dy = Math.floor(r / W) - Math.floor(c / W);
      if (dx === 0 || dy === 0) continue;
      const [a, b] = [this.landAt(c + dx), this.landAt(c + dy * W)];
      const lower = a < 0 ? b : b < 0 ? a : f.ground[c + dx]! < f.ground[c + dy * W]! ? a : b;
      if (lower >= 0) this.ford[lower] = Math.max(this.ford[lower]!, hours);
    }

    // Water: tile by tile.
    this.waterNode = new Int32Array(map.count).fill(-1);
    const tiles: number[] = [];
    for (let t = 0; t < map.count; t++) {
      if (!map.isWater(t)) continue;
      let rows = map.hasNeighbour(t, (j) => map.waterBody[j] === DRY);
      for (let d = 0; d < 6 && !rows; d++) rows = summer.hours('boat', t, d) < Infinity;
      if (!rows) continue;
      this.waterNode[t] = tiles.length;
      tiles.push(t);
    }
    this.waterTile = Int32Array.from(tiles);
    this.nodes = n + tiles.length;
    this.rowTo = new Int32Array(6 * tiles.length).fill(-1);
    this.rowHours = new Float32Array(6 * tiles.length).fill(Infinity);
    const slow = tiles.map((t) => 1 + INSHORE * (map.hasNeighbour(t, (j) => map.waterBody[j] === DRY) ? 1 : 0));
    tiles.forEach((t, w) => {
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[t * 6 + d]!;
        if (j < 0 || this.waterNode[j]! < 0) continue;
        const h = summer.hours('boat', t, d);
        if (h === Infinity) continue;
        this.rowTo[6 * w + d] = this.waterNode[j]!;
        this.rowHours[6 * w + d] = (h * (slow[w]! + slow[this.waterNode[j]!]!)) / 2;
      }
    });

    // The shore: squares with water beside them.
    this.dock = new Int32Array(n).fill(-1);
    this.dockHours = new Float32Array(n);
    const count = new Int32Array(tiles.length + 1);
    for (let i = 0; i < n; i++) {
      if (this.going[i] === 0) continue;
      const c = this.gridAt[i]!;
      let w = -1;
      for (const o of [1, -1, W, -W]) {
        if (this.landAt(c + o) >= 0) continue;
        const t = f.tile[c + o]!;
        if (t < 0) continue;
        if (map.isWater(t)) w = this.waterNode[t]!;
        else if (what[c + o]! & BEYOND || f.kind[c + o] === FineKind.SEA || f.kind[c + o] === FineKind.LAKE) w = this.waterBeside(f.tile[c]!, c);
        if (w >= 0) break;
      }
      if (w < 0) continue;
      this.dock[i] = w;
      this.dockHours[i] = (LAUNCH_H + LAND_H) / 2 + this.kmTo(c, this.waterTile[w]!) / ROW_KMH;
      count[w + 1]!++;
    }
    for (let w = 0; w < tiles.length; w++) count[w + 1]! += count[w]!;
    this.shoreStart = count.slice();
    this.shore = new Int32Array(count[tiles.length]!);
    for (let i = 0; i < n; i++) if (this.dock[i]! >= 0) this.shore[count[this.dock[i]!]!++] = i;
  }

  /** The land square at a place on the grid; -1 for water. */
  landAt(c: number): number {
    const i = this.squareAt[c] ?? -1;
    return i >= 0 && this.going[i]! > 0 ? i : -1;
  }

  /** The nearest water tile beside a tile, as a node (-1: none), from a square of the grid. */
  private waterBeside(t: number, c: number): number {
    let best = -1;
    let near = Infinity;
    for (let d = 0; d < 6; d++) {
      const j = this.map.neighbors[t * 6 + d]!;
      if (j < 0 || this.waterNode[j]! < 0) continue;
      const km = this.kmTo(c, j);
      if (km < near) [best, near] = [this.waterNode[j]!, km];
    }
    return best;
  }

  private kmTo(c: number, tile: number): number {
    const p = hexToPixel(this.map.q[tile]!, this.map.r[tile]!, this.size);
    const { width, cellKm, x0, y0 } = this.grid;
    return Math.hypot(x0 + (c % width) * cellKm - p.x, y0 + Math.floor(c / width) * cellKm - p.y);
  }

  /** The tile a place on the grid lies in. */
  tileOf(c: number): number {
    const { width, cellKm, x0, y0 } = this.grid;
    const h = pixelToHex(x0 + (c % width) * cellKm, y0 + Math.floor(c / width) * cellKm, this.size);
    return this.map.indexOf(h.q, h.r);
  }

  /** How far a place on the grid lies from the nearest edge of its tile (km). */
  insideTile(c: number): number {
    const { width, cellKm, x0, y0 } = this.grid;
    const [x, y] = [x0 + (c % width) * cellKm, y0 + Math.floor(c / width) * cellKm];
    const h = pixelToHex(x, y, this.size);
    const p = hexToPixel(h.q, h.r, this.size);
    const [dx, dy] = [Math.abs(x - p.x), Math.abs(y - p.y)];
    return (SQRT3 / 2) * this.size - Math.max(dx, dx / 2 + (SQRT3 / 2) * dy);
  }

  /** Every land square in a tile. */
  squaresIn(tile: number): number[] {
    const { width, height, cellKm, x0, y0 } = this.grid;
    const p = hexToPixel(this.map.q[tile]!, this.map.r[tile]!, this.size);
    const reach = Math.ceil(this.size / cellKm);
    const cx = Math.round((p.x - x0) / cellKm);
    const cy = Math.round((p.y - y0) / cellKm);
    const found: number[] = [];
    for (let y = Math.max(0, cy - reach); y <= Math.min(height - 1, cy + reach); y++) {
      for (let x = Math.max(0, cx - reach); x <= Math.min(width - 1, cx + reach); x++) {
        const i = this.landAt(y * width + x);
        if (i >= 0 && this.tileOf(y * width + x) === tile) found.push(i);
      }
    }
    return found;
  }

  /** The node in the middle of each tile: the land square nearest its centre, or its water; -1 if it has none. */
  middles(): Int32Array {
    const { map } = this;
    const { width, height, cellKm, x0, y0 } = this.grid;
    const out = new Int32Array(map.count).fill(-1);
    const reach = Math.ceil(this.size / cellKm);
    for (let t = 0; t < map.count; t++) {
      if (map.isWater(t)) {
        if (this.waterNode[t]! >= 0) out[t] = this.squares + this.waterNode[t]!;
        continue;
      }
      const p = hexToPixel(map.q[t]!, map.r[t]!, this.size);
      const cx = Math.round((p.x - x0) / cellKm);
      const cy = Math.round((p.y - y0) / cellKm);
      for (let ring = 0; ring <= reach && out[t]! < 0; ring++) {
        for (let y = Math.max(0, cy - ring); y <= Math.min(height - 1, cy + ring) && out[t]! < 0; y++) {
          const edge = Math.abs(y - cy) === ring;
          for (let x = cx - ring; x <= cx + ring; x += edge || ring === 0 ? 1 : 2 * ring) {
            if (x < 0 || x >= width) continue;
            const c = y * width + x;
            if (this.landAt(c) < 0 || this.tileOf(c) !== t) continue;
            out[t] = this.landAt(c);
            break;
          }
        }
      }
    }
    return out;
  }
}
