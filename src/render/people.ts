import { Container, Graphics, Text } from 'pixi.js';
import { hexToPixel } from '../core/hex';
import type { HexMap } from '../core/map';
import type { Person } from '../core/people/person';
import type { Settling } from '../core/people/settling';

const DARK = 0x14202f;
const LIGHT = 0xfff4dc;
const TRAIL = 0xf2d9a0;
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
  private readonly label = new Text({
    text: '',
    resolution: 3,
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 13, fontWeight: '600', fill: 0xffffff, stroke: { color: DARK, width: 4, join: 'round' } },
  });

  constructor() {
    this.label.anchor.set(0.5, 1);
    this.root.addChild(this.g, this.label);
  }

  /** `scale` = screen pixels per km. */
  draw(settling: Settling | null, map: HexMap, size: number, scale: number): void {
    const { g, label } = this;
    g.clear();
    label.visible = false;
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

    const out = new Map<number, Person[]>();
    let home = 0;
    for (const p of state.people) {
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

  private caption(x: number, y: number, px: number, text: string): void {
    const { label } = this;
    if (label.text !== text) label.text = text;
    label.position.set(x, y);
    label.scale.set(px);
    label.visible = true;
  }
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
