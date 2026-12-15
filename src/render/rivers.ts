import type { Graphics } from 'pixi.js';
import { edgeCornerIndices, hexCorners, hexToPixel } from '../core/hex';
import { DRY, HexMap } from '../core/map';

/** Placid rivers: dark, like water seen from the air. */
const RIVER_COLOR = 0x1f3a5a;
/** White water where a river drops out of a hanging valley. */
const FALL_COLOR = 0xa9c4da;

/**
 * Symbolic line width on screen (px), from flow alone so lines don't grow when zooming:
 * REF_PX at REF_FLOW, growing as flow^WIDTH_EXPONENT up to MAX_PX. Lines thinner than
 * one pixel are drawn one pixel wide and correspondingly faint.
 */
const REF_FLOW = 15;
const REF_PX = 2;
const WIDTH_EXPONENT = 0.35;
const MAX_PX = 6;
/** Faintest line worth drawing (opacity). */
const MIN_ALPHA = 0.06;
/**
 * Streams are shown down to the size whose catchment is about this many screen
 * pixels across, so the drainage network keeps a similar density on screen at any
 * zoom: zoomed out only rivers, zoomed in brooks too.
 */
const STREAM_SPACING_PX = 18;
/** Typical runoff per catchment area (m³/s per km², ≈ 630 mm/yr), to turn catchments into flow. */
const RUNOFF_M3S_PER_KM2 = 0.02;
/** Streams need a catchment of at least this many tiles; smaller ones are below the map's resolution. */
const MIN_CATCHMENT_TILES = 3;
/** And are never smaller than this (m³/s). */
const MIN_STREAM_FLOW = 0.05;
/** Physical channel width ≈ 4.5 m × √(flow in m³/s) (downstream hydraulic geometry). */
const WIDTH_M_PER_SQRT_FLOW = 4.5;
/** Share of each segment next to the fall's edge drawn as white water. */
const FALL_SHARE = 0.45;

interface Vec {
  x: number;
  y: number;
}

interface Path {
  /** Sampled curve, flat x,y pairs. */
  pts: number[];
  /** Tile whose outflow this stretch carries. */
  tile: number;
  /** Its yearly mean flow (m³/s), for drawing order. */
  flow: number;
  /** Which end of the path, if any, meets a waterfall. */
  fall: 'start' | 'end' | null;
}

/**
 * River geometry for one map, laid out once and stroked again whenever the zoom
 * changes enough: lines keep a symbolic width in screen pixels, unless the river's
 * physical width is wider on screen.
 *
 * Every dry tile whose outflow is at least `minFlow` (m³/s) carries a river; smaller
 * streams, down to a few tiles' catchment, are laid out too and fade in as the zoom
 * makes them legible.
 * Within a tile a river runs from where it enters (a point on the shared edge)
 * to a junction near the tile centre, then out across the edge towards its
 * downstream tile. Junctions and edge crossings are nudged by a per-tile hash,
 * and each piece is a cubic curve whose end tangents match its neighbours', so
 * the river winds smoothly instead of zig-zagging between tile centres.
 */
export class Rivers {
  private paths: Path[] = [];
  private drawnScale = 0;
  private flowNow: ArrayLike<number>;

  private readonly layoutMinFlow: number;

  constructor(map: HexMap, size: number, tileSizeKm: number) {
    this.layoutMinFlow = Math.max(MIN_STREAM_FLOW, MIN_CATCHMENT_TILES * HexMap.tileAreaM2(tileSizeKm) * 1e-6 * RUNOFF_M3S_PER_KM2);
    this.paths = layout(map, size, this.layoutMinFlow);
    this.flowNow = map.flow;
  }

  /** Number of laid-out stretches (rivers and streams). */
  get count(): number {
    return this.paths.length;
  }

  /**
   * Restroke if `scale` (screen px per km) differs noticeably from the last draw,
   * or always with `force`. Widths follow `flow` (m³/s per tile), by default the yearly mean.
   */
  draw(g: Graphics, scale: number, flow?: ArrayLike<number>, force = false): void {
    if (!force && this.drawnScale > 0 && Math.abs(Math.log(scale / this.drawnScale)) < 0.04) return;
    this.drawnScale = scale;
    if (flow) this.flowNow = flow;
    const now = this.flowNow;
    g.clear();
    // Smallest stream shown at this zoom: catchment STREAM_SPACING_PX across on screen.
    const spacingKm = STREAM_SPACING_PX / scale;
    const visibleFlow = Math.max(this.layoutMinFlow, RUNOFF_M3S_PER_KM2 * spacingKm * spacingKm);
    const look = (flow: number): { width: number; alpha: number } => {
      const fade = smoothstep(visibleFlow * 0.5, visibleFlow * 1.5, flow);
      const px = Math.min(MAX_PX, REF_PX * Math.pow(flow / REF_FLOW, WIDTH_EXPONENT));
      const physicalKm = (WIDTH_M_PER_SQRT_FLOW * Math.sqrt(flow)) / 1000;
      return { width: Math.max(Math.max(1, px) / scale, physicalKm), alpha: fade * Math.min(1, px) };
    };
    // Paths are sorted small to large so larger rivers are drawn on top at confluences.
    for (const p of this.paths) {
      const { width, alpha } = look(now[p.tile]!);
      if (alpha < MIN_ALPHA) continue;
      polyline(g, p.pts, 0, p.pts.length / 2);
      g.stroke({ width, color: RIVER_COLOR, alpha, cap: 'round', join: 'round' });
    }
    // Waterfalls: the stretch either side of the drop, in white water.
    const n = CURVE_STEPS + 1;
    const k = Math.round(CURVE_STEPS * FALL_SHARE);
    for (const p of this.paths) {
      if (!p.fall) continue;
      if (p.fall === 'end') polyline(g, p.pts, n - 1 - k, n);
      else polyline(g, p.pts, 0, k + 1);
      const { width, alpha } = look(now[p.tile]!);
      if (alpha < MIN_ALPHA) continue;
      g.stroke({ width, color: FALL_COLOR, alpha, cap: 'round', join: 'round' });
    }
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function polyline(g: Graphics, pts: number[], from: number, to: number): void {
  g.moveTo(pts[2 * from]!, pts[2 * from + 1]!);
  for (let i = from + 1; i < to; i++) g.lineTo(pts[2 * i]!, pts[2 * i + 1]!);
}

function layout(map: HexMap, size: number, minFlow: number): Path[] {
  const isRiver = (i: number) => map.waterBody[i] === DRY && map.flow[i]! >= minFlow;
  const center = (i: number) => hexToPixel(map.q[i]!, map.r[i]!, size);

  const junction = (i: number): Vec => {
    const c = center(i);
    const a = hash(i, 1) * Math.PI * 2;
    const r = hash(i, 2) * 0.28 * size;
    return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
  };

  /** Where the river from i to its neighbour j crosses their shared edge, and its direction there. */
  const crossing = (i: number, j: number): { p: Vec; dir: Vec } => {
    const d = directionTo(map, i, j);
    const ci = center(i);
    const cj = center(j);
    const corners = hexCorners(ci.x, ci.y, size);
    const [a, b] = edgeCornerIndices(d);
    // Between 30% and 70% of the way along the edge.
    const t = 0.3 + 0.4 * hash(Math.min(i, j), Math.max(i, j) + 7);
    return {
      p: {
        x: corners[2 * a]! + (corners[2 * b]! - corners[2 * a]!) * t,
        y: corners[2 * a + 1]! + (corners[2 * b + 1]! - corners[2 * a + 1]!) * t,
      },
      dir: unit({ x: cj.x - ci.x, y: cj.y - ci.y }),
    };
  };

  // Upstream river tiles (dry or lake) feeding each tile; the largest is the main stem.
  const inflows = new Map<number, number[]>();
  for (let i = 0; i < map.count; i++) {
    const j = map.downstream[i]!;
    if (j < 0 || map.flow[i]! < minFlow || !isRiver(j)) continue;
    let list = inflows.get(j);
    if (!list) inflows.set(j, (list = []));
    list.push(i);
  }

  const paths: Path[] = [];
  const add = (from: Vec, fromDir: Vec, to: Vec, toDir: Vec, tile: number, fall: Path['fall']) => {
    const len = Math.hypot(to.x - from.x, to.y - from.y) / 3;
    const c1 = { x: from.x + fromDir.x * len, y: from.y + fromDir.y * len };
    const c2 = { x: to.x - toDir.x * len, y: to.y - toDir.y * len };
    // Sample the curve ourselves: Pixi's adaptive tessellation is tuned for pixel
    // units and gives visibly straight pieces at our km scale when zoomed in.
    const pts: number[] = [];
    for (let k = 0; k <= CURVE_STEPS; k++) {
      const p = cubic(from, c1, c2, to, k / CURVE_STEPS);
      pts.push(p.x, p.y);
    }
    paths.push({ pts, tile, flow: map.flow[tile]!, fall });
  };

  for (let j = 0; j < map.count; j++) {
    if (!isRiver(j)) continue;
    const J = junction(j);
    const k = map.downstream[j]!;
    const out = k >= 0 ? crossing(j, k) : null;
    const ins = (inflows.get(j) ?? []).sort((a, b) => map.flow[b]! - map.flow[a]!);
    const main = ins.length > 0 ? crossing(ins[0]!, j) : null;

    // Direction of flow through the junction.
    let dirJ: Vec;
    if (main && out) dirJ = unit({ x: out.p.x - main.p.x, y: out.p.y - main.p.y });
    else if (out) dirJ = unit({ x: out.p.x - J.x, y: out.p.y - J.y });
    else if (main) dirJ = unit({ x: J.x - main.p.x, y: J.y - main.p.y });
    else continue;

    for (const i of ins) {
      const c = crossing(i, j);
      add(c.p, c.dir, J, dirJ, i, map.waterfall[i]! > 0 ? 'start' : null);
    }
    if (out) add(J, dirJ, out.p, out.dir, j, map.waterfall[j]! > 0 ? 'end' : null);
  }

  paths.sort((a, b) => a.flow - b.flow);
  return paths;
}

const CURVE_STEPS = 16;

function cubic(a: Vec, b: Vec, c: Vec, d: Vec, t: number): Vec {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * a.x + w1 * b.x + w2 * c.x + w3 * d.x,
    y: w0 * a.y + w1 * b.y + w2 * c.y + w3 * d.y,
  };
}

function directionTo(map: HexMap, i: number, j: number): number {
  for (let d = 0; d < 6; d++) if (map.neighbors[i * 6 + d] === j) return d;
  throw new Error(`tiles ${i} and ${j} are not neighbours`);
}

function unit(v: Vec): Vec {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
}

/** Deterministic pseudo-random number in [0, 1) from two integers. */
function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
