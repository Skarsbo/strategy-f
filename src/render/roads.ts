import { Container, Graphics, Text } from 'pixi.js';
import { hexToPixel, type Point } from '../core/hex';
import type { HexMap } from '../core/map';
import type { Farm } from '../core/people/farms';
import { GOOD_INDEX, type GoodId } from '../core/people/goods';
import type { GroundGrid } from '../core/people/ground';
import type { Link, Place, TradeState } from '../core/people/trade';
import { simplified, type TrailLine, trailLines } from '../core/people/trailLines';
import type { Trails } from '../core/people/trails';

/** What the people mode shows besides farms: the roads, all goods on their way, or one good. */
export type TradeView = 'roads' | 'all' | GoodId;

const DARK = 0x14202f;
/**
 * Trails by how much they are used (journeys a year, from `use` on): colour, width on screen (px)
 * and in the land (km), whichever is wider, and from what zoom (px/km) they show. The last two are
 * bridleways and cart roads.
 */
const TRAILS = [
  { use: 3, color: 0xdcc898, px: 0.8, km: 0.01, from: 26, alpha: 0.55, casing: 0 },
  { use: 10, color: 0xe4d2a4, px: 0.9, km: 0.014, from: 9, alpha: 0.75, casing: 0 },
  { use: 45, color: 0xeadab0, px: 1.1, km: 0.02, from: 4.5, alpha: 0.9, casing: 0 },
  { use: 150, color: 0xf0dcae, px: 1.5, km: 0.028, from: 0, alpha: 1, casing: 0.9 },
  { use: 600, color: 0xfff0c8, px: 2.4, km: 0.045, from: 0, alpha: 1, casing: 1.3 },
] as const;
/** Lines may be this far off on screen (px), to have fewer points. */
const OFF_PX = 0.3;
const CASING = 0x4a3620;
/** Boat routes are dotted lines, where this much goes between two places in a year (kg): a little, much. */
const LANE = 0xd5ecff;
const LANE_KG = [5000, 40000] as const;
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
  private readonly flows = new Graphics();
  private readonly marks = new Graphics();
  private readonly names = new Map<number, Text>();
  private drawn = '';
  private drawnFor: TradeState | null = null;
  private trails: TrailLine[] = [];
  private trailsFor: Trails | null = null;
  private wayLines = new Map<Link, Float32Array>();

  constructor() {
    this.roads.addChild(this.lines, this.flows);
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
      this.trails = [];
      this.trailsFor = null;
      this.wayLines.clear();
      return;
    }
    if (this.trailsFor !== trade.trails) {
      this.trails = trade.grid ? trailLines(trade.trails, trade.grid, [...farms.map((f) => f.at), ...trade.places.map((p) => p.at)]) : [];
      this.trailsFor = trade.trails;
      this.wayLines.clear();
    }
    const flows = view !== null && view !== 'roads';
    this.lines.alpha = flows ? 0.45 : 1;
    this.drawRoads(trade, map, size, zoom);
    if (flows) this.drawFlows(trade, view, map, size, zoom);
    this.drawPlaces(trade, flows ? view : null, map, size, zoom, scale);
  }

  private drawRoads(trade: TradeState, map: HexMap, size: number, zoom: number): void {
    const g = this.lines;
    this.drawLanes(trade, map, size, zoom);
    const lines = TRAILS.map((c, k) => (zoom < c.from ? [] : this.trails.filter((t) => t.use >= c.use && t.use < (TRAILS[k + 1]?.use ?? Infinity)).map((t) => simplified(t.points, OFF_PX / zoom))));
    // Dark edges under the lighter roads first, then the roads, the smallest first.
    TRAILS.forEach((c, k) => {
      if (!c.casing || !lines[k]!.length) return;
      lines[k]!.forEach((l) => trace(g, l));
      g.stroke({ width: Math.max(c.km, c.px / zoom) + (2 * c.casing) / zoom, color: CASING, alpha: 0.75, cap: 'round', join: 'round' });
    });
    TRAILS.forEach((c, k) => {
      if (!lines[k]!.length) return;
      lines[k]!.forEach((l) => trace(g, l));
      g.stroke({ width: Math.max(c.km, c.px / zoom), color: c.color, alpha: c.alpha, cap: c.alpha === 1 ? 'round' : 'butt', join: 'round' });
    });
  }

  /** The way of a link as a smooth line. */
  private line(link: Link, grid: GroundGrid, map: HexMap, size: number): Float32Array {
    const known = this.wayLines.get(link);
    if (known) return known;
    const water = grid.width * grid.height;
    const pts = Float32Array.from(
      Array.from(link.way).flatMap((id) => {
        if (id < water) return [grid.x0 + (id % grid.width) * grid.cellKm, grid.y0 + Math.floor(id / grid.width) * grid.cellKm];
        const p = hexToPixel(map.q[id - water]!, map.r[id - water]!, size);
        return [p.x, p.y];
      }),
    );
    // Even out the corners of the squares and tiles.
    for (let round = 0; round < 4; round++) for (let n = 2; n + 2 < pts.length; n++) pts[n] = (pts[n - 2]! + 2 * pts[n]! + pts[n + 2]!) / 4;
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

  private drawPlaces(trade: TradeState, view: GoodId | 'all' | null, map: HexMap, size: number, zoom: number, scale: number): void {
    const g = this.marks;
    const px = 1 / zoom;
    const good = view && view !== 'all' ? GOOD_INDEX[view] : -1;
    const deals = (p: Place) => (good < 0 ? 0 : p.sold[good]! - p.bought[good]!);
    const most = Math.max(1, ...trade.places.map((p) => Math.abs(deals(p))));
    const wanted = new Set<number>();
    const named: { x: number; y: number; half: number }[] = [];
    const biggest = [...trade.places].sort((a, b) => Math.abs(deals(b)) - Math.abs(deals(a)) || b.people - a.people);
    biggest.forEach((p, k) => {
      const { x, y } = positionOf(p, trade.grid, map, size);
      const deal = deals(p);
      const color = good < 0 || Math.abs(deal) < 1 ? PLACE : deal > 0 ? SELLS : BUYS;
      // A square for the market place, by the size of the district or of its trade.
      const r = (good < 0 ? (zoom >= NAMES_FROM || k < FIRST_NAMES ? 2 : 1) + Math.min(2.5, Math.sqrt(p.people) / 10) : 2 + 6 * Math.sqrt(Math.abs(deal) / most)) * px;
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
