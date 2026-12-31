import { Container, Graphics, Text } from 'pixi.js';
import { hexToPixel, SQRT3 } from '../core/hex';
import type { HexMap } from '../core/map';
import { clamp, smoothstep } from '../core/math';
import { CRAFTS } from '../core/people/crafts';
import type { EmptyFarm, Farm } from '../core/people/farms';
import type { Settler } from '../core/people/person';
import type { GroundGrid } from '../core/people/ground';
import type { Settling } from '../core/people/settling';
import { FlatMesh } from './flatMesh';
import { positionOf } from './roads';

const DARK = 0x14202f;
const LIGHT = 0xfff4dc;
const TRAIL = 0xf2d9a0;
const FARM = 0x3e2413;
/** Farms are plain squares: width in the land (km), but never less or more than this on screen (px). */
const FARM_KM = 0.08;
const FARM_PX = [2.4, 9] as const;
/** Empty farms: the outline of the square where it is at least so wide on screen (px), else a faint square; width of the line as a share of it. */
const OUTLINE_PX = 4.5;
const OUTLINE = 0.2;
const EMPTY_ALPHA = 0.35;
/** Houses in villages and towns are smaller, and stand close. */
const HOUSE_KM = 0.036;
const HOUSE_PX = [1.7, 5] as const;
/** They lie this far to and fro from the middle of their square of ground, as a share of it. */
const SCATTER = 0.8;
/**
 * Zoomed out, the farms of a tile draw together into one round dot in its middle: from the second to
 * the first of these widths of a tile on screen (px). Far out the dot is this share of the tile.
 */
const GATHER_PX = [13, 28] as const;
const DOT_SHARE = 0.4;
/** Farms are redrawn when the zoom has changed by this much; by less while they are drawing together, to look smooth. */
const ZOOM_STEP = 1.2;
const GATHER_STEP = 1.03;
/** People out working near the camp are drawn once a tile is this wide on screen (px); explorers always. */
const WORKERS_FROM_PX = 5;

/**
 * The settlers on the map: the ship, the camp with the number of people in it,
 * and a dot for everybody working or exploring elsewhere. All of it keeps its
 * size on screen, whatever the zoom.
 */
export class PeopleLayer {
  readonly root = new Container();
  private readonly g = new Graphics();
  /** Squares with their corners cut off, more and more as they turn into dots. */
  private readonly farms = new FlatMesh(FARM, 1, 8);
  /** Empty ones, seen from far away and from near. */
  private readonly faint = new FlatMesh(FARM, EMPTY_ALPHA, 8);
  private readonly outlines = new FlatMesh(FARM, 1, 4);
  private farmsDrawn = '';
  private readonly label = new Text({
    text: '',
    resolution: 3,
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 13, fontWeight: '600', fill: 0xffffff, stroke: { color: DARK, width: 4, join: 'round' } },
  });

  constructor() {
    this.label.anchor.set(0.5, 1);
    this.root.addChild(this.faint.mesh, this.outlines.mesh, this.farms.mesh, this.g, this.label);
  }

  /** `scale` = screen pixels per km. */
  draw(settling: Settling | null, map: HexMap, size: number, scale: number): void {
    const { g, label } = this;
    g.clear();
    label.visible = false;
    const farming = settling?.state.farming;
    this.drawFarms(farming?.farms ?? [], farming?.empty ?? [], farming?.trade.grid ?? null, `${farming?.years.length} ${farming?.nextFarm}`, map, size, scale);
    if (!settling || (!settling.state.people.length && !settling.state.camp)) return;
    const { state } = settling;
    const px = 1 / scale;
    const at = (i: number) => hexToPixel(map.q[i]!, map.r[i]!, size);
    const { ship, camp } = state;

    if (ship && !ship.ashore) {
      ship.trail.forEach((i, k) => {
        const p = at(i);
        if (k === 0) g.moveTo(p.x, p.y);
        else g.lineTo(p.x, p.y);
      });
      g.stroke({ width: 2 * px, color: TRAIL, alpha: 0.8, cap: 'round', join: 'round' });
      const p = at(ship.tile);
      drawShip(g, p.x, p.y, px);
      this.caption(p.x, p.y - 11 * px, px, String(state.people.length));
      return;
    }
    if (!camp) return;

    // Where the explorers are heading.
    for (const party of state.parties) {
      if (party.days >= 2 * party.at.at(-1)!) continue;
      const here = state.people.find((p) => p.id === party.members[0])!.tile;
      party.route.slice(0, party.route.indexOf(here) + 1).forEach((i, k) => {
        const p = at(i);
        if (k === 0) g.moveTo(p.x, p.y);
        else g.lineTo(p.x, p.y);
      });
      g.stroke({ width: 1.5 * px, color: TRAIL, alpha: 0.8, cap: 'round', join: 'round' });
    }

    const out = new Map<number, Settler[]>();
    let home = 0;
    for (const p of settling.settlers) {
      if (p.tile === camp.tile) home++;
      else out.set(p.tile, [...(out.get(p.tile) ?? []), p]);
    }
    const workers = size * Math.sqrt(3) * scale >= WORKERS_FROM_PX;
    for (const [tile, people] of out) {
      if (!workers && !people.some((p) => p.task === 'scout')) continue;
      const c = at(tile);
      const n = Math.min(7, people.length);
      for (let k = 0; k < n; k++) {
        const r = n === 1 ? 0 : 4.5 * px;
        const a = (2 * Math.PI * k) / n;
        g.circle(c.x + r * Math.cos(a), c.y + r * Math.sin(a), 2.6 * px)
          .fill(LIGHT)
          .stroke({ width: 1.2 * px, color: DARK });
      }
    }

    const p = at(camp.tile);
    drawCamp(g, p.x, p.y, px, camp.huts >= 1, state.people.length > 0);
    if (state.people.length) this.caption(p.x, p.y - 9 * px, px, String(workers ? home : state.people.length));
  }

  /** Every farm a square, or far out every tile with farms a dot. Only redrawn when something has changed: there can be thousands. */
  private drawFarms(farms: readonly Farm[], empty: readonly EmptyFarm[], grid: GroundGrid | null, version: string, map: HexMap, size: number, scale: number): void {
    const tileKm = size * SQRT3;
    const gathering = tileKm * scale > GATHER_PX[0] / ZOOM_STEP && tileKm * scale < GATHER_PX[1] * ZOOM_STEP;
    const zoomStep = gathering ? GATHER_STEP : ZOOM_STEP;
    const zoom = zoomStep ** Math.round(Math.log(scale) / Math.log(zoomStep));
    const key = `${version} ${farms.length} ${farms[0]?.id} ${farms.at(-1)?.id} ${empty.length} ${empty.at(-1)?.id} ${zoom.toFixed(3)}`;
    if (key === this.farmsDrawn) return;
    this.farmsDrawn = key;
    const w = Math.min(FARM_PX[1] / zoom, Math.max(FARM_KM, Math.min(FARM_PX[0] / zoom, DOT_SHARE * tileKm)));
    // How far the farms are from the middle of the tile: 0 there, 1 where they really lie.
    const out = smoothstep(...GATHER_PX, tileKm * zoom);
    const points: number[] = [];
    const dots = new Set<number>();
    for (const f of farms) {
      // Far out the mark of the place stands for its houses.
      const inTown = f.craft >= 0 && !CRAFTS[f.craft]!.away;
      if (inTown && out < 1) continue;
      if (out === 0) {
        if (dots.has(f.tile)) continue;
        dots.add(f.tile);
      }
      const c = hexToPixel(map.q[f.tile]!, map.r[f.tile]!, size);
      const p = positionOf(f, grid, map, size);
      let [x, y] = [c.x + out * (p.x - c.x), c.y + out * (p.y - c.y)];
      const wide = !inTown ? w : clamp(HOUSE_KM, HOUSE_PX[0] / zoom, HOUSE_PX[1] / zoom);
      const cut = (1 - out) * wide * (1 - Math.SQRT1_2);
      if (inTown && grid) {
        // Not in rows and columns like the squares of the ground.
        x += grid.cellKm * SCATTER * (((f.id * 0.754877666) % 1) - 0.5);
        y += grid.cellKm * SCATTER * (((f.id * 0.569840291) % 1) - 0.5);
      }
      square(points, x, y, wide / 2, cut);
    }
    this.farms.set(points);

    const faint: number[] = [];
    const outlines: number[] = [];
    const h = w / 2;
    for (const f of empty) {
      if (out === 0) {
        if (dots.has(f.tile)) continue;
        dots.add(f.tile);
      }
      const c = hexToPixel(map.q[f.tile]!, map.r[f.tile]!, size);
      const p = positionOf(f, grid, map, size);
      const [x, y] = [c.x + out * (p.x - c.x), c.y + out * (p.y - c.y)];
      if (w * zoom < OUTLINE_PX) {
        square(faint, x, y, h, (1 - out) * w * (1 - Math.SQRT1_2));
        continue;
      }
      const i = h - OUTLINE * w;
      for (const [x0, y0, x1, y1] of [[-h, -h, h, -i], [-h, i, h, h], [-h, -i, -i, i], [i, -i, h, i]] as const) outlines.push(x + x0, y + y0, x + x1, y + y0, x + x1, y + y1, x + x0, y + y1);
    }
    this.faint.set(faint);
    this.outlines.set(outlines);
  }

  private caption(x: number, y: number, px: number, text: string): void {
    const { label } = this;
    if (label.text !== text) label.text = text;
    label.position.set(x, y);
    label.scale.set(px);
    label.visible = true;
  }
}

/** The corners of a square, `h` from its middle to its sides, with so much of the corners cut off. */
function square(to: number[], x: number, y: number, h: number, cut: number): void {
  to.push(x - h + cut, y - h, x + h - cut, y - h, x + h, y - h + cut, x + h, y + h - cut, x + h - cut, y + h, x - h + cut, y + h, x - h, y + h - cut, x - h, y - h + cut);
}

/** A tent, or a hut once they have one; grey if nobody lives there any more. */
function drawCamp(g: Graphics, x: number, y: number, px: number, hut: boolean, lived: boolean): void {
  const at = (dx: number, dy: number) => [x + dx * px, y + dy * px];
  const outline = hut
    ? [...at(-9, -1), ...at(0, -9), ...at(9, -1), ...at(7, -1), ...at(7, 6), ...at(-7, 6), ...at(-7, -1)]
    : [...at(-9, 6), ...at(0, -9), ...at(9, 6)];
  g.poly(outline).fill(lived ? 0xe9b44c : 0x9a9a9a).stroke({ width: 2 * px, color: DARK, join: 'round' });
  g.poly([...at(-2, 6), ...at(-2, 1), ...at(2, 1), ...at(2, 6)]).fill(DARK);
}

/** A ship under a square sail. */
function drawShip(g: Graphics, x: number, y: number, px: number): void {
  const at = (dx: number, dy: number) => [x + dx * px, y + dy * px];
  g.poly([...at(-6, -10), ...at(6, -10), ...at(7, 0), ...at(-7, 0)]).fill(LIGHT).stroke({ width: 1.8 * px, color: DARK, join: 'round' });
  g.poly([...at(-11, 0), ...at(-7, 3), ...at(7, 3), ...at(11, 0), ...at(7, 8), ...at(-7, 8)]).fill(0x9c5a2e).stroke({ width: 1.8 * px, color: DARK, join: 'round' });
}
