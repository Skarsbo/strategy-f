import { hexLength, hexRound, hexToPixel, mapHalfExtent, SQRT3, sizeForWidth } from '../hex';
import { DRY, OCEAN, type HexMap } from '../map';
import { makeFbm, makeRidged } from '../noise';
import { createRng } from '../rng';
import { Soil } from './soil';

/**
 * A fine heightmap under the tile map: a square grid of cells (250 m by
 * default) covering the whole map, built from the tiles after generation.
 *
 * Tile values are taken to hold at the tile centres and are spread between them
 * with a smooth kernel over the nearby tiles (so no creases along the triangles
 * between centres). Before that the heights are sharpened once, so the kernel
 * lands close to each tile's own value at its centre.
 *
 * Shores: land and water are kept apart by a share-of-water field rather than by
 * the interpolated heights, so the shore lies about halfway between a land and a
 * water tile whatever the depth of the water (interpolating heights would put
 * the coast right next to low land beside deep sea, and shrink the land). On
 * the land side heights are interpolated with water tiles counted at their water
 * level; on the water side depths with land tiles counted at the water level.
 *
 * Detail below the tile size is fractal noise, scaled by the tile-scale relief
 * and by the ground (bare rock rough, clay and peat plains smooth). The same
 * noise moves the shore, so bumps near the coast become headlands and skerries.
 */

/** Cell size (km). */
export const FINE_CELL_KM = 0.25;
/** Cap on cells across for a heightmap that is shown, to bound the texture size (phones allow 4096). */
const MAX_CELLS_ACROSS = 4096;
/** Kernel radius, in tile spacings (centre to centre). */
const KERNEL_RADIUS = 1.4;
/** Noise amplitude as a share of the tile-scale relief (the RMS step to neighbouring tiles). */
const NOISE_SHARE = 0.35;
/** Depth of the valley creases, relative to the noise amplitude. */
const VALLEY_SHARE = 1;
/** Spacing of the biggest valley creases, in tiles. */
const VALLEY_SPACING_TILES = 1.5;
/** How far noise moves the shore, as a share of water (0.5 is the shore). */
const SHORE_NOISE = 0.22;
/** Land and water are kept at least this far (m) above and below the water level. */
const SHORE_STEP_M = 0.5;

/** How rough the ground is below the tile scale (0–1), by soil. */
const ROUGHNESS: Partial<Record<number, number>> = {
  [Soil.ROCK]: 1,
  [Soil.MORAINE]: 0.8,
  [Soil.TILL]: 0.6,
  [Soil.RESIDUAL]: 0.6,
  [Soil.OUTWASH]: 0.35,
  [Soil.BEACH]: 0.3,
  [Soil.ALLUVIUM]: 0.15,
  [Soil.LAKE_CLAY]: 0.15,
  [Soil.MARINE_CLAY]: 0.15,
  [Soil.PEAT]: 0.1,
};
/** Roughness of lake beds and the sea floor. */
const WATER_ROUGHNESS = 0.4;

/**
 * What a cell is. LAKE: the tile map's lakes; POND: a hollow that holds water all
 * year; SEASONAL: a pond that dries out in summer; BOG: a hollow filled with peat.
 */
export const FineKind = { LAND: 0, SEA: 1, LAKE: 2, BOG: 3, POND: 4, SEASONAL: 5, OFF: 255 } as const;

/** Whether a FineKind is open water (with a surface at `level`). */
export function isWaterKind(k: number): boolean {
  return k === FineKind.SEA || k === FineKind.LAKE || k === FineKind.POND || k === FineKind.SEASONAL;
}

export interface FineTerrain {
  cellKm: number;
  width: number;
  height: number;
  /** World position (km) of the centre of cell (0, 0); cell (x, y) is at x0 + x·cellKm, y0 + y·cellKm. */
  x0: number;
  y0: number;
  /** Ground or bed height (m), row by row. */
  ground: Float32Array;
  /** Water surface (m) for water cells, else 0. */
  level: Float32Array;
  /** FineKind per cell. */
  kind: Uint8Array;
  /** The tile each cell lies in, or -1 off the map. */
  tile: Int32Array;
  /** Cells on the cut channels of the major rivers. */
  channel: Uint8Array;
  /** On channels: the tile model's flow of the river there (m³/s), else 0. */
  channelFlow: Float32Array;
  /** The cell each cell drains to (-1 off the map edge; sea cells for the coast). Set by applyFineWater. */
  receiver: Int32Array;
  /** Mean flow out of each cell (m³/s). Set by applyFineWater. */
  flow: Float32Array;
  /** Per tile: share of a land tile's cells that are ponds, and bog. Set by applyFineWater. */
  pondShare: Float32Array;
  bogShare: Float32Array;
}

export interface FineParams {
  seed: string;
  tileSizeKm: number;
}

function wendland(d2: number, r2: number): number {
  const t = 1 - d2 / r2;
  return t > 0 ? t * t * t : 0;
}

export function buildFineTerrain(map: HexMap, p: FineParams, cellKm = FINE_CELL_KM, maxAcross = MAX_CELLS_ACROSS): FineTerrain {
  const n = map.count;
  const size = sizeForWidth(p.tileSizeKm);
  const spacing = p.tileSizeKm;
  const { halfW, halfH } = mapHalfExtent(map.radius, size);
  cellKm = Math.max(cellKm, (2 * Math.max(halfW, halfH)) / maxAcross);
  const width = Math.ceil((2 * halfW) / cellKm);
  const height = Math.ceil((2 * halfH) / cellKm);
  const x0 = -halfW + cellKm / 2;
  const y0 = -halfH + cellKm / 2;

  // Tile centres, and each tile's two rings of neighbours (the kernel's reach).
  const cx = new Float32Array(n);
  const cy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const c = hexToPixel(map.q[i]!, map.r[i]!, size);
    cx[i] = c.x;
    cy[i] = c.y;
  }
  const RING = 19;
  const ring = new Int32Array(n * RING).fill(-1);
  for (let i = 0; i < n; i++) {
    let k = 0;
    for (let dq = -2; dq <= 2; dq++) {
      for (let dr = -2; dr <= 2; dr++) {
        if (hexLength(dq, dr) > 2) continue;
        ring[i * RING + k++] = map.indexOf(map.q[i]! + dq, map.r[i]! + dr);
      }
    }
  }
  const r2 = (KERNEL_RADIUS * spacing) ** 2;
  // Tiles with only sea within reach: the open sea, where cells need only a depth.
  const openSea = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let all = map.waterBody[i] === OCEAN;
    for (let k = 0; k < RING && all; k++) {
      const j = ring[i * RING + k]!;
      if (j >= 0 && map.waterBody[j] !== OCEAN) all = false;
    }
    openSea[i] = all ? 1 : 0;
  }

  // Per tile: water level of water tiles, heights as seen from land (water at its level),
  // relief and roughness.
  const isSea = (i: number) => map.waterBody[i] === OCEAN;
  const level = (i: number) => (map.isLake(i) ? map.water[i]! : 0);
  const landSide = (i: number) => (map.waterBody[i] === DRY ? map.ground[i]! : level(i));
  const relief = new Float32Array(n);
  const rough = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dry = map.waterBody[i] === DRY;
    let s = 0;
    let c = 0;
    for (let d = 0; d < 6; d++) {
      const j = map.neighbors[i * 6 + d]!;
      if (j < 0) continue;
      // Land: relief of the land surface; water: of the bed.
      const dz = dry ? landSide(j) - map.ground[i]! : (map.waterBody[j] === DRY ? level(i) : map.ground[j]!) - map.ground[i]!;
      s += dz * dz;
      c++;
    }
    relief[i] = c ? Math.sqrt(s / c) : 0;
    rough[i] = dry ? (ROUGHNESS[map.soil[i]!] ?? 0.5) : WATER_ROUGHNESS;
  }

  // Sharpen the heights once against the kernel's smoothing at the centres, so the
  // fine surface passes close to each tile's own height.
  const sharpLand = new Float32Array(n);
  const sharpBed = new Float32Array(n);
  {
    const wSelf = 1;
    const wNear = wendland(spacing * spacing, r2);
    for (let i = 0; i < n; i++) {
      let sl = wSelf * landSide(i);
      let sb = wSelf * map.ground[i]!;
      let w = wSelf;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0) continue;
        sl += wNear * landSide(j);
        // The bed next to land lies at the water level.
        sb += wNear * (map.waterBody[j] === DRY ? level(i) : map.ground[j]!);
        w += wNear;
      }
      sharpLand[i] = 2 * landSide(i) - sl / w;
      sharpBed[i] = 2 * map.ground[i]! - sb / w;
    }
  }

  const rng = createRng(p.seed).fork('fine-terrain');
  // Octaves from the tile size down to two cells.
  const octaves = Math.max(1, Math.ceil(Math.log2(p.tileSizeKm / (2 * cellKm))) + 1);
  const fbm = makeFbm(rng.fork('noise'), { octaves, gain: 0.5 });
  // Valleys: ridged noise turned upside down cuts a web of connected V-shaped
  // creases that gather water into streams (plain noise on a long slope doesn't).
  const valleys = makeRidged(rng.fork('valleys'), { octaves: Math.max(1, octaves - 1), gain: 0.5 });
  const valleyFreq = 1 / (VALLEY_SPACING_TILES * p.tileSizeKm);
  const freq = 1 / p.tileSizeKm;

  const total = width * height;
  const ground = new Float32Array(total);
  const lvl = new Float32Array(total);
  const kind = new Uint8Array(total).fill(FineKind.OFF);
  const tile = new Int32Array(total).fill(-1);

  for (let y = 0; y < height; y++) {
    const wy = y0 + y * cellKm;
    for (let x = 0; x < width; x++) {
      const wx = x0 + x * cellKm;
      const h = hexRound(((SQRT3 / 3) * wx - wy / 3) / size, ((2 / 3) * wy) / size);
      const t = map.indexOf(h.q, h.r);
      const c = y * width + x;
      if (t < 0) continue;
      tile[c] = t;

      if (openSea[t]) {
        // Open sea: the depth, smoothly; no detail (it isn't shaded).
        let w0 = 0;
        let bed = 0;
        for (let k = 0; k < RING; k++) {
          const j = ring[t * RING + k]!;
          if (j < 0) continue;
          const dx = cx[j]! - wx;
          const dy = cy[j]! - wy;
          const w = wendland(dx * dx + dy * dy, r2);
          w0 += w;
          bed += w * sharpBed[j]!;
        }
        ground[c] = Math.min(bed / w0, -SHORE_STEP_M);
        kind[c] = FineKind.SEA;
        continue;
      }

      let wSum = 0;
      let wLand = 0;
      let wSea = 0;
      let wLake = 0;
      let landH = 0;
      let bedH = 0;
      let lakeLevel = 0;
      let rel = 0;
      let rgh = 0;
      for (let k = 0; k < RING; k++) {
        const j = ring[t * RING + k]!;
        if (j < 0) continue;
        const dx = cx[j]! - wx;
        const dy = cy[j]! - wy;
        const w = wendland(dx * dx + dy * dy, r2);
        if (w <= 0) continue;
        wSum += w;
        landH += w * sharpLand[j]!;
        rel += w * relief[j]!;
        rgh += w * rough[j]!;
        if (map.waterBody[j] === DRY) {
          wLand += w;
        } else {
          bedH += w * sharpBed[j]!;
          if (isSea(j)) wSea += w;
          else {
            wLake += w;
            lakeLevel += w * map.water[j]!;
          }
        }
      }
      landH /= wSum;
      rel /= wSum;
      rgh /= wSum;
      const wWater = wSea + wLake;
      const here = wLake > 0 ? lakeLevel / wLake : 0;
      // Level of the nearby water: lakes at their surface, the sea at 0.
      const waterLevel = wWater > 0 ? (wLake * here) / wWater : 0;
      const noise = fbm(wx * freq, wy * freq);
      const share = wWater / wSum + SHORE_NOISE * (0.4 + 0.6 * rgh) * noise;
      const amp = NOISE_SHARE * rel * rgh;

      if (wWater > 0 && share > 0.5) {
        const sea = wSea >= wLake;
        const surf = sea ? 0 : here;
        // Land tiles count at the water level on the water side.
        const bed = (bedH + wLand * surf) / (wWater + wLand);
        ground[c] = Math.min(bed + 0.5 * amp * noise, surf - SHORE_STEP_M);
        lvl[c] = surf;
        kind[c] = sea ? FineKind.SEA : FineKind.LAKE;
      } else {
        let g = landH + amp * noise - VALLEY_SHARE * amp * valleys(wx * valleyFreq, wy * valleyFreq);
        if (wWater > 0) g = Math.max(g, waterLevel + SHORE_STEP_M);
        ground[c] = g;
        kind[c] = FineKind.LAND;
      }
    }
  }

  return {
    cellKm,
    width,
    height,
    x0,
    y0,
    ground,
    level: lvl,
    kind,
    tile,
    channel: new Uint8Array(total),
    channelFlow: new Float32Array(total),
    receiver: new Int32Array(total).fill(-1),
    flow: new Float32Array(total),
    pondShare: new Float32Array(n),
    bogShare: new Float32Array(n),
  };
}
