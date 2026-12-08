import { hexLength, hexToPixel, sizeForWidth } from '../hex';
import type { HexMap } from '../map';
import { makeFbm, makeRidged } from '../noise';
import type { MapParams } from '../params';
import type { Rng } from '../rng';

/** An outlying island, in world km relative to the map centre. */
export interface IslandSeed {
  x: number;
  y: number;
  radiusKm: number;
  /** Peak strength in shape units (the main island's centre is ~1). */
  strength: number;
}

/**
 * Fills `map.ground` with altitudes in metres.
 *
 * Works in two steps: first an abstract "shape" value per tile (> 0 land,
 * < 0 sea, ~1 at the main island's heart), then a mapping from shape to metres
 * that gives broad lowlands, a shallow continental shelf and a deep ocean floor.
 */
export function generateTerrain(map: HexMap, p: MapParams, rng: Rng): IslandSeed[] {
  const R = map.radius;
  const size = sizeForWidth(p.tileSizeKm);
  const mapRadiusKm = R * p.tileSizeKm;
  const mainRadiusKm = Math.max(p.tileSizeKm, p.mainIslandSize * mapRadiusKm);

  const warpX = makeFbm(rng.fork('warp-x'), { octaves: 3 });
  const warpY = makeFbm(rng.fork('warp-y'), { octaves: 3 });
  const detail = makeFbm(rng.fork('detail'), { octaves: 5 });
  const ridges = makeRidged(rng.fork('ridges'), { octaves: 4 });
  const seabed = makeFbm(rng.fork('seabed'), { octaves: 3 });
  const islands = placeIslands(rng.fork('islands'), p, R);

  // Noise frequencies in cycles per km, so features keep their real-world size
  // whatever the map size.
  const warpFreq = 1 / (mainRadiusKm * 0.9);
  const warpAmp = p.coastRoughness * mainRadiusKm;
  const detailFreq = 1 / 90;
  const ridgeFreq = 1 / 160;
  const seabedFreq = 1 / 200;

  const shape = new Float32Array(map.count);
  let maxShape = 0;

  for (let i = 0; i < map.count; i++) {
    const q = map.q[i]!;
    const r = map.r[i]!;
    const { x, y } = hexToPixel(q, r, size);

    // Main island: a cone around the centre, its coastline distorted by domain warping.
    const wx = x + warpX(x * warpFreq, y * warpFreq) * warpAmp;
    const wy = y + warpY(x * warpFreq + 31.7, y * warpFreq - 12.3) * warpAmp;
    let s = 1 - Math.hypot(wx, wy) / mainRadiusKm;

    // Outlying islands: smaller cones; the union of all landmasses.
    for (const isl of islands) {
      const d = Math.hypot(x - isl.x, y - isl.y) / isl.radiusKm;
      s = Math.max(s, (1 - d) * isl.strength);
    }

    // Local relief.
    s += detail(x * detailFreq, y * detailFreq) * 0.16;

    // On land the cone only sets the coastline and a gentle rise inland; it levels
    // off into a plateau so the highest ground comes from mountain ranges, not
    // from always peaking at the map centre.
    if (s > 0) {
      const inland = smoothstep(0.02, 0.4, s);
      // Plus a slight continuing rise so interior plains still drain towards the coast.
      s = LOWLAND * (1 - Math.exp(-s / 0.15)) + 0.15 * s;
      // Mountain ranges, fading in from the coast so they don't make sea cliffs everywhere.
      s += Math.max(0, ridges(wx * ridgeFreq, wy * ridgeFreq) - 0.25) * inland * p.mountainStrength;
    }

    // Keep the outer rings open ocean: tile 0 rings from the edge is deep water.
    const ringsFromEdge = R - hexLength(q, r);
    s = Math.min(s, -0.6 + ringsFromEdge * 0.18);

    shape[i] = s;
    if (s > maxShape) maxShape = s;
  }

  // Shape → metres.
  const shelfShape = 0.12; // shape units of continental shelf beyond the coast
  for (let i = 0; i < map.count; i++) {
    const s = shape[i]!;
    if (s >= 0) {
      map.ground[i] = p.maxElevationM * Math.pow(s / maxShape, 1.5);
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
  const mapRadiusKm = radius * p.tileSizeKm;
  const target =
    p.islandCount === 'auto' ? Math.round(radius * 0.45) : Math.max(0, Math.floor(p.islandCount));
  const inner = p.islandBandInner * mapRadiusKm;
  const outer = p.islandBandOuter * mapRadiusKm;
  const gapKm = 1.5 * p.tileSizeKm;

  const out: IslandSeed[] = [];
  for (let attempt = 0; attempt < target * 40 && out.length < target; attempt++) {
    const angle = rng.range(0, Math.PI * 2);
    // sqrt for uniform density over the ring's area.
    const dist = Math.sqrt(rng.range(inner * inner, outer * outer));
    const radiusKm = rng.range(1.0, 3.5) * p.tileSizeKm;
    const cand: IslandSeed = {
      x: Math.cos(angle) * dist,
      y: Math.sin(angle) * dist,
      radiusKm,
      strength: rng.range(0.25, 0.6),
    };
    const clear = out.every(
      (o) => Math.hypot(o.x - cand.x, o.y - cand.y) > o.radiusKm + cand.radiusKm + gapKm,
    );
    if (clear) out.push(cand);
  }
  return out;
}

/** Shape value the land surface levels off at, before mountains are added. */
const LOWLAND = 0.25;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
