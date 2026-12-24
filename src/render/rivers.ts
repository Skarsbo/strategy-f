import type { Graphics } from 'pixi.js';
import { firstCrossing, type ShoreEdge } from '../core/coastGeometry';
import { hash, RiverCourse } from '../core/riverGeometry';
import { hexToPixel } from '../core/hex';
import { DRY, HexMap } from '../core/map';
import { smoothstep } from '../core/math';
import { lerpColor, waterColor } from './palette';

/** Rivers: the colour of shallow sea, darker than the land and running into the water without a seam. */
const RIVER_COLOR = waterColor(0);
/**
 * On ground about as dark as the water rivers would vanish, so there they are
 * drawn darker, and thin streams more opaque: fully so on ground of luminance
 * DARK_GROUND (0–255) or less, not at all from LIGHT_GROUND.
 */
const RIVER_COLOR_ON_DARK = 0x152a45;
const DARK_GROUND = 75;
const LIGHT_GROUND = 110;

/**
 * Symbolic line width on screen (px), from flow alone so lines don't grow when zooming:
 * REF_PX at REF_FLOW, growing as flow^WIDTH_EXPONENT up to MAX_PX. Lines thinner than
 * one pixel are drawn one pixel wide and correspondingly faint.
 */
const REF_FLOW = 15;
const REF_PX = 3.4;
const WIDTH_EXPONENT = 0.5;
const MAX_PX = 6;
/** Opacity of the thinnest streams, at their yearly mean flow. */
const STREAM_ALPHA = 0.5;
const STREAM_ALPHA_ON_DARK = 0.7;
/** Faintest line worth drawing (opacity). */
const MIN_ALPHA = 0.06;
/**
 * Streams are shown down to the size whose catchment is about this many screen
 * pixels across, so the drainage network keeps a similar density on screen at any
 * zoom: zoomed out only rivers, zoomed in brooks too.
 */
const STREAM_SPACING_PX = 18;
/**
 * Streams are shown once streams like them lie about this many screen pixels
 * apart (their catchment's area over its length; see spreadShown).
 */
const STREAM_GAP_PX = 12;
/** Typical runoff per catchment area (m³/s per km², ≈ 630 mm/yr), to turn catchments into flow. */
const RUNOFF_M3S_PER_KM2 = 0.02;
/**
 * Streams need a catchment of at least this much (km²) to be drawn at all, so
 * that even zoomed in only one tile in several has one.
 */
const MIN_CATCHMENT_KM2 = 8;
/** And are never smaller than this (m³/s). */
export const MIN_STREAM_FLOW = 0.05;
/** Physical channel width ≈ 4.5 m × √(flow in m³/s) (downstream hydraulic geometry). */
const WIDTH_M_PER_SQRT_FLOW = 4.5;
/**
 * Waterfalls are marked as on topographic maps (USGS "falls, small"): a short bar
 * across the stream, in the same line. The bar's length is this share of a tile's
 * width, up to FALL_MAX_PX; shorter than FALL_MIN_PX it isn't drawn.
 */
const FALL_SHARE = 0.3;
const FALL_MIN_PX = 5;
const FALL_MAX_PX = 12;
/** Points a stretch's curve is drawn with, start and end included. */
const CURVE_POINTS = 9;
/**
 * Rivers wind where the ground is flat and run straighter down slopes: winding is
 * full where the river falls less than CALM_M_PER_KM and gone above STEEP_M_PER_KM.
 */
const CALM_M_PER_KM = 5;
const STEEP_M_PER_KM = 60;
/**
 * How far a river's direction swings off its course (radians), on steep and on
 * flat ground: one way where it crosses a tile edge, the other way in the middle
 * of the tile, which makes it wind.
 */
const SWING_STEEP = 0.12;
const SWING_FLAT = 1;
/** How strongly a tributary's own direction shows where it joins (share of the main stem's). */
const JOIN_ANGLE = 0.8;
/**
 * Rivers meet the shore in a bay rather than on a point: the nearest shore
 * vertex that is at least BAY_MIN deeper inland than its neighbours (share of the
 * tile size), in full detail. The end stays there at every zoom.
 */
const BAY_MIN = 0.005;
/** Bays further along the shore than this from where the river meets it are not used (share of the hex size). */
const BAY_REACH = 0.6;
/** Sharpest turn a river makes into its bay (radians). */
const MAX_TURN = (75 * Math.PI) / 180;

interface Vec {
  x: number;
  y: number;
}

/** Where a river end meets the shore in full detail (its bay), and how many raw points it keeps. */
interface Mouth {
  x: number;
  y: number;
  keep: number;
}

/** Where a stretch meets the shore: out of a lake at its start, or into water at its end. */
interface ShoreEnd {
  /** The shore edge (index into the shores). */
  edge: number;
  atStart: boolean;
  /** Where it meets the shore in full detail; fixed at every zoom. Null if it never reaches it. */
  mouth: Mouth | null;
}

interface Path {
  /** The line as drawn now (cut at the shore), flat x,y pairs. */
  pts: number[];
  /** The whole line, from edge to edge (run on past the edge into the water at a shore end). */
  raw: number[];
  shore: ShoreEnd | null;
  /** Tile whose outflow this stretch carries. */
  tile: number;
  /** The tile it lies in. */
  on: number;
  /** How dark the ground there is (0–1): the darker, the darker the river. */
  dark: number;
  /** Its yearly mean flow (m³/s), for drawing order. */
  flow: number;
  /** Its catchment's area over the length of its longest stream (km): roughly how far apart streams like it lie. */
  spreadKm: number;
  /** Whether the river drops over a waterfall along this stretch. */
  fall: boolean;
}

/**
 * River geometry for one map, laid out once and stroked again whenever the zoom
 * changes enough: lines keep a symbolic width in screen pixels, unless the river's
 * physical width is wider on screen.
 *
 * Every dry tile whose outflow is at least `minFlow` (m³/s) carries a river; smaller
 * streams, down to a catchment of MIN_CATCHMENT_KM2, are laid out too and fade in as the zoom
 * makes them legible.
 * Rivers are cut where they meet the drawn shore (`setShores`).
 *
 * Within a tile a river runs from where it enters (a point on the shared edge)
 * to the tile's junction, then out across the edge towards its downstream tile
 * (see RiverCourse). Each piece is a smooth curve that carries on into the next,
 * winding on flat ground and nearly straight on slopes; tributaries bend
 * downstream as they join. Rivers end and start at the drawn shoreline, inside
 * the land tile.
 */
export class Rivers {
  private paths: Path[] = [];
  private drawnScale = 0;
  private flowNow: ArrayLike<number>;

  constructor(
    map: HexMap,
    size: number,
    private readonly tileSizeKm: number,
    private readonly shores: ShoreEdge[] = [],
  ) {
    this.paths = layout(map, size, tileSizeKm, MIN_STREAM_FLOW, shores);
    this.flowNow = map.flow;
  }

  /**
   * Cut the rivers at the shorelines as now drawn (one line per shore edge given
   * to the constructor). Each river keeps its course and its mouth from full
   * detail; while the shore is drawn further out, a short stub reaches it.
   */
  setShores(lines: number[][]): void {
    for (const p of this.paths) {
      const e = p.shore;
      if (!e) continue;
      const seaward = e.atStart ? reversePath(p.raw) : p.raw;
      const cut = toShore(seaward, lines[e.edge]!, this.shores[e.edge]!.normal, e.mouth);
      p.pts = e.atStart ? reversePath(cut) : cut;
    }
  }

  /** Where the drawn rivers meet the shore now, with their fixed mouths. */
  shoreEnds(): { edge: number; x: number; y: number; mouth: Mouth | null }[] {
    return this.paths.flatMap((p) => {
      if (!p.shore) return [];
      const k = p.shore.atStart ? 0 : p.pts.length - 2;
      return [{ edge: p.shore.edge, x: p.pts[k]!, y: p.pts[k + 1]!, mouth: p.shore.mouth }];
    });
  }

  /** Widths follow this flow (m³/s per tile) from the next draw on; the yearly mean until set. */
  setFlow(flow: ArrayLike<number>): void {
    this.flowNow = flow;
    this.drawnScale = 0;
  }

  /** Rivers stand out from ground of this luminance (0–255, by tile) from the next draw on. */
  setGround(luminance: (tile: number) => number): void {
    for (const p of this.paths) p.dark = 1 - smoothstep(DARK_GROUND, LIGHT_GROUND, luminance(p.on));
    this.drawnScale = 0;
  }

  /** Restroke if `scale` (screen px per km) differs noticeably from the last draw, or always with `force`. */
  draw(g: Graphics, scale: number, force = false): void {
    if (!force && !rescaled(scale, this.drawnScale)) return;
    this.drawnScale = scale;
    const now = this.flowNow;
    g.clear();
    const bar = Math.min(FALL_MAX_PX, FALL_SHARE * this.tileSizeKm * scale);
    const half = bar / 2 / scale;
    // Paths are sorted small to large so larger rivers are drawn on top at confluences.
    for (const p of this.paths) {
      const shown = spreadShown(p.spreadKm, scale);
      if (shown < MIN_ALPHA) continue;
      const color = lerpColor(RIVER_COLOR, RIVER_COLOR_ON_DARK, p.dark);
      // Streams too thin for a pixel keep some opacity, less as they dry up or freeze.
      const floor = (STREAM_ALPHA + (STREAM_ALPHA_ON_DARK - STREAM_ALPHA) * p.dark) * Math.min(1, now[p.tile]! / p.flow);
      strokeRiver(g, p.pts, now[p.tile]!, scale, shown, floor, color);
      if (!p.fall || bar < FALL_MIN_PX) continue;
      // Waterfall: a bar across the stream, halfway along the stretch so it stays clear of the grid line at the tile edge.
      const m = 2 * (p.raw.length >> 2);
      const d = direction({ x: p.raw[m - 2]!, y: p.raw[m - 1]! }, { x: p.raw[m + 2]!, y: p.raw[m + 3]! });
      const x = p.raw[m]!;
      const y = p.raw[m + 1]!;
      strokeRiver(g, [x - d.y * half, y + d.x * half, x + d.y * half, y - d.x * half], now[p.tile]!, scale, shown, floor, color, 'butt');
    }
  }
}

/** Whether the zoom (screen px per km) moved far enough from the last stroke's (0 if none) to stroke again. */
export function rescaled(scale: number, drawnScale: number): boolean {
  return drawnScale <= 0 || Math.abs(Math.log(scale / drawnScale)) >= 0.04;
}

/**
 * Stroke a polyline (flat x,y pairs) as a river of this flow at this zoom, unless
 * too faint to see. `shown` (0–1) fades it in as the zoom makes it legible.
 */
export function strokeRiver(g: Graphics, pts: number[], flow: number, scale: number, shown: number, minAlpha = 0, color = RIVER_COLOR, cap: 'round' | 'butt' = 'round'): void {
  const { width, alpha } = riverStroke(flow, scale, shown, minAlpha);
  if (alpha < MIN_ALPHA) return;
  g.moveTo(pts[0]!, pts[1]!);
  for (let k = 2; k < pts.length; k += 2) g.lineTo(pts[k]!, pts[k + 1]!);
  g.stroke({ width, color, alpha, cap, join: 'round' });
}

/**
 * Line width (world units) and opacity for a river of this flow at this zoom
 * (screen px per km), faded by `shown`. Lines under a pixel are drawn a pixel
 * wide and correspondingly faint, but no fainter than `minAlpha`.
 */
export function riverStroke(flow: number, scale: number, shown: number, minAlpha = 0): { width: number; alpha: number } {
  const px = Math.min(MAX_PX, REF_PX * Math.pow(flow / REF_FLOW, WIDTH_EXPONENT));
  const physicalKm = (WIDTH_M_PER_SQRT_FLOW * Math.sqrt(flow)) / 1000;
  return { width: Math.max(Math.max(1, px) / scale, physicalKm), alpha: shown * Math.max(minAlpha, Math.min(1, px)) };
}

/**
 * How far (0–1) a stream of this flow is faded in at this zoom, judged by flow
 * alone: streams down to `minFlow` come in as their catchment (at a typical
 * runoff) grows to STREAM_SPACING_PX across on screen.
 */
export function flowShown(flow: number, scale: number, minFlow: number): number {
  const spacingKm = STREAM_SPACING_PX / scale;
  const visibleFlow = Math.max(minFlow, RUNOFF_M3S_PER_KM2 * spacingKm * spacingKm);
  return smoothstep(visibleFlow * 0.5, visibleFlow * 1.5, flow);
}

/**
 * How far (0–1) a stretch is faded in at this zoom, from the shape of its
 * catchment: its area over the length of its longest stream is how far apart
 * streams like it lie, so it comes in once that is STREAM_GAP_PX on screen. Long narrow catchments (parallel brooks down an even slope) need more
 * zoom than their area alone suggests, so they don't hatch the map.
 */
function spreadShown(spreadKm: number, scale: number): number {
  return smoothstep(0.7, 1.3, (spreadKm * scale) / STREAM_GAP_PX);
}

/** For each tile: its catchment's area (km²), and that over the length of the longest flow path through it (km). */
function catchments(map: HexMap, tileSizeKm: number): { areaKm2: Float32Array; spreadKm: Float32Array } {
  const n = map.count;
  const areaKm2 = new Float32Array(n);
  const lengthKm = new Float32Array(n);
  // Sources first: tiles once everything flowing into them is counted.
  const pending = new Int32Array(n);
  for (let i = 0; i < n; i++) if (map.downstream[i]! >= 0) pending[map.downstream[i]!]++;
  const queue: number[] = [];
  for (let i = 0; i < n; i++) if (pending[i] === 0) queue.push(i);
  const tileKm2 = HexMap.tileAreaM2(tileSizeKm) / 1e6;
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!;
    areaKm2[i] = areaKm2[i]! + tileKm2;
    lengthKm[i] = lengthKm[i]! + tileSizeKm;
    const j = map.downstream[i]!;
    if (j < 0) continue;
    areaKm2[j] = areaKm2[j]! + areaKm2[i]!;
    lengthKm[j] = Math.max(lengthKm[j]!, lengthKm[i]!);
    if (--pending[j] === 0) queue.push(j);
  }
  const spreadKm = new Float32Array(n);
  for (let i = 0; i < n; i++) spreadKm[i] = areaKm2[i]! / lengthKm[i]!;
  return { areaKm2, spreadKm };
}

function layout(map: HexMap, size: number, tileSizeKm: number, minFlow: number, shores: ShoreEdge[]): Path[] {
  const { areaKm2, spreadKm: spread } = catchments(map, tileSizeKm);
  const big = (i: number) => map.flow[i]! >= minFlow && areaKm2[i]! >= MIN_CATCHMENT_KM2;
  const isRiver = (i: number) => map.waterBody[i] === DRY && big(i);
  const shoreline = new Map<number, number>();
  shores.forEach((e, n) => shoreline.set(e.tile * 6 + e.dir, n));

  // Upstream river tiles (dry or lake) feeding each tile; the largest is the main stem.
  const inflows = new Map<number, number[]>();
  for (let i = 0; i < map.count; i++) {
    const j = map.downstream[i]!;
    if (j < 0 || !big(i) || !isRiver(j)) continue;
    let list = inflows.get(j);
    if (!list) inflows.set(j, (list = []));
    list.push(i);
  }

  const course = new RiverCourse(map, size);
  /** How far the river swings in the tile it leaves (radians): the flatter its fall, the more, varied a little by `seed`. */
  const swing = (i: number, seed: number) => {
    const j = map.downstream[i]!;
    if (j < 0) return 0;
    const fall = (map.surface(i) - map.surface(j)) / tileSizeKm;
    const calm = 1 - smoothstep(CALM_M_PER_KM, STEEP_M_PER_KM, fall);
    return (SWING_STEEP + (SWING_FLAT - SWING_STEEP) * calm) * (0.4 + 0.6 * hash(i, seed));
  };
  /** Direction of flow across the edge from i to its downstream tile j; square to the edge at a shore, so the river meets it. */
  const across = (i: number, j: number) =>
    map.isWater(i) || map.isWater(j)
      ? direction(hexToPixel(map.q[i]!, map.r[i]!, size), hexToPixel(map.q[j]!, map.r[j]!, size))
      : turned(direction(course.junction(i), course.junction(j)), swing(i, 3));

  const paths: Path[] = [];
  for (let j = 0; j < map.count; j++) {
    if (!isRiver(j)) continue;
    const k = map.downstream[j]!;
    const J = course.junction(j);
    // Rivers leaving the map end at their last junction.
    const out = k >= 0 ? course.crossing(j, k) : J;
    const main = course.main[j]!;
    // The main stem runs straight on through the junction.
    const through = turned(direction(main >= 0 ? course.crossing(main, j) : J, out), -swing(j, 4));
    for (const i of inflows.get(j) ?? []) {
      const X = course.crossing(i, j);
      const own = direction(X, J);
      const join = i === main ? through : direction({ x: 0, y: 0 }, { x: through.x + JOIN_ANGLE * own.x, y: through.y + JOIN_ANGLE * own.y });
      const pts = curve(X, across(i, j), J, join);
      // Out of a lake: from its shore.
      const edge = map.isWater(i) ? (shoreline.get(j * 6 + map.directionTo(j, i)) ?? -1) : -1;
      paths.push({ ...meetShore(pts, edge, true), tile: i, on: j, dark: 0, flow: map.flow[i]!, spreadKm: spread[i]!, fall: false });
    }
    if (k < 0) continue;
    const pts = curve(J, through, out, across(j, k));
    // Into the sea or a lake: to its shore.
    const edge = map.isWater(k) ? (shoreline.get(j * 6 + map.directionTo(j, k)) ?? -1) : -1;
    paths.push({ ...meetShore(pts, edge, false), tile: j, on: j, dark: 0, flow: map.flow[j]!, spreadKm: spread[j]!, fall: map.waterfall[j]! > 0 });
  }

  paths.sort((a, b) => a.flow - b.flow);
  return paths;

  /**
   * A stretch's line, and where it meets shore edge `edge` (if ≥ 0) at its start
   * or end: run on into the water, with its mouth placed once on the shore in
   * full detail, so its course doesn't change with the zoom.
   */
  function meetShore(pts: number[], edge: number, atStart: boolean): Pick<Path, 'pts' | 'raw' | 'shore'> {
    if (edge < 0) return { pts, raw: pts, shore: null };
    const seaward = reach(atStart ? reversePath(pts) : pts, size);
    const { path, mouth } = placeMouth(seaward, shores[edge]!, BAY_MIN * size, size);
    const raw = atStart ? reversePath(path) : path;
    return { pts: raw, raw, shore: { edge, atStart, mouth } };
  }
}

/** How far a river reaching the water runs on past the tile edge, to meet a shore that cuts into the water tile (share of the hex size). */
const PAST_EDGE = 0.35;

/** A path run on straight past its end, into the water tile. */
function reach(pts: number[], size: number): number[] {
  const n = pts.length;
  const dx = pts[n - 2]! - pts[n - 4]!;
  const dy = pts[n - 1]! - pts[n - 3]!;
  const len = Math.hypot(dx, dy) || 1;
  return [...pts, pts[n - 2]! + (dx / len) * PAST_EDGE * size, pts[n - 1]! + (dy / len) * PAST_EDGE * size];
}

/** Unit vector from a to b (or any, if they coincide). */
function direction(a: Vec, b: Vec): Vec {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return len > 0 ? { x: (b.x - a.x) / len, y: (b.y - a.y) / len } : { x: 1, y: 0 };
}

/** A direction turned by an angle (radians). */
function turned(d: Vec, angle: number): Vec {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: d.x * c - d.y * s, y: d.x * s + d.y * c };
}

/**
 * A smooth curve from a to b (cubic Hermite), leaving along `ta` and arriving
 * along `tb` (unit vectors), so stretches carry on into each other.
 */
function curve(a: Vec, ta: Vec, b: Vec, tb: Vec): number[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const pts = [a.x, a.y];
  for (let k = 1; k < CURVE_POINTS - 1; k++) {
    const t = k / (CURVE_POINTS - 1);
    const t2 = t * t;
    const t3 = t2 * t;
    const ha = 2 * t3 - 3 * t2 + 1;
    const hb = 3 * t2 - 2 * t3;
    const da = (t3 - 2 * t2 + t) * len;
    const db = (t3 - t2) * len;
    pts.push(ha * a.x + hb * b.x + da * ta.x + db * tb.x, ha * a.y + hb * b.y + da * ta.y + db * tb.y);
  }
  pts.push(b.x, b.y);
  return pts;
}

/** Cut a path (flat x,y pairs) where it first reaches `line` coming back from its end. */
function clipEnd(pts: number[], line: number[]): number[] {
  for (let m = pts.length / 2 - 1; m > 0; m--) {
    const ex = pts[2 * m]!;
    const ey = pts[2 * m + 1]!;
    const px = pts[2 * m - 2]!;
    const py = pts[2 * m - 1]!;
    const t = firstCrossing(ex, ey, px, py, line);
    if (t >= 0) return [...pts.slice(0, 2 * m), ex + (px - ex) * t, ey + (py - ey) * t];
  }
  return pts;
}

/** Cumulative lengths along a polyline (flat x,y pairs). */
function lengths(line: number[]): number[] {
  const cum = [0];
  for (let k = 1; k < line.length / 2; k++) cum.push(cum[k - 1]! + Math.hypot(line[2 * k]! - line[2 * k - 2]!, line[2 * k + 1]! - line[2 * k - 1]!));
  return cum;
}

/** Arc length along a polyline of the point on it nearest (x, y). */
function along(line: number[], cum: number[], x: number, y: number): number {
  let s = 0;
  let best = Infinity;
  for (let k = 1; k < cum.length; k++) {
    const [ax, ay, bx, by] = [line[2 * k - 2]!, line[2 * k - 1]!, line[2 * k]!, line[2 * k + 1]!];
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2));
    const d = Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y);
    if (d < best) {
      best = d;
      s = cum[k - 1]! + (cum[k]! - cum[k - 1]!) * t;
    }
  }
  return s;
}

/** The point on a polyline nearest (x, y). */
function nearestOn(line: number[], x: number, y: number): [number, number] {
  let out: [number, number] = [line[0]!, line[1]!];
  let best = Infinity;
  for (let k = 2; k < line.length; k += 2) {
    const [ax, ay, bx, by] = [line[k - 2]!, line[k - 1]!, line[k]!, line[k + 1]!];
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2));
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    if (Math.hypot(px - x, py - y) < best) {
      best = Math.hypot(px - x, py - y);
      out = [px, py];
    }
  }
  return out;
}

/** How far shore vertex k lies inland (along `n`) of the midpoint of its neighbours. */
function bayDepth(line: number[], k: number, n: Vec): number {
  return (line[2 * k]! - (line[2 * k - 2]! + line[2 * k + 2]!) / 2) * n.x + (line[2 * k + 1]! - (line[2 * k - 1]! + line[2 * k + 3]!) / 2) * n.y;
}

/**
 * Where a river meets the shore `line` in full detail: the vertex nearest along
 * the shore to where the path crosses it that lies at least `min` deeper inland
 * than its neighbours (a bay), or the crossing itself if there is none; and how
 * many of the path's points to keep so its last segment reaches it without
 * crossing the shore. The path is bent towards its bay if it can be without
 * crossing the shore; otherwise its last points are dropped until it reaches it.
 */
function placeMouth(raw: number[], shore: ShoreEdge, min: number, size: number): { path: number[]; mouth: Mouth | null } {
  const line = shore.inner;
  const n = shore.normal;
  const cut = clipEnd(raw, line);
  if (cut === raw) return { path: raw, mouth: null };
  const x = cut[cut.length - 2]!;
  const y = cut[cut.length - 1]!;
  const cum = lengths(line);
  const sCut = along(line, cum, x, y);
  let vertex = -1;
  let nearest = Infinity;
  for (let k = 1; k < cum.length - 1; k++) {
    if (bayDepth(line, k, n) >= min && Math.abs(cum[k]! - sCut) < Math.min(nearest, BAY_REACH * size)) {
      nearest = Math.abs(cum[k]! - sCut);
      vertex = k;
    }
  }
  if (vertex < 0) return { path: raw, mouth: { x, y, keep: cut.length / 2 - 1 } };
  const ex = line[2 * vertex]!;
  const ey = line[2 * vertex + 1]!;
  let keep = cut.length / 2 - 1;
  const bent = bendTo(cut, ex, ey);
  if (!crossesBeforeEnd(bent, line)) return { path: bent, mouth: { x: ex, y: ey, keep } };
  // Drop points the river would have to come back from: past the tile edge, behind a sharp turn, or across the shore.
  const depth = (k: number) => (raw[2 * k]! - shore.outer[0]!) * n.x + (raw[2 * k + 1]! - shore.outer[1]!) * n.y;
  while (keep > 1) {
    const bx = raw[2 * keep - 2]!;
    const by = raw[2 * keep - 1]!;
    const t = firstCrossing(bx, by, ex, ey, line);
    const crosses = t >= 0 && t <= 0.999;
    let sharp = false;
    if (keep >= 2) {
      const ux = bx - raw[2 * keep - 4]!;
      const uy = by - raw[2 * keep - 3]!;
      const vx = ex - bx;
      const vy = ey - by;
      sharp = ux * vx + uy * vy < Math.cos(MAX_TURN) * Math.hypot(ux, uy) * Math.hypot(vx, vy);
    }
    if (!crosses && !sharp && depth(keep - 1) > 0.02 * size) break;
    keep--;
  }
  return { path: raw, mouth: { x: ex, y: ey, keep } };
}

/** A path with its end moved to (x, y), the rest following smoothly, less and less back to its start. */
function bendTo(pts: number[], x: number, y: number): number[] {
  const cum = lengths(pts);
  const total = cum[cum.length - 1]! || 1;
  const dx = x - pts[pts.length - 2]!;
  const dy = y - pts[pts.length - 1]!;
  return pts.map((v, k) => v + (k % 2 === 0 ? dx : dy) * smoothstep(0, 1, cum[k >> 1]! / total));
}

/** Whether a path ending on `line` also meets it before its end. */
function crossesBeforeEnd(pts: number[], line: number[]): boolean {
  for (let k = 2; k < pts.length; k += 2) {
    const t = firstCrossing(pts[k - 2]!, pts[k - 1]!, pts[k]!, pts[k + 1]!, line);
    if (t >= 0 && (k < pts.length - 2 || t < 0.999)) return true;
  }
  return false;
}

/** How far a stub from a mouth may reach seawards to the drawn shore (share of the path's length scale). */
const STUB_REACH = 2;

/**
 * The path as drawn with the shore `line` as now drawn: its course to the mouth
 * fixed from full detail; then, while the shore lies further out, a stub
 * straight out to it (along −n), so the river still meets the water. If the
 * shore now lies inland of the mouth the path is cut where it crosses it.
 */
function toShore(raw: number[], line: number[], n: Vec, mouth: Mouth | null): number[] {
  if (!mouth) return clipEnd(raw, line);
  const path = [...raw.slice(0, 2 * mouth.keep), mouth.x, mouth.y];
  const cut = clipEnd(path, line);
  if (cut !== path && Math.hypot(cut[cut.length - 2]! - mouth.x, cut[cut.length - 1]! - mouth.y) > 1e-9) return cut;
  // Reach seawards to the shore.
  const reach = STUB_REACH * Math.hypot(line[0]! - line[line.length - 2]!, line[1]! - line[line.length - 1]!);
  const t = firstCrossing(mouth.x, mouth.y, mouth.x - n.x * reach, mouth.y - n.y * reach, line);
  if (t > 1e-6) path.push(mouth.x - n.x * reach * t, mouth.y - n.y * reach * t);
  else if (t < 0) path.push(...nearestOn(line, mouth.x, mouth.y));
  return path;
}

/** A path (flat x,y pairs) run the other way. */
function reversePath(pts: number[]): number[] {
  const out: number[] = [];
  for (let k = pts.length - 2; k >= 0; k -= 2) out.push(pts[k]!, pts[k + 1]!);
  return out;
}
