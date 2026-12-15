import { DIRECTIONS, hexToPixel } from './hex';
import type { HexMap } from './map';

/** Calls fn for every tile within `rings` steps of `centre` (including it), with its distance in tiles. */
export function forEachWithin(
  map: HexMap,
  centre: number,
  rings: number,
  fn: (i: number, dist: number) => void,
): void {
  fn(centre, 0);
  if (rings <= 0) return;
  const cq = map.q[centre]!;
  const cr = map.r[centre]!;
  for (let dq = -rings; dq <= rings; dq++) {
    for (let dr = Math.max(-rings, -dq - rings); dr <= Math.min(rings, -dq + rings); dr++) {
      if (dq === 0 && dr === 0) continue;
      const j = map.indexOf(cq + dq, cr + dr);
      if (j < 0) continue;
      // Euclidean distance between hex centres, in tile widths.
      const dist = Math.sqrt(dq * dq + dr * dr + dq * dr);
      fn(j, dist);
    }
  }
}

/**
 * Gaussian blur of a per-tile field over `sigmaKm`. Tiles for which `include`
 * is false neither contribute nor receive (they keep 0). Below half a tile the
 * field is returned unblurred.
 */
export function blurField(
  map: HexMap,
  values: ArrayLike<number>,
  sigmaKm: number,
  tileSizeKm: number,
  include: (i: number) => boolean = () => true,
): Float32Array {
  const out = new Float32Array(map.count);
  const sigma = sigmaKm / tileSizeKm; // in tile widths
  if (sigma < 0.5) {
    for (let i = 0; i < map.count; i++) if (include(i)) out[i] = values[i]!;
    return out;
  }
  // Kernel: axial offsets and weights, computed once.
  const rings = Math.ceil((2 * sigma) / (Math.sqrt(3) / 2));
  const kq: number[] = [];
  const kr: number[] = [];
  const kw: number[] = [];
  for (let dq = -rings; dq <= rings; dq++) {
    for (let dr = Math.max(-rings, -dq - rings); dr <= Math.min(rings, -dq + rings); dr++) {
      const d2 = dq * dq + dr * dr + dq * dr;
      kq.push(dq);
      kr.push(dr);
      kw.push(Math.exp(-d2 / (sigma * sigma)));
    }
  }
  const ok = new Uint8Array(map.count);
  for (let i = 0; i < map.count; i++) ok[i] = include(i) ? 1 : 0;
  for (let i = 0; i < map.count; i++) {
    if (!ok[i]) continue;
    const cq = map.q[i]!;
    const cr = map.r[i]!;
    let sum = 0;
    let wsum = 0;
    for (let k = 0; k < kw.length; k++) {
      const j = map.indexOf(cq + kq[k]!, cr + kr[k]!);
      if (j < 0 || !ok[j]) continue;
      sum += kw[k]! * values[j]!;
      wsum += kw[k]!;
    }
    out[i] = sum / wsum;
  }
  return out;
}

/** Neighbour offsets (km per km of tile width), in DIRECTIONS order; |offset| = 1. */
export const NEIGHBOUR_OFFSETS = DIRECTIONS.map((d) => {
  const p = hexToPixel(d.q, d.r, 1 / Math.sqrt(3));
  return { x: p.x, y: p.y };
});

/**
 * Surface gradient at tile i (m per m, x east and y south): the least-squares
 * plane through the heights of all neighbours, from `height` (m).
 */
export function gradient(map: HexMap, i: number, tileSizeKm: number, height: (j: number) => number): { x: number; y: number } {
  const h0 = height(i);
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxh = 0;
  let syh = 0;
  const dxM = tileSizeKm * 1000;
  for (let d = 0; d < 6; d++) {
    const n = map.neighbors[i * 6 + d]!;
    if (n < 0) continue;
    const dx = NEIGHBOUR_OFFSETS[d]!.x * dxM;
    const dy = NEIGHBOUR_OFFSETS[d]!.y * dxM;
    const dh = height(n) - h0;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
    sxh += dx * dh;
    syh += dy * dh;
  }
  const det = sxx * syy - sxy * sxy;
  if (det <= 0) return { x: 0, y: 0 };
  return { x: (syy * sxh - sxy * syh) / det, y: (sxx * syh - sxy * sxh) / det };
}

/**
 * Gaussian smoothing (standard deviation `sigmaKm`) for wide kernels, where
 * blurField would be slow: the tiles are averaged into square cells about a
 * third of sigma across, the cell grid is blurred along each axis, and each
 * tile reads the result back by bilinear interpolation. Every tile counts.
 */
export function smoothWide(map: HexMap, values: ArrayLike<number>, sigmaKm: number, tileSizeKm: number): Float32Array {
  const size = tileSizeKm / Math.sqrt(3);
  const cellKm = Math.max(tileSizeKm, sigmaKm / 3);
  const xs = new Float32Array(map.count);
  const ys = new Float32Array(map.count);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < map.count; i++) {
    const p = hexToPixel(map.q[i]!, map.r[i]!, size);
    xs[i] = p.x;
    ys[i] = p.y;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const cols = Math.ceil((maxX - minX) / cellKm) + 2;
  const rows = Math.ceil((maxY - minY) / cellKm) + 2;
  const sum = new Float64Array(cols * rows);
  const n = new Float64Array(cols * rows);
  const gx = (i: number) => (xs[i]! - minX) / cellKm + 0.5;
  const gy = (i: number) => (ys[i]! - minY) / cellKm + 0.5;
  for (let i = 0; i < map.count; i++) {
    const c = Math.floor(gy(i)) * cols + Math.floor(gx(i));
    sum[c] += values[i]!;
    n[c] += 1;
  }
  // Blur sums and counts alike, so cells outside the map don't dilute the mean.
  const s = sigmaKm / cellKm;
  const reach = Math.ceil(3 * s);
  const kernel: number[] = [];
  for (let d = -reach; d <= reach; d++) kernel.push(Math.exp(-(d * d) / (2 * s * s)));
  const blur = (a: Float64Array) => {
    const tmp = new Float64Array(a.length);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let acc = 0;
        for (let d = -reach; d <= reach; d++) {
          const cc = c + d;
          if (cc >= 0 && cc < cols) acc += kernel[d + reach]! * a[r * cols + cc]!;
        }
        tmp[r * cols + c] = acc;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let acc = 0;
        for (let d = -reach; d <= reach; d++) {
          const rr = r + d;
          if (rr >= 0 && rr < rows) acc += kernel[d + reach]! * tmp[rr * cols + c]!;
        }
        a[r * cols + c] = acc;
      }
    }
  };
  blur(sum);
  blur(n);
  const mean = (c: number) => (n[c]! > 1e-9 ? sum[c]! / n[c]! : 0);
  const out = new Float32Array(map.count);
  for (let i = 0; i < map.count; i++) {
    // Cell centres are at integer + 0.5.
    const fx = gx(i) - 0.5;
    const fy = gy(i) - 0.5;
    const cx = Math.max(0, Math.min(cols - 2, Math.floor(fx)));
    const cy = Math.max(0, Math.min(rows - 2, Math.floor(fy)));
    const tx = Math.min(1, Math.max(0, fx - cx));
    const ty = Math.min(1, Math.max(0, fy - cy));
    const k = cy * cols + cx;
    out[i] =
      (1 - ty) * ((1 - tx) * mean(k) + tx * mean(k + 1)) + ty * ((1 - tx) * mean(k + cols) + tx * mean(k + cols + 1));
  }
  return out;
}
