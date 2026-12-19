import type { Graphics } from 'pixi.js';
import { firstCrossing, ruggedness, type ShoreEdge } from '../core/coastGeometry';
import { hash, riverCrossing, riverJunction } from '../core/riverGeometry';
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
/** Bends between a river's junction and an edge: one on smooth ground, up to three on rugged. */
const MAX_EXTRA_BENDS = 2;
/** How far bends stray sideways (share of the stretch's length): on smooth and on rugged ground. */
const BEND_SMOOTH = 0.08;
const BEND_RUGGED = 0.18;
/**
 * Rivers meet the shore in a bay rather than on a point: the nearest shore
 * vertex that is at least BAY_MIN deeper inland than its neighbours (share of the
 * tile size) draws the river's end along the shore, all the way once it is BAY_FULL deep.
 */
const BAY_MIN = 0.005;
const BAY_FULL = 0.02;

interface Vec {
  x: number;
  y: number;
}

interface Path {
  /** The line as drawn now (cut at the shore), flat x,y pairs. */
  pts: number[];
  /** The whole line, from edge to edge. */
  raw: number[];
  /** Shore edges (indices into the shores) where the path starts out of a lake or ends in water; -1 if none. */
  startShore: number;
  endShore: number;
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
 * Rivers are cut where they meet the drawn shore (`setShores`).
 *
 * Within a tile a river runs from where it enters (a point on the shared edge)
 * to a junction near the tile centre, then out across the edge towards its
 * downstream tile. Junctions and edge crossings are nudged by a per-tile hash,
 * and each piece is a few straight segments with bends (more, and sharper, on
 * rugged ground), drawn in the same flat style as the shores. Rivers end and
 * start at the drawn shoreline, inside the land tile.
 */
export class Rivers {
  private paths: Path[] = [];
  private drawnScale = 0;
  private flowNow: ArrayLike<number>;

  private readonly layoutMinFlow: number;
  /** Inward (landward) unit normal of each shore edge. */
  private readonly normals: Vec[];

  constructor(map: HexMap, private readonly size: number, tileSizeKm: number, shores: ShoreEdge[] = []) {
    this.layoutMinFlow = Math.max(MIN_STREAM_FLOW, MIN_CATCHMENT_TILES * HexMap.tileAreaM2(tileSizeKm) * 1e-6 * RUNOFF_M3S_PER_KM2);
    this.paths = layout(map, size, tileSizeKm, this.layoutMinFlow, shores);
    this.flowNow = map.flow;
    this.normals = shores.map((e) => {
      const n = e.outer.length;
      const x = (e.base[0]! + e.base[n - 2]! - e.outer[0]! - e.outer[n - 2]!) / 2;
      const y = (e.base[1]! + e.base[n - 1]! - e.outer[1]! - e.outer[n - 1]!) / 2;
      const len = Math.hypot(x, y) || 1;
      return { x: x / len, y: y / len };
    });
  }

  /**
   * Cut the rivers at the shorelines as now drawn (one line per shore edge given
   * to the constructor), ending them in the nearest bay of the shore.
   */
  setShores(lines: number[][]): void {
    const bay = { min: BAY_MIN * this.size, full: BAY_FULL * this.size };
    for (const p of this.paths) {
      let pts = p.raw;
      if (p.startShore >= 0) pts = reversePath(toShore(reversePath(pts), lines[p.startShore]!, this.normals[p.startShore]!, bay));
      if (p.endShore >= 0) pts = toShore(pts, lines[p.endShore]!, this.normals[p.endShore]!, bay);
      p.pts = pts;
    }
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
    const look = (flow: number) => riverStroke(flow, scale, this.layoutMinFlow);
    // Paths are sorted small to large so larger rivers are drawn on top at confluences.
    for (const p of this.paths) {
      const { width, alpha } = look(now[p.tile]!);
      if (alpha < MIN_ALPHA) continue;
      polyline(g, p.pts, 0, p.pts.length / 2);
      g.stroke({ width, color: RIVER_COLOR, alpha, cap: 'round', join: 'round' });
    }
    // Waterfalls: the stretch either side of the drop, in white water.
    for (const p of this.paths) {
      if (!p.fall) continue;
      const { width, alpha } = look(now[p.tile]!);
      if (alpha < MIN_ALPHA) continue;
      const part = p.fall === 'end' ? subPath(p.pts, 1 - FALL_SHARE, 1) : subPath(p.pts, 0, FALL_SHARE);
      polyline(g, part, 0, part.length / 2);
      g.stroke({ width, color: FALL_COLOR, alpha, cap: 'round', join: 'round' });
    }
  }
}

/**
 * Line width (world units) and opacity for a river of this flow at this zoom
 * (screen px per km). Streams down to `minFlow` fade in as the zoom makes their
 * catchment STREAM_SPACING_PX across on screen.
 */
export function riverStroke(flow: number, scale: number, minFlow: number): { width: number; alpha: number } {
  const spacingKm = STREAM_SPACING_PX / scale;
  const visibleFlow = Math.max(minFlow, RUNOFF_M3S_PER_KM2 * spacingKm * spacingKm);
  const fade = smoothstep(visibleFlow * 0.5, visibleFlow * 1.5, flow);
  const px = Math.min(MAX_PX, REF_PX * Math.pow(flow / REF_FLOW, WIDTH_EXPONENT));
  const physicalKm = (WIDTH_M_PER_SQRT_FLOW * Math.sqrt(flow)) / 1000;
  return { width: Math.max(Math.max(1, px) / scale, physicalKm), alpha: fade * Math.min(1, px) };
}

/** Faintest river line worth drawing (opacity). */
export const MIN_RIVER_ALPHA = MIN_ALPHA;
export { RIVER_COLOR, MIN_STREAM_FLOW };

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function polyline(g: Graphics, pts: number[], from: number, to: number): void {
  g.moveTo(pts[2 * from]!, pts[2 * from + 1]!);
  for (let i = from + 1; i < to; i++) g.lineTo(pts[2 * i]!, pts[2 * i + 1]!);
}

function layout(map: HexMap, size: number, tileSizeKm: number, minFlow: number, shores: ShoreEdge[]): Path[] {
  const isRiver = (i: number) => map.waterBody[i] === DRY && map.flow[i]! >= minFlow;
  const shoreline = new Map<number, number>();
  shores.forEach((e, n) => shoreline.set(e.tile * 6 + e.dir, n));
  const dirTo = (i: number, j: number) => {
    for (let d = 0; d < 6; d++) if (map.neighbors[i * 6 + d] === j) return d;
    return -1;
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
  for (let j = 0; j < map.count; j++) {
    if (!isRiver(j)) continue;
    const J = riverJunction(map, j, size);
    const rug = ruggedness(map, j, tileSizeKm);
    for (const i of inflows.get(j) ?? []) {
      const pts = bends(riverCrossing(map, i, j, size), J, rug, i * 7 + 1, j);
      // Out of a lake: from its shore.
      const startShore = map.isWater(i) ? (shoreline.get(j * 6 + dirTo(j, i)) ?? -1) : -1;
      paths.push({ pts, raw: pts, startShore, endShore: -1, tile: i, flow: map.flow[i]!, fall: map.waterfall[i]! > 0 ? 'start' : null });
    }
    const k = map.downstream[j]!;
    if (k < 0) continue;
    const pts = bends(J, riverCrossing(map, j, k, size), rug, j * 7 + 2, j);
    // Into the sea or a lake: to its shore.
    const endShore = map.isWater(k) ? (shoreline.get(j * 6 + dirTo(j, k)) ?? -1) : -1;
    paths.push({ pts, raw: pts, startShore: -1, endShore, tile: j, flow: map.flow[j]!, fall: map.waterfall[j]! > 0 ? 'end' : null });
  }

  paths.sort((a, b) => a.flow - b.flow);
  return paths;
}

/** Straight segments from a to b with a few bends to the side, fixed by `seed`. */
function bends(a: Vec, b: Vec, rug: number, seed: number, tile: number): number[] {
  const n = 1 + Math.round(MAX_EXTRA_BENDS * rug * hash(seed, tile));
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const side = BEND_SMOOTH + (BEND_RUGGED - BEND_SMOOTH) * rug;
  const pts = [a.x, a.y];
  for (let k = 1; k <= n; k++) {
    const t = (k + 0.5 * (hash(seed, 2 * k) - 0.5)) / (n + 1);
    const o = side * (2 * hash(seed, 2 * k + 1) - 1);
    pts.push(a.x + dx * t - dy * o, a.y + dy * t + dx * o);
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

/**
 * Cut a path where it reaches the shore `line` (coming back from its end), then
 * slide its end along the shore into the nearest bay: a vertex deeper inland
 * (along the normal `n`) than its neighbours. Shallow bays draw it only part of
 * the way, so the end moves smoothly as shore detail grows with the zoom.
 */
function toShore(raw: number[], line: number[], n: Vec, bay: { min: number; full: number }): number[] {
  const cut = clipEnd(raw, line);
  if (cut === raw) return raw;
  const m = line.length / 2;
  const cum = [0];
  for (let k = 1; k < m; k++) cum.push(cum[k - 1]! + Math.hypot(line[2 * k]! - line[2 * k - 2]!, line[2 * k + 1]! - line[2 * k - 1]!));
  const cx = cut[cut.length - 2]!;
  const cy = cut[cut.length - 1]!;
  // Where along the shore the cut lies.
  let sCut = 0;
  let bestD = Infinity;
  for (let k = 1; k < m; k++) {
    const [ax, ay, bx, by] = [line[2 * k - 2]!, line[2 * k - 1]!, line[2 * k]!, line[2 * k + 1]!];
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((cx - ax) * (bx - ax) + (cy - ay) * (by - ay)) / len2));
    const d = Math.hypot(ax + (bx - ax) * t - cx, ay + (by - ay) * t - cy);
    if (d < bestD) {
      bestD = d;
      sCut = cum[k - 1]! + (cum[k]! - cum[k - 1]!) * t;
    }
  }
  // The nearest bay along the shore.
  let sBay = sCut;
  let depth = 0;
  let nearest = Infinity;
  for (let k = 1; k < m - 1; k++) {
    const d =
      (line[2 * k]! - (line[2 * k - 2]! + line[2 * k + 2]!) / 2) * n.x + (line[2 * k + 1]! - (line[2 * k - 1]! + line[2 * k + 3]!) / 2) * n.y;
    if (d >= bay.min && Math.abs(cum[k]! - sCut) < nearest) {
      nearest = Math.abs(cum[k]! - sCut);
      sBay = cum[k]!;
      depth = d;
    }
  }
  if (depth <= 0) return cut;
  const w = Math.min(1, (depth - bay.min) / (bay.full - bay.min));
  const end = pointAlong(line, cum, sCut + (sBay - sCut) * w);
  // Drop bends that would make the last segment cross the shore on its way to the new end.
  const kept = cut.slice(0, -2);
  while (kept.length > 2) {
    const t = firstCrossing(kept[kept.length - 2]!, kept[kept.length - 1]!, end[0], end[1], line);
    if (t < 0 || t > 0.999) break;
    kept.length -= 2;
  }
  return [...kept, end[0], end[1]];
}

/** The point at arc length s along a polyline with cumulative lengths `cum`. */
function pointAlong(line: number[], cum: number[], s: number): [number, number] {
  let k = 1;
  while (k < cum.length - 1 && cum[k]! < s) k++;
  const seg = cum[k]! - cum[k - 1]! || 1;
  const t = Math.min(1, Math.max(0, (s - cum[k - 1]!) / seg));
  return [line[2 * k - 2]! + (line[2 * k]! - line[2 * k - 2]!) * t, line[2 * k - 1]! + (line[2 * k + 1]! - line[2 * k - 1]!) * t];
}

/** A path (flat x,y pairs) run the other way. */
function reversePath(pts: number[]): number[] {
  const out: number[] = [];
  for (let k = pts.length - 2; k >= 0; k -= 2) out.push(pts[k]!, pts[k + 1]!);
  return out;
}

/** The part of a path between two shares of its length. */
function subPath(pts: number[], from: number, to: number): number[] {
  const m = pts.length / 2;
  const cum = [0];
  for (let k = 1; k < m; k++) cum.push(cum[k - 1]! + Math.hypot(pts[2 * k]! - pts[2 * k - 2]!, pts[2 * k + 1]! - pts[2 * k - 1]!));
  const total = cum[m - 1]!;
  const at = (s: number): [number, number] => {
    let k = 1;
    while (k < m - 1 && cum[k]! < s) k++;
    const seg = cum[k]! - cum[k - 1]! || 1;
    const t = Math.min(1, Math.max(0, (s - cum[k - 1]!) / seg));
    return [pts[2 * k - 2]! + (pts[2 * k]! - pts[2 * k - 2]!) * t, pts[2 * k - 1]! + (pts[2 * k + 1]! - pts[2 * k - 1]!) * t];
  };
  const a = from * total;
  const b = to * total;
  const out = [...at(a)];
  for (let k = 1; k < m - 1; k++) if (cum[k]! > a && cum[k]! < b) out.push(pts[2 * k]!, pts[2 * k + 1]!);
  out.push(...at(b));
  return out;
}
