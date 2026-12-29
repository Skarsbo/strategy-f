import { Container, Text } from 'pixi.js';
import { hexToPixel } from '../core/hex';
import type { HexMap } from '../core/map';
import type { NamedWater } from '../core/people/placeNames';

/** A name is shown once the water is this many times as long on screen as the name itself. */
const ROOM = 1.05;
/** Farther out than this (screen px per km) no waters are named. */
const FROM_SCALE = 2.5;

/** Names of fjords and sounds, written along the water; they keep their size on screen. */
export class WaterNames {
  readonly root = new Container();
  private readonly names = new Map<NamedWater, { text: Text; km: number }>();

  /** `known`: only waters somebody has seen have a name. */
  draw(waters: readonly NamedWater[], known: Uint8Array | null, map: HexMap, size: number, scale: number): void {
    for (const [w, { text }] of this.names) {
      if (waters.includes(w)) continue;
      text.destroy();
      this.names.delete(w);
    }
    for (const w of waters) {
      let name = this.names.get(w);
      if (!name) {
        this.names.set(w, (name = write(w, map, size)));
        this.root.addChild(name.text);
      }
      const { text, km } = name;
      text.scale.set(1 / scale);
      text.visible = scale >= FROM_SCALE && known !== null && known[w.line[w.line.length >> 1]!] === 1 && km > ROOM * text.width;
    }
  }
}

function write(w: NamedWater, map: HexMap, size: number): { text: Text; km: number } {
  // Along the straightest long way through its tiles: their main axis.
  const at = w.line.map((i) => hexToPixel(map.q[i]!, map.r[i]!, size));
  const mid = w.tiles.map((i) => hexToPixel(map.q[i]!, map.r[i]!, size));
  const x = mid.reduce((a, p) => a + p.x, 0) / mid.length;
  const y = mid.reduce((a, p) => a + p.y, 0) / mid.length;
  const [a, b] = [at[0]!, at.at(-1)!];
  let angle = Math.atan2(b.y - a.y, b.x - a.x);
  if (Math.abs(angle) > Math.PI / 2) angle -= Math.sign(angle) * Math.PI;
  // On the water even where it bends: at the tile of the water nearest the middle.
  const spot = mid.reduce((c, p) => (Math.hypot(p.x - x, p.y - y) < Math.hypot(c.x - x, c.y - y) ? p : c));
  const text = new Text({
    text: w.name,
    resolution: 2,
    style: { fontFamily: 'Georgia, serif', fontSize: 12, fontStyle: 'italic', letterSpacing: 1, fill: 0xdcecf7, stroke: { color: 0x1d3f5c, width: 2.5, join: 'round' } },
  });
  text.anchor.set(0.5, 0.5);
  text.position.set(spot.x, spot.y);
  text.rotation = angle;
  return { text, km: Math.hypot(b.x - a.x, b.y - a.y) };
}
