import { hexLength, hexToPixel, sizeForWidth } from '../hex';
import type { HexMap } from '../map';
import { makeFbm, makeRidged } from '../noise';
import type { MapParams } from '../params';
import type { Rng } from '../rng';
import { smoothstep } from '../math';

/** An outlying island, in world km relative to the map centre. */
export interface IslandSeed {
  x: number;
  y: number;
  radiusKm: number;
  /** Peak strength in shape units (the main island's centre is ~1). */
  strength: number;
  /** Elongation: long axis / short axis (≥ 1). */
  aspect: number;
  /** Direction of the long axis (radians). */
  angle: number;
}

/** Fields the terrain is built from that later stages (geology) reuse. */
export interface TerrainFields {
  /** Mountain-range noise (0–1) before it is faded in from the coast: high along the ranges' crests. */
  ridge: Float32Array;
  /** Which landmass shaped the tile: an index into the islands returned, or -1 for the main island. */
  landmass: Int16Array;
}

/**
 * Fills `map.ground` with altitudes in metres, and `fields` if given.
 *
 * Works in two steps: first an abstract "shape" value per tile (> 0 land,
 * < 0 sea, ~1 at the main island's heart), then a mapping from shape to metres
 * that gives broad lowlands, a shallow continental shelf and a deep ocean floor.
 */
export function generateTerrain(map: HexMap, p: MapParams, rng: Rng, fields?: TerrainFields): IslandSeed[] {
  const R = map.radius;
  const size = sizeForWidth(p.tileSizeKm);
  const mapRadiusKm = R * p.tileSizeKm;
  const mainRadiusKm = Math.max(p.tileSizeKm, p.mainIslandSize * mapRadiusKm);

  const warpX = makeFbm(rng.fork('warp-x'), { octaves: 3 });
  const warpY = makeFbm(rng.fork('warp-y'), { octaves: 3 });
  const detail = makeFbm(rng.fork('detail'), { octaves: 5 });
  const ridges = makeRidged(rng.fork('ridges'), { octaves: 4 });
  // The same ranges with rounded crests, for the heights: broad high ground rather than one knife-edge.
  const ranges = makeRidged(rng.fork('ridges'), { octaves: 4, round: 0.25 });
  const massifs = makeFbm(rng.fork('massifs'), { octaves: 2 });
  const peaks = makeRidged(rng.fork('peaks'), { octaves: 3 });
  const seabed = makeFbm(rng.fork('seabed'), { octaves: 3 });
  const edgeNoise = makeFbm(rng.fork('edge'), { octaves: 3 });
  const rugged = makeFbm(rng.fork('rugged'), { octaves: 2 });
  const islandWarpX = makeFbm(rng.fork('island-warp-x'), { octaves: 4 });
  const islandWarpY = makeFbm(rng.fork('island-warp-y'), { octaves: 4 });
  const coastDetail = makeFbm(rng.fork('coast-detail'), { octaves: 3 });
  // Only the octaves the tiles can resolve (wavelength ≥ two tiles), at the amplitude they have in the full sum.
  const hillOctaves = Math.max(0, Math.min(HILL_OCTAVES, Math.floor(Math.log2(HILL_KM / (2 * p.tileSizeKm))) + 1));
  const hillFbm = makeFbm(rng.fork('hills'), { octaves: Math.max(1, hillOctaves) });
  const hillShare = (2 - 2 ** (1 - hillOctaves)) / (2 - 2 ** (1 - HILL_OCTAVES));
  const hills = (x: number, y: number) => hillShare * hillFbm(x, y);
  const islands = placeIslands(rng.fork('islands'), p, R);

  // Noise frequencies in cycles per km, so features keep their real-world size
  // whatever the map size.
  const warpFreq = 1 / (mainRadiusKm * 0.9);
  const warpAmp = p.coastRoughness * mainRadiusKm;
  const detailFreq = 1 / 90;
  const ridgeFreq = 1 / 160;
  const seabedFreq = 1 / 200;
  const edgeFreq = 1 / 150;
  const ruggedFreq = 1 / 220;
  // Small-scale coastline detail (headlands, coves), and the warp that makes
  // outlying islands irregular rather than round.
  const coastDetailFreq = 1 / 25;
  const islandWarpFreq = 1 / 18;
  // Distance from the centre to the middle of a map side (the inscribed circle).
  const insideKm = inscribedRadiusKm(R, p.tileSizeKm);

  /**
   * How high a range stands here, as a share of its full height: massifs tens of
   * km long with lower saddles and gaps between them, and within them peaks and
   * spurs on crests of their own, so a range isn't one even, unbroken ridge.
   */
  const relief = (x: number, y: number) => {
    const massif = MASSIF_FLOOR + (1 - MASSIF_FLOOR) * smoothstep(-0.35, 0.35, massifs(x / MASSIF_KM, y / MASSIF_KM));
    const peak = 1 - PEAK_SHARE + 2 * PEAK_SHARE * peaks(x / PEAK_KM + 4.1, y / PEAK_KM - 7.7);
    return massif * peak;
  };

  const shape = new Float32Array(map.count);

  for (let i = 0; i < map.count; i++) {
    const q = map.q[i]!;
    const r = map.r[i]!;
    const { x, y } = hexToPixel(q, r, size);

    // Main island: a cone around the centre, its coastline distorted by domain warping.
    const wx = x + warpX(x * warpFreq, y * warpFreq) * warpAmp;
    const wy = y + warpY(x * warpFreq + 31.7, y * warpFreq - 12.3) * warpAmp;
    let s = 1 - Math.hypot(wx, wy) / mainRadiusKm;
    let landmass = -1;

    // Outlying islands: smaller warped, elongated cones; the union of all landmasses.
    if (islands.length > 0) {
      const iwx = islandWarpX(x * islandWarpFreq, y * islandWarpFreq);
      const iwy = islandWarpY(x * islandWarpFreq + 5.3, y * islandWarpFreq - 8.9);
      for (let k = 0; k < islands.length; k++) {
        const isl = islands[k]!;
        const ix = x + iwx * ISLAND_WARP * isl.radiusKm - isl.x;
        const iy = y + iwy * ISLAND_WARP * isl.radiusKm - isl.y;
        const c = Math.cos(isl.angle);
        const sn = Math.sin(isl.angle);
        const along = (ix * c + iy * sn) / Math.sqrt(isl.aspect);
        const across = (-ix * sn + iy * c) * Math.sqrt(isl.aspect);
        const d = Math.hypot(along, across) / isl.radiusKm;
        const v = (1 - d) * isl.strength;
        if (v > s) {
          s = v;
          landmass = k;
        }
      }
    }
    const ridge = ridges(wx * ridgeFreq, wy * ridgeFreq);
    if (fields) {
      fields.ridge[i] = ridge;
      fields.landmass[i] = landmass;
    }

    // Local relief, and finer detail that roughens coastlines at every scale.
    s += detail(x * detailFreq, y * detailFreq) * 0.16;
    s += coastDetail(x * coastDetailFreq, y * coastDetailFreq) * 0.05;

    // On land the cone only sets the coastline and a gentle rise inland; it levels
    // off into a plateau so the highest ground comes from mountain ranges, not
    // from always peaking at the map centre.
    if (s > 0) {
      // Mountains normally rise some way inland, but along rugged stretches of coast
      // (where `rugged` noise is high) they come right down to the sea: the
      // coasts where ice-age glaciers carve fjords.
      const ruggedness = smoothstep(0.05, 0.45, rugged(x * ruggedFreq + 7.1, y * ruggedFreq - 3.3));
      const inland =
        smoothstep(0.02, 0.4, s) * (1 - ruggedness) + smoothstep(0, 0.06, s) * ruggedness;
      // Plus a slight continuing rise so interior plains still drain towards the coast.
      s = LOWLAND * (1 - Math.exp(-s / 0.15)) + 0.15 * s;
      // Mountain ranges, fading in from the coast so they don't make sea cliffs everywhere.
      s += Math.max(0, ranges(wx * ridgeFreq, wy * ridgeFreq) - 0.25) * relief(x, y) * inland * p.mountainStrength;
    }

    // Fade to open ocean towards the map edge. The fade follows a noisy circle
    // rather than the hexagonal border, so it doesn't leave contours parallel to it.
    const e = Math.hypot(x, y) / insideKm + 0.07 * edgeNoise(x * edgeFreq, y * edgeFreq);
    const fade = smoothstep(0.78, 1.0, e);
    s = s * (1 - fade) + OPEN_OCEAN * fade;
    // Guarantee: the outermost ring is always water.
    if (hexLength(q, r) === R) s = Math.min(s, -0.3);

    shape[i] = s;
  }

  // Shape → metres. Heights scale with the high ground as a whole (a high
  // percentile of the land), not with the one highest point, and the few tiles
  // above it are eased in towards the highest altitude.
  const landShapes = shape.filter((v) => v > 0).sort();
  const refShape = landShapes[Math.floor(HIGH_PERCENTILE * (landShapes.length - 1))] ?? 1;
  const altitude = (s: number) => {
    const v = Math.pow(s / refShape, 1.5);
    if (v <= 1) return p.maxElevationM * HIGH_SHARE * v;
    const k = HIGH_SHARE / (1 - HIGH_SHARE);
    return p.maxElevationM * (HIGH_SHARE + (1 - HIGH_SHARE) * (1 - Math.exp(-k * (v - 1))));
  };
  const shelfShape = 0.12; // shape units of continental shelf beyond the coast
  for (let i = 0; i < map.count; i++) {
    const s = shape[i]!;
    if (s >= 0) {
      const h = altitude(s);
      // Hills and hollows a few km across, so slopes aren't planes and streams gather into valleys.
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
      const amp = (HILL_M + HILL_SHARE * h) * smoothstep(0, HILL_COAST_M, h);
      map.ground[i] = Math.max(0.5, h + amp * hills(x / HILL_KM, y / HILL_KM));
    } else {
      const t = -s;
      let depth: number;
      if (t < shelfShape) {
        depth = p.shelfDepthM * (t / shelfShape);
      } else {
        const u = Math.min(1, (t - shelfShape) / 0.45);
        depth = p.shelfDepthM + (p.maxDepthM - p.shelfDepthM) * smoothstep(0, 1, u);
        const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
        depth *= 1 + 0.12 * seabed(x * seabedFreq, y * seabedFreq) * u;
      }
      // Never exactly 0: a water tile always has some water over it.
      map.ground[i] = -Math.min(p.maxDepthM, Math.max(1, depth));
    }
  }

  return islands;
}

/** Scatter outlying islands in a ring around the main island, keeping them apart. */
export function placeIslands(rng: Rng, p: MapParams, radius: number): IslandSeed[] {
  const insideKm = inscribedRadiusKm(radius, p.tileSizeKm);
  const target =
    p.islandCount === 'auto'
      ? Math.round(radius * p.tileSizeKm * 0.045)
      : Math.max(0, Math.floor(p.islandCount));
  const inner = p.islandBandInner * insideKm;
  const outer = p.islandBandOuter * insideKm;
  const gapKm = 15;

  const out: IslandSeed[] = [];
  for (let attempt = 0; attempt < target * 40 && out.length < target; attempt++) {
    const angle = rng.range(0, Math.PI * 2);
    // sqrt for uniform density over the ring's area.
    const dist = Math.sqrt(rng.range(inner * inner, outer * outer));
    const radiusKm = rng.range(p.islandSizeKm[0], p.islandSizeKm[1]);
    const cand: IslandSeed = {
      x: Math.cos(angle) * dist,
      y: Math.sin(angle) * dist,
      radiusKm,
      strength: rng.range(0.2, 0.45),
      aspect: 1,
      angle: 0,
    };
    const clear = out.every(
      (o) => Math.hypot(o.x - cand.x, o.y - cand.y) > o.radiusKm + cand.radiusKm + gapKm,
    );
    if (clear) out.push(cand);
  }
  // Shapes from a separate stream, so placement stays as it was.
  const shapes = rng.fork('shapes');
  for (const isl of out) {
    isl.aspect = shapes.range(1, 2.5);
    isl.angle = shapes.range(0, Math.PI);
  }
  return out;
}

/** Small-scale relief on land: wavelength of the largest hills (km), and octaves of finer ones (each half as big). */
const HILL_KM = 10;
const HILL_OCTAVES = 3;
/** Its amplitude (m): this much everywhere plus a share of the altitude, so mountains are rougher. */
const HILL_M = 25;
const HILL_SHARE = 0.15;
/** It fades in over this much altitude above the sea, so coastlines stay where they are. */
const HILL_COAST_M = 40;

/** The land at this percentile of height stands at this share of the highest altitude. */
const HIGH_PERCENTILE = 0.99;
const HIGH_SHARE = 0.8;

/** Mountain massifs: their size (km), and the height of the gaps between them (share of full height). */
const MASSIF_KM = 60;
const MASSIF_FLOOR = 0.3;
/** Peaks and spurs within the ranges: their spacing (km), and how much they raise or lower the ground (share of its height). */
const PEAK_KM = 25;
const PEAK_SHARE = 0.4;

/** How far island outlines are pushed around, as a fraction of their radius. */
const ISLAND_WARP = 0.45;

/** Shape value the land surface levels off at, before mountains are added. */
const LOWLAND = 0.25;
/** Shape value of the open ocean at the map edge. */
const OPEN_OCEAN = -0.7;

/** Centre to the middle of a side of the map hexagon (km). */
function inscribedRadiusKm(radius: number, tileSizeKm: number): number {
  return radius * tileSizeKm * (Math.sqrt(3) / 2);
}

