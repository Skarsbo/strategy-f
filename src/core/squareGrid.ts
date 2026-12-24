import { hexToPixel, sizeForWidth } from './hex';
import type { HexMap } from './map';

/** Tile centres (km) and their bounds. */
export interface TileCentres {
  xs: Float32Array;
  ys: Float32Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function tileCentres(map: HexMap, tileSizeKm: number): TileCentres {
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
    // From the rounded values, so that no tile lies outside its own bounds.
    minX = Math.min(minX, xs[i]!);
    minY = Math.min(minY, ys[i]!);
    maxX = Math.max(maxX, xs[i]!);
    maxY = Math.max(maxY, ys[i]!);
  }
  return { xs, ys, minX, minY, maxX, maxY };
}

/**
 * A square grid of nodes `cellKm` apart laid over the tiles, for work that is
 * smooth over many tiles (weather, wide blurs, animal ranges): values live on
 * the nodes and each tile reads them by bilinear interpolation between the four
 * nodes around it. The first node sits `before` cells up and left of the
 * top-left tile centre; `extra` nodes beyond the tiles' span are added on each
 * axis, so interpolation never leaves the grid.
 */
export class SquareGrid {
  readonly cols: number;
  readonly rows: number;
  /** World position (km) of node (0, 0). */
  readonly x0: number;
  readonly y0: number;
  readonly cellKm: number;
  /** The node nearest each tile. */
  readonly nearest: Int32Array;
  /** The top-left of the four nodes around each tile, and its offset from it (0–1) in x and y. */
  private readonly corner: Int32Array;
  private readonly fx: Float32Array;
  private readonly fy: Float32Array;
  private tmp: Float64Array | null = null;

  constructor(pos: TileCentres, cellKm: number, before: number, extra: number) {
    const n = pos.xs.length;
    this.cellKm = cellKm;
    this.x0 = pos.minX - before * cellKm;
    this.y0 = pos.minY - before * cellKm;
    this.cols = Math.ceil((pos.maxX - pos.minX) / cellKm) + extra;
    this.rows = Math.ceil((pos.maxY - pos.minY) / cellKm) + extra;
    this.nearest = new Int32Array(n);
    this.corner = new Int32Array(n);
    this.fx = new Float32Array(n);
    this.fy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const gx = (pos.xs[i]! - this.x0) / cellKm;
      const gy = (pos.ys[i]! - this.y0) / cellKm;
      this.nearest[i] = Math.floor(gy + 0.5) * this.cols + Math.floor(gx + 0.5);
      const cx = Math.floor(gx);
      const cy = Math.floor(gy);
      this.corner[i] = cy * this.cols + cx;
      this.fx[i] = gx - cx;
      this.fy[i] = gy - cy;
    }
  }

  get nodes(): number {
    return this.cols * this.rows;
  }

  /** Node values interpolated at a tile. */
  at(v: ArrayLike<number>, i: number): number {
    const k = this.corner[i]!;
    const fx = this.fx[i]!;
    const fy = this.fy[i]!;
    const c = this.cols;
    return (1 - fy) * ((1 - fx) * v[k]! + fx * v[k + 1]!) + fy * ((1 - fx) * v[k + c]! + fx * v[k + c + 1]!);
  }

  /** Calls fn with each of the four nodes around a tile and its interpolation weight. */
  around(i: number, fn: (node: number, weight: number) => void): void {
    const k = this.corner[i]!;
    const fx = this.fx[i]!;
    const fy = this.fy[i]!;
    fn(k, (1 - fx) * (1 - fy));
    fn(k + 1, fx * (1 - fy));
    fn(k + this.cols, (1 - fx) * fy);
    fn(k + this.cols + 1, fx * fy);
  }

  /** Convolve node values with `kernel` (odd length, centred) along x and then y, in place; zero beyond the grid. */
  blur(v: Float64Array, kernel: readonly number[]): void {
    const { cols, rows } = this;
    const reach = (kernel.length - 1) / 2;
    const tmp = (this.tmp ??= new Float64Array(this.nodes));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        for (let d = -reach; d <= reach; d++) {
          const cc = c + d;
          if (cc >= 0 && cc < cols) sum += kernel[d + reach]! * v[r * cols + cc]!;
        }
        tmp[r * cols + c] = sum;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        for (let d = -reach; d <= reach; d++) {
          const rr = r + d;
          if (rr >= 0 && rr < rows) sum += kernel[d + reach]! * tmp[rr * cols + c]!;
        }
        v[r * cols + c] = sum;
      }
    }
  }
}
