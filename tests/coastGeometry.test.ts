import { describe, expect, it } from 'vitest';
import { beyondShore, firstCrossing, ruggedness, shoreEdges, shoreLine } from '../src/core/coastGeometry';
import { generateMap } from '../src/core/gen';
import { hexToPixel, pixelToHex, sizeForWidth } from '../src/core/hex';
import { TEST_PARAMS } from './testParams';
import { Shores } from '../src/render/coast';
import { Rivers } from '../src/render/rivers';

describe('shorelines', () => {
  const tileKm = TEST_PARAMS.tileSizeKm;
  const { map } = generateMap({ ...TEST_PARAMS, seed: 'coast' });
  const size = sizeForWidth(tileKm);
  const edges = shoreEdges(map, size, tileKm);

  it('has one shore edge per land–water edge', () => {
    let n = 0;
    for (let i = 0; i < map.count; i++) {
      if (map.isWater(i)) continue;
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j >= 0 && map.isWater(j)) n++;
      }
    }
    expect(edges.length).toBe(n);
    expect(edges.every((e) => e.inner.length === e.outer.length && e.inner.length >= 4)).toBe(true);
  });

  it('lies near the tile edge, mostly inside the land tile', () => {
    let inside = 0;
    let all = 0;
    for (const e of edges) {
      const apothem = (size * Math.sqrt(3)) / 2;
      for (let k = 0; k < e.inner.length; k += 2) {
        const depth = (e.inner[k]! - e.outer[0]!) * e.normal.x + (e.inner[k + 1]! - e.outer[1]!) * e.normal.y;
        expect(depth).toBeGreaterThan(-0.4 * apothem);
        expect(depth).toBeLessThan(0.6 * apothem);
        all++;
        if (depth > 0) inside++;
      }
    }
    expect(inside / all).toBeGreaterThan(0.4);
    expect(inside / all).toBeLessThan(1);
  });

  it('runs on unbroken from edge to edge', () => {
    // Every shore end is shared with exactly one other shore end (one tile's or its neighbour's).
    const key = (x: number, y: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
    const ends = new Map<string, number>();
    for (const e of edges) {
      for (const k of [0, e.inner.length - 2]) {
        const s = key(e.inner[k]!, e.inner[k + 1]!);
        ends.set(s, (ends.get(s) ?? 0) + 1);
      }
    }
    // Ends on the map's outer edge have no partner.
    const unpaired = [...ends.values()].filter((v) => v !== 2).length;
    expect(unpaired).toBeLessThan(ends.size * 0.02);
  });

  it('is more rugged on steep rock than on flat clay', () => {
    const r = Array.from({ length: map.count }, (_, i) => (map.isWater(i) ? NaN : ruggedness(map, i, tileKm))).filter((v) => !isNaN(v));
    expect(Math.min(...r)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...r)).toBeLessThanOrEqual(1);
    expect(Math.max(...r) - Math.min(...r)).toBeGreaterThan(0.4);
  });

  it('is the tile edge with no inset, and the full shoreline at full detail', () => {
    for (const e of edges.slice(0, 50)) {
      expect(shoreLine(e, 0, () => 1)).toEqual(e.outer);
      const full = shoreLine(e, 1, () => 1);
      e.inner.forEach((v, k) => expect(full[k]).toBeCloseTo(v, 9));
    }
  });

  it('starts and ends rivers at the shore, in a bay where there is one', () => {
    const rivers = new Rivers(map, size, tileKm, edges);
    const lines = edges.map((e) => shoreLine(e, 1, () => 1));
    rivers.setShores(lines);
    const onLine = (x: number, y: number, line: number[]) => {
      for (let k = 0; k + 3 < line.length; k += 2) {
        const [ax, ay, bx, by] = [line[k]!, line[k + 1]!, line[k + 2]!, line[k + 3]!];
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
        if (Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y) < 1e-6) return true;
      }
      return false;
    };
    const ends = rivers.shoreEnds();
    for (const e of ends) expect(onLine(e.x, e.y, lines[e.edge]!)).toBe(true);
    expect(ends.length).toBeGreaterThan(10);
    // Most rivers reaching a jagged shore end in a bay: a shore vertex deeper inland than its neighbours.
    let inBay = 0;
    for (const { edge, x, y } of ends) {
      const line = lines[edge]!;
      if (line.some((v, k) => k % 2 === 0 && k > 0 && k < line.length - 2 && Math.hypot(v - x, line[k + 1]! - y) < 1e-9)) inBay++;
    }
    expect(inBay / ends.length).toBeGreaterThan(0.4);
  });

  it('keeps river mouths in place as the zoom changes', () => {
    const rivers = new Rivers(map, size, tileKm, edges);
    const shores = new Shores(edges, (i) => hexToPixel(map.q[i]!, map.r[i]!, size));
    let prev: { x: number; y: number }[] | null = null;
    let worst = 0;
    for (let px = 20; px < 600; px *= 1.05) {
      if (!shores.update(px)) continue;
      rivers.setShores(shores.lines);
      const now = rivers.shoreEnds();
      if (prev) now.forEach((e, k) => (worst = Math.max(worst, Math.hypot(e.x - prev![k]!.x, e.y - prev![k]!.y))));
      prev = now;
    }
    // Ends only move straight in or out with the shore, a little at each step…
    expect(worst / size).toBeLessThan(0.08);
    // …and in full detail every river ends at its mouth.
    const mouths = rivers.shoreEnds().filter((e) => e.mouth);
    for (const e of mouths) expect(Math.hypot(e.x - e.mouth!.x, e.y - e.mouth!.y)).toBeLessThan(1e-6);
    expect(mouths.length).toBeGreaterThan(20);
  });

  it('tells the ground of land tiles that is drawn as water', () => {
    const step = 0.4;
    const half = 160;
    const across = Math.ceil((2 * half) / step);
    const beyond = new Set<number>();
    beyondShore(edges, -half, -half, step, (x, y) => beyond.add(y * across + x));
    const shoresOf = new Map<number, number[][]>();
    for (const e of edges) shoresOf.set(e.tile, [...(shoresOf.get(e.tile) ?? []), e.base, e.inner]);
    let [wet, agree, all] = [0, 0, 0];
    for (let y = 0; y < across; y++) {
      for (let x = 0; x < across; x++) {
        const [px, py] = [x * step - half, y * step - half];
        const h = pixelToHex(px, py, size);
        const lines = shoresOf.get(map.indexOf(h.q, h.r));
        if (!lines) continue;
        // Wet if a shore lies between the point and the middle of the tile.
        const c = hexToPixel(h.q, h.r, size);
        const cut = lines.some((l) => firstCrossing(c.x, c.y, px, py, l) >= 0);
        all++;
        if (cut) wet++;
        if (cut === beyond.has(y * across + x)) agree++;
      }
    }
    expect(wet).toBeGreaterThan(1000);
    expect(agree / all).toBeGreaterThan(0.98);
  });

  it('finds where a line crosses a polyline', () => {
    expect(firstCrossing(0, -1, 0, 1, [-1, 0, 1, 0])).toBeCloseTo(0.5);
    expect(firstCrossing(0, 1, 0, 2, [-1, 0, 1, 0])).toBe(-1);
  });
});
