import { Container, Graphics, Text } from 'pixi.js';
import { hexToPixel, type Point, SQRT3 } from '../core/hex';
import type { HexMap } from '../core/map';
import type { Farm } from '../core/people/farms';
import { GOOD_INDEX, type GoodId } from '../core/people/goods';
import { type OutpostKind, OUTPOSTS } from '../core/people/outposts';
import type { GroundGrid } from '../core/people/ground';
import type { Link, Place, TradeState } from '../core/people/trade';
import { simplified, trailLines } from '../core/people/trailLines';
import { TRAIL_KINDS, type Trails } from '../core/people/trails';
import { dashes, joined } from './dashes';
import { FlatMesh } from './flatMesh';
import { wayLine } from './lanes';

/** What the people mode shows besides farms: the roads, all goods on their way, or one good. */
export type TradeView = 'roads' | 'all' | GoodId;

const DARK = 0x14202f;
/**
 * Trails by how much they are used (journeys a year, from `use` on): all black and as wide, with longer
 * dashes the more they are used (`dash`: the share of the line that is not gap), and from what zoom
 * (px/km) they show. Faint traces fade in. A paved road, once there are any, is a line without gaps.
 */
const TRAILS = [
  { use: 3, dash: 1 / 6, alpha: 0.35, from: 70 },
  { use: 4, dash: 1 / 6, alpha: 0.55, from: 70 },
  { use: 5, dash: 1 / 6, alpha: 0.75, from: 70 },
  { use: TRAIL_KINDS[0].use, dash: 1 / 6, alpha: 1, from: 60 },
  { use: TRAIL_KINDS[1].use, dash: 2 / 6, alpha: 1, from: 36 },
  { use: 20, dash: 2 / 6, alpha: 1, from: 24 },
  { use: 45, dash: 2 / 6, alpha: 1, from: 14 },
  { use: 90, dash: 2 / 6, alpha: 1, from: 8 },
  { use: TRAIL_KINDS[2].use, dash: 3 / 6, alpha: 1, from: 0 },
  { use: TRAIL_KINDS[3].use, dash: 4 / 6, alpha: 1, from: 0 },
  { use: TRAIL_KINDS[4].use, dash: 5 / 6, alpha: 1, from: 0 },
] as const;
const TRAIL = 0x000000;
/** Width of a trail in the land (km) and on screen (px), whichever is wider; dash and gap together are so many times that. */
const TRAIL_KM = 0.016;
const TRAIL_PX = 1.3;
const PERIOD = 6;
/** Lines may be this far off on screen (px), to have fewer points. */
const OFF_PX = 0.3;
/** Boat routes are dotted lines, where this much goes between two places in a year (kg): a little, much. */
const LANE = 0xd5ecff;
const LANE_KG = [5000, 40000] as const;
/** Ships from abroad: long dashes, on and off (px). */
const SHIP_LANE = 0xffe9b8;
const SHIP_DASH_PX = [7, 5] as const;
/** Summer farms and fishing stations: width (km, and px at least), and from what zoom (px/km) they show. */
const OUTPOST_KM = 0.07;
const OUTPOST_PX = 5;
const OUTPOST_EDGE = 0x3e2413;
const OUTPOST_LOOKS: Record<OutpostKind, { from: number; fill: number }> = { summer: { from: 18, fill: 0xb9e27a }, fishing: { from: 9, fill: 0x9fd4f5 } };
/** Goods on their way; places that sell, buy, or neither. */
const FLOW = 0xffc83d;
const SELLS = 0x58d06a;
const BUYS = 0xff8b5a;
const PLACE = 0xffffff;
/** Names of the biggest places only, until there is room (px/km). */
const NAMES_FROM = 5;
const FIRST_NAMES = 8;
const ZOOM_STEP = 1.2;

/** Roads, boat routes, meeting places and trade. Redrawn only when something has changed or the zoom has, by a step. */
export class RoadLayer {
  readonly roads = new Container();
  readonly places = new Container();
  private readonly lines = new Graphics();
  /** The trails: one mesh for every shade of black. */
  private readonly trails = new Container();
  private readonly shades = new Map<number, FlatMesh>();
  private readonly flows = new Graphics();
  private readonly marks = new Graphics();
  private readonly names = new Map<number, Text>();
  private drawn = '';
  private drawnFor: TradeState | null = null;
  /** The lines of each kind in TRAILS. */
  private trailLines: Float32Array[][] = [];
  private trailsFor: Trails | null = null;
  private wayLines = new Map<Link, Float32Array>();
  private readonly seaLanes = new WeakMap<number[], Float32Array>();

  constructor() {
    for (const { alpha } of TRAILS) {
      if (this.shades.has(alpha)) continue;
      const shade = new FlatMesh(TRAIL, alpha, 4);
      this.shades.set(alpha, shade);
      this.trails.addChild(shade.mesh);
    }
    this.roads.addChild(this.lines, this.trails, this.flows);
    this.places.addChild(this.marks);
  }

  /** `view`: null when the map shows something else than the people. */
  draw(trade: TradeState | null, farms: readonly Farm[], year: number, view: TradeView | null, map: HexMap, size: number, scale: number): void {
    const zoom = ZOOM_STEP ** Math.round(Math.log(scale) / Math.log(ZOOM_STEP));
    const key = `${year} ${view} ${zoom.toFixed(3)}`;
    for (const t of this.names.values()) t.scale.set(1 / scale);
    if (key === this.drawn && trade === this.drawnFor) return;
    this.drawn = key;
    this.drawnFor = trade;
    this.lines.clear();
    this.flows.clear();
    this.marks.clear();
    if (!trade) {
      for (const t of this.names.values()) t.destroy();
      this.names.clear();
      this.trailLines = [];
      for (const shade of this.shades.values()) shade.set([]);
      this.trailsFor = null;
      this.wayLines.clear();
      return;
    }
    if (this.trailsFor !== trade.trails) {
      const all = trade.grid ? trailLines(trade.trails, trade.grid, [...farms.map((f) => f.at), ...trade.places.map((p) => p.at), ...trade.outposts.map((o) => o.at)]) : [];
      this.trailLines = TRAILS.map((c, k) => joined(all.filter((t) => t.use >= c.use && t.use < (TRAILS[k + 1]?.use ?? Infinity)).map((t) => t.points)));
      this.trailsFor = trade.trails;
      this.wayLines.clear();
    }
    const flows = view !== null && view !== 'roads';
    this.lines.alpha = this.trails.alpha = flows ? 0.45 : 1;
    this.drawLanes(trade, map, size, zoom);
    this.drawTrails(zoom);
    if (flows) this.drawFlows(trade, view, map, size, zoom);
    this.drawOutposts(trade, map, size, zoom);
    this.drawPlaces(trade, flows ? view : null, map, size, zoom, scale);
  }

  private drawTrails(zoom: number): void {
    const width = Math.max(TRAIL_KM, TRAIL_PX / zoom);
    for (const [alpha, shade] of this.shades) {
      const lines = TRAILS.flatMap((c, k) =>
        c.alpha !== alpha || zoom < c.from ? [] : this.trailLines[k]!.map((l) => ({ points: simplified(l, OFF_PX / zoom), period: PERIOD * width, share: c.dash })),
      );
      shade.set(dashes(lines, width));
    }
  }

  /** The way of a link as a smooth line. */
  private line(link: Link, grid: GroundGrid, map: HexMap, size: number): Float32Array {
    const known = this.wayLines.get(link);
    if (known) return known;
    const pts = wayLine(link.way, grid, map, size, size * SQRT3);
    this.wayLines.set(link, pts);
    return pts;
  }

  /** Boat routes: the parts of the links that lie over water. */
  private drawLanes(trade: TradeState, map: HexMap, size: number, zoom: number): void {
    const { grid } = trade;
    if (!grid) return;
    const g = this.lines;
    const water = grid.width * grid.height;
    const sum = (kg: readonly number[]) => kg.reduce((a, b) => a + b, 0);
    this.drawSeaLanes(trade, grid, map, size, zoom);
    for (const busy of [false, true]) {
      let any = false;
      for (const l of trade.links) {
        const kg = sum(l.there) + sum(l.back);
        if (kg < LANE_KG[0] || kg >= LANE_KG[1] !== busy) continue;
        const p = this.line(l, grid, map, size);
        for (let n = 0; n + 1 < l.way.length; n++) {
          if (l.way[n]! < water && l.way[n + 1]! < water) continue;
          const [ax, ay, bx, by] = [p[2 * n]!, p[2 * n + 1]!, p[2 * n + 2]!, p[2 * n + 3]!];
          g.moveTo(ax + 0.25 * (bx - ax), ay + 0.25 * (by - ay)).lineTo(ax + 0.75 * (bx - ax), ay + 0.75 * (by - ay));
          any = true;
        }
      }
      if (any) g.stroke({ width: (busy ? 1.6 : 0.9) / zoom, color: LANE, alpha: busy ? 0.75 : 0.5 });
    }
  }

  /** The way of ships from abroad to their harbours: long dashes. */
  private drawSeaLanes(trade: TradeState, grid: GroundGrid, map: HexMap, size: number, zoom: number): void {
    const water = grid.width * grid.height;
    for (const p of trade.places) {
      if (p.lane.length < 2) continue;
      let line = this.seaLanes.get(p.lane);
      if (!line) this.seaLanes.set(p.lane, (line = wayLine(Int32Array.from(p.lane, (i) => water + i), grid, map, size, size * SQRT3)));
      const width = (0.8 + Math.min(1.2, Math.sqrt(p.ships) / 4)) / zoom;
      const [dash, gap] = [SHIP_DASH_PX[0] / zoom, SHIP_DASH_PX[1] / zoom];
      // From the harbour outwards.
      let left = dash;
      let on = true;
      for (let n = line.length / 2 - 1; n > 0; n--) {
        let [x, y] = [line[2 * n]!, line[2 * n + 1]!];
        const [bx, by] = [line[2 * n - 2]!, line[2 * n - 1]!];
        for (let km = Math.hypot(bx - x, by - y); km > 1e-6; km = Math.hypot(bx - x, by - y)) {
          const f = Math.min(1, left / km);
          const [ex, ey] = [x + f * (bx - x), y + f * (by - y)];
          if (on) this.lines.moveTo(x, y).lineTo(ex, ey);
          [x, y] = [ex, ey];
          left -= f * km;
          if (left <= 1e-9) [left, on] = [on ? gap : dash, !on];
        }
      }
      this.lines.stroke({ width, color: SHIP_LANE, alpha: 0.6 });
    }
  }

  /** What goes along every link, the wider the more. */
  private drawFlows(trade: TradeState, view: GoodId | 'all', map: HexMap, size: number, zoom: number): void {
    const { grid } = trade;
    if (!grid) return;
    const g = this.flows;
    const of = (kg: readonly number[]) => (view === 'all' ? kg.reduce((a, b) => a + b, 0) : kg[GOOD_INDEX[view]]!);
    const loads = trade.links.map((l) => of(l.there) + of(l.back));
    const most = Math.max(1, ...loads);
    trade.links.forEach((l, k) => {
      if (loads[k]! < 0.01 * most) return;
      trace(g, simplified(this.line(l, grid, map, size), OFF_PX / zoom));
      g.stroke({ width: (1 + 7 * Math.sqrt(loads[k]! / most)) / zoom, color: FLOW, alpha: 0.75, cap: 'round', join: 'round' });
    });
  }

  /** Summer farms and fishing stations: farms seen from outside only, filled with grass or water. */
  private drawOutposts(trade: TradeState, map: HexMap, size: number, zoom: number): void {
    const g = this.marks;
    const h = Math.max(OUTPOST_KM, OUTPOST_PX / zoom) / 2;
    OUTPOSTS.forEach(({ id }, kind) => {
      const { from, fill } = OUTPOST_LOOKS[id];
      if (zoom < from) return;
      let any = false;
      for (const o of trade.outposts) {
        if (o.kind !== kind || !o.farms) continue;
        const { x, y } = positionOf(o, trade.grid, map, size);
        g.rect(x - h, y - h, 2 * h, 2 * h);
        any = true;
      }
      if (any) g.fill(fill).stroke({ width: 0.5 * h, color: OUTPOST_EDGE });
    });
  }

  private drawPlaces(trade: TradeState, view: GoodId | 'all' | null, map: HexMap, size: number, zoom: number, scale: number): void {
    const g = this.marks;
    const px = 1 / zoom;
    const good = view && view !== 'all' ? GOOD_INDEX[view] : -1;
    const deals = (p: Place) => (good < 0 ? 0 : p.sold[good]! - p.bought[good]!);
    const most = Math.max(1, ...trade.places.map((p) => Math.abs(deals(p))));
    const wanted = new Set<number>();
    const named: { x: number; y: number; half: number }[] = [];
    const biggest = [...trade.places].sort((a, b) => Math.abs(deals(b)) - Math.abs(deals(a)) || b.town - a.town || b.people - a.people);
    biggest.forEach((p, k) => {
      const { x, y } = positionOf(p, trade.grid, map, size);
      const deal = deals(p);
      const color = good < 0 || Math.abs(deal) < 1 ? PLACE : deal > 0 ? SELLS : BUYS;
      // A square for the market place, by the size of the district or of its trade.
      const r = (good < 0 ? (zoom >= NAMES_FROM || k < FIRST_NAMES || p.town > 40 ? 2 : 1) + Math.min(1, Math.sqrt(p.people) / 25) + Math.min(4.5, Math.sqrt(p.town) / 5) : 2 + 6 * Math.sqrt(Math.abs(deal) / most)) * px;
      g.rect(x - r, y - r, 2 * r, 2 * r).fill(color).stroke({ width: 1.3 * px, color: DARK });
      // Names of smaller places give way where they would cover those of bigger ones.
      const half = 3.5 * p.name.length;
      const free = named.every((n) => Math.abs(n.x - x) * scale > n.half + half || Math.abs(n.y - y) * scale > 13);
      if ((k < FIRST_NAMES || zoom >= NAMES_FROM) && free) {
        named.push({ x, y, half });
        wanted.add(p.id);
        let t = this.names.get(p.id);
        if (!t) {
          t = new Text({ text: p.name, resolution: 2, style: { fontFamily: 'system-ui, sans-serif', fontSize: 11, fontWeight: '600', fill: 0xffffff, stroke: { color: DARK, width: 3, join: 'round' } } });
          t.anchor.set(0.5, 1.45);
          this.names.set(p.id, t);
          this.places.addChild(t);
        }
        t.position.set(x, y);
        t.scale.set(1 / scale);
      }
    });
    for (const [id, t] of this.names) {
      if (wanted.has(id)) continue;
      t.destroy();
      this.names.delete(id);
    }
  }
}

function trace(g: Graphics, line: readonly number[]): void {
  g.moveTo(line[0]!, line[1]!);
  for (let k = 2; k < line.length; k += 2) g.lineTo(line[k]!, line[k + 1]!);
}

/** Where a farm or a meeting place lies (km): its spot on the ground, or the middle of its tile. */
export function positionOf(p: { at: number; tile: number }, grid: GroundGrid | null, map: HexMap, size: number): Point {
  if (!grid || p.at < 0) return hexToPixel(map.q[p.tile]!, map.r[p.tile]!, size);
  return { x: grid.x0 + (p.at % grid.width) * grid.cellKm, y: grid.y0 + Math.floor(p.at / grid.width) * grid.cellKm };
}
