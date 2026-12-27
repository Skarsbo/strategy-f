import { Container, Graphics, Text } from 'pixi.js';
import { hexToPixel, type Point } from '../core/hex';
import { DRY, type HexMap } from '../core/map';
import { hash } from '../core/riverGeometry';
import { GOOD_INDEX, type GoodId } from '../core/people/goods';
import { edgeId } from '../core/people/travel';
import type { Place, TradeState } from '../core/people/trade';

/** What the people mode shows besides farms: the roads, all goods on their way, or one good. */
export type TradeView = 'roads' | 'all' | GoodId;

const DARK = 0x14202f;
/** Path, bridleway, cart road: colour, width on screen (px) and in the land (km), whichever is wider, and from what zoom (px/km) they show. */
const ROADS = [
  { color: 0xe4d2a4, px: 0.9, km: 0.02, from: 6, alpha: 0.75, casing: 0 },
  { color: 0xf0dcae, px: 1.3, km: 0.035, from: 0, alpha: 0.95, casing: 0.9 },
  { color: 0xfff0c8, px: 2.2, km: 0.06, from: 0, alpha: 1, casing: 1.3 },
] as const;
const CASING = 0x4a3620;
/** Boat routes are dotted lines, where this much goes between two places in a year (kg): a little, much. */
const LANE = 0xd5ecff;
const LANE_KG = [5000, 40000] as const;
/** How far roads wander off the tile centres (share of the hex size), before they are evened out. */
const WANDER = 0.9;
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
  private points = new Map<number, Point>();
  private pointsFor: Uint8Array | null = null;

  constructor() {
    this.roads.addChild(this.lines, this.flows);
    this.places.addChild(this.marks);
  }

  /** `view`: null when the map shows something else than the people. */
  draw(trade: TradeState | null, year: number, view: TradeView | null, map: HexMap, size: number, scale: number): void {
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
      this.pointsFor = null;
      return;
    }
    if (this.pointsFor !== trade.road) {
      this.points = smoothPoints(trade, map, size);
      this.pointsFor = trade.road;
    }
    const flows = view !== null && view !== 'roads';
    this.lines.alpha = flows ? 0.45 : 1;
    this.drawRoads(trade, map, size, zoom);
    if (flows) this.drawFlows(trade, view, map, size, zoom);
    this.drawPlaces(trade, flows ? view : null, map, size, zoom, scale);
  }

  private drawRoads(trade: TradeState, map: HexMap, size: number, zoom: number): void {
    const g = this.lines;
    const steps = zoom > 12 ? 5 : zoom > 5 ? 3 : 2;
    const level = (i: number, d: number) => {
      const j = map.neighbors[i * 6 + d]!;
      return j < 0 ? 0 : trade.road[edgeId(i, j, d)]!;
    };
    /** The pieces of road of a level in tile i, each a line of points. */
    const pieces: Point[][][] = [[], [], []];
    for (const [i, p] of this.points) {
      const ends: { l: number; use: number; m: Point }[] = [];
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0) continue;
        const e = edgeId(i, j, d);
        const q = this.points.get(j);
        if (!q) continue;
        const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
        const l = level(i, d);
        if (l > 0) ends.push({ l, use: trade.use[e]!, m });
      }
      if (!ends.length) continue;
      ends.sort((a, b) => b.l - a.l || b.use - a.use);
      const [a, b] = ends;
      if (!b) {
        pieces[a!.l - 1]!.push([a!.m, p]);
        continue;
      }
      // The two main ends join in a curve; the others meet it in the middle.
      const curve = (t: number) => ({ x: (1 - t) ** 2 * a!.m.x + 2 * t * (1 - t) * p.x + t * t * b.m.x, y: (1 - t) ** 2 * a!.m.y + 2 * t * (1 - t) * p.y + t * t * b.m.y });
      const part = (from: number, to: number, n: number) => Array.from({ length: n + 1 }, (_, k) => curve(from + ((to - from) * k) / n));
      if (a!.l === b.l) pieces[b.l - 1]!.push(part(0, 1, 2 * Math.ceil(steps / 2)));
      else {
        pieces[a!.l - 1]!.push(part(0, 0.5, Math.ceil(steps / 2)));
        pieces[b.l - 1]!.push(part(0.5, 1, Math.ceil(steps / 2)));
      }
      const mid = curve(0.5);
      for (const e of ends.slice(2)) pieces[e.l - 1]!.push([e.m, mid]);
    }
    this.drawLanes(trade, map, size, zoom);
    const trace = (list: Point[][]) => {
      for (const line of list) line.forEach((p, k) => (k === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
    };
    // Dark edges under the lighter roads first, then the roads, the smallest first.
    ROADS.forEach((r, k) => {
      if (!r.casing || !pieces[k]!.length) return;
      trace(pieces[k]!);
      g.stroke({ width: Math.max(r.km, r.px / zoom) + (2 * r.casing) / zoom, color: CASING, alpha: 0.75, cap: 'round' });
    });
    ROADS.forEach((r, k) => {
      if (zoom < r.from || !pieces[k]!.length) return;
      trace(pieces[k]!);
      g.stroke({ width: Math.max(r.km, r.px / zoom), color: r.color, alpha: r.alpha, cap: r.alpha === 1 ? 'round' : 'butt' });
    });
  }

  /** A link as a smooth line. */
  private line(tiles: readonly number[], map: HexMap, size: number): Point[] {
    const pts = tiles.map((i) => this.points.get(i) ?? hexToPixel(map.q[i]!, map.r[i]!, size));
    // Even out the corners of the tiles.
    for (let round = 0; round < 3; round++) {
      for (let n = 1; n + 1 < pts.length; n++) {
        pts[n] = { x: (pts[n - 1]!.x + 2 * pts[n]!.x + pts[n + 1]!.x) / 4, y: (pts[n - 1]!.y + 2 * pts[n]!.y + pts[n + 1]!.y) / 4 };
      }
    }
    return pts;
  }

  /** Boat routes: the parts of the links that lie over water. */
  private drawLanes(trade: TradeState, map: HexMap, size: number, zoom: number): void {
    const g = this.lines;
    const sum = (kg: readonly number[]) => kg.reduce((a, b) => a + b, 0);
    for (const busy of [false, true]) {
      let any = false;
      for (const l of trade.links) {
        const kg = sum(l.there) + sum(l.back);
        if (kg < LANE_KG[0] || kg >= LANE_KG[1] !== busy) continue;
        const pts = this.line(l.tiles, map, size);
        for (let n = 0; n + 1 < pts.length; n++) {
          if (map.waterBody[l.tiles[n]!] === DRY && map.waterBody[l.tiles[n + 1]!] === DRY) continue;
          const [a, b] = [pts[n]!, pts[n + 1]!];
          g.moveTo(a.x + 0.25 * (b.x - a.x), a.y + 0.25 * (b.y - a.y)).lineTo(a.x + 0.75 * (b.x - a.x), a.y + 0.75 * (b.y - a.y));
          any = true;
        }
      }
      if (any) g.stroke({ width: (busy ? 1.6 : 0.9) / zoom, color: LANE, alpha: busy ? 0.75 : 0.5 });
    }
  }

  /** What goes along every link, the wider the more. */
  private drawFlows(trade: TradeState, view: GoodId | 'all', map: HexMap, size: number, zoom: number): void {
    const g = this.flows;
    const of = (kg: readonly number[]) => (view === 'all' ? kg.reduce((a, b) => a + b, 0) : kg[GOOD_INDEX[view]]!);
    const loads = trade.links.map((l) => of(l.there) + of(l.back));
    const most = Math.max(1, ...loads);
    trade.links.forEach((l, k) => {
      if (loads[k]! < 0.01 * most) return;
      const pts = this.line(l.tiles, map, size);
      pts.forEach((p, n) => (n === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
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
      const { x, y } = hexToPixel(map.q[p.tile]!, map.r[p.tile]!, size);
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

/** Where the roads pass through each tile on them: tile centres, evened out along the way so they don't follow the grid. */
function smoothPoints(trade: TradeState, map: HexMap, size: number): Map<number, Point> {
  const near = new Map<number, number[]>();
  const add = (i: number, j: number) => {
    const list = near.get(i);
    if (list) list.push(j);
    else near.set(i, [j]);
  };
  for (let i = 0; i < map.count; i++) {
    for (let d = 0; d < 3; d++) {
      const j = map.neighbors[i * 6 + d]!;
      if (j < 0) continue;
      if (trade.road[3 * i + d] === 0) continue;
      add(i, j);
      add(j, i);
    }
  }
  const centre = new Map<number, Point>();
  for (const i of near.keys()) centre.set(i, hexToPixel(map.q[i]!, map.r[i]!, size));
  const fixed = new Set(trade.places.map((p) => p.tile));
  const shore = (i: number) => map.hasNeighbour(i, (j) => (map.waterBody[j] === DRY) !== (map.waterBody[i] === DRY));
  let at = new Map<number, Point>();
  for (const [i, c] of centre) {
    const w = fixed.has(i) ? 0 : WANDER * size;
    at.set(i, { x: c.x + w * (hash(i, 1) - 0.5), y: c.y + w * (hash(i, 2) - 0.5) });
  }
  for (let round = 0; round < 4; round++) {
    const next = new Map<number, Point>();
    for (const [i, js] of near) {
      const c = centre.get(i)!;
      const p = at.get(i)!;
      if (fixed.has(i) || js.length < 2) {
        next.set(i, p);
        continue;
      }
      let x = 0;
      let y = 0;
      for (const j of js) {
        x += at.get(j)!.x / js.length;
        y += at.get(j)!.y / js.length;
      }
      x = p.x + 0.5 * (x - p.x) - c.x;
      y = p.y + 0.5 * (y - p.y) - c.y;
      const far = Math.hypot(x, y);
      const most = size * (shore(i) ? 0.25 : 0.6);
      const k = far > most ? most / far : 1;
      next.set(i, { x: c.x + k * x, y: c.y + k * y });
    }
    at = next;
  }
  return at;
}
