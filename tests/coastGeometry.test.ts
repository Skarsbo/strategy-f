import { describe, expect, it } from 'vitest';
import { firstCrossing, ruggedness, shoreEdges, shoreLine } from '../src/core/coastGeometry';
import { generateMap } from '../src/core/gen';
import { hexToPixel, sizeForWidth } from '../src/core/hex';
import { DEFAULT_PARAMS } from '../src/core/params';
import { Shores } from '../src/render/coast';
import { Rivers } from '../src/render/rivers';

describe('shorelines', () => {
  const tileKm = 10;
  const { map } = generateMap({ ...DEFAULT_PARAMS, seed: 'coast' });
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

  it('starts and ends rivers at the shore, not the tile edge', () => {
    const rivers = new Rivers(map, size, tileKm, edges);
    const lines = edges.map((e) => shoreLine(e, 1, () => 1));
    rivers.setShores(lines);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const paths = (rivers as any).paths as { pts: number[]; raw: number[]; startShore: number; endShore: number }[];
    const onLine = (x: number, y: number, line: number[]) => {
      for (let k = 0; k + 3 < line.length; k += 2) {
        const [ax, ay, bx, by] = [line[k]!, line[k + 1]!, line[k + 2]!, line[k + 3]!];
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
        if (Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y) < 1e-6) return true;
      }
      return false;
    };
    let starts = 0;
    let ends = 0;
    for (const p of paths) {
      if (p.startShore >= 0) {
        starts++;
        expect(onLine(p.pts[0]!, p.pts[1]!, lines[p.startShore]!)).toBe(true);
        expect(p.pts[0]).not.toBe(p.raw[0]);
      }
      if (p.endShore >= 0) {
        ends++;
        const n = p.pts.length;
        expect(onLine(p.pts[n - 2]!, p.pts[n - 1]!, lines[p.endShore]!)).toBe(true);
      }
    }
    expect(starts).toBeGreaterThan(0);
    expect(ends).toBeGreaterThan(10);
    // Most rivers reaching a jagged shore end in a bay: a shore vertex deeper inland than its neighbours.
    let inBay = 0;
    for (const p of paths) {
      if (p.endShore < 0) continue;
      const line = lines[p.endShore]!;
      const [x, y] = p.pts.slice(-2) as [number, number];
      if (line.some((v, k) => k % 2 === 0 && k > 0 && k < line.length - 2 && Math.hypot(v - x, line[k + 1]! - y) < 1e-9)) inBay++;
    }
    expect(inBay / ends).toBeGreaterThan(0.4);
  });

  it('keeps river mouths in place as the zoom changes', () => {
    const rivers = new Rivers(map, size, tileKm, edges);
    const shores = new Shores(edges, (i) => hexToPixel(map.q[i]!, map.r[i]!, size));
    type M = { x: number; y: number } | null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const paths = (rivers as any).paths as { pts: number[]; startShore: number; endShore: number; endMouth: M; startMouth: M }[];
    const has = (pts: number[], m: { x: number; y: number }) => pts.some((v, k) => k % 2 === 0 && Math.hypot(v - m.x, pts[k + 1]! - m.y) < 1e-9);
    const ends = () => paths.flatMap((p) => [...(p.startShore >= 0 ? p.pts.slice(0, 2) : []), ...(p.endShore >= 0 ? p.pts.slice(-2) : [])]);
    let prev: number[] | null = null;
    let worst = 0;
    for (let px = 20; px < 600; px *= 1.05) {
      if (!shores.update(px)) continue;
      rivers.setShores(shores.lines);
      const now = ends();
      if (prev) for (let k = 0; k < now.length; k += 2) worst = Math.max(worst, Math.hypot(now[k]! - prev[k]!, now[k + 1]! - prev[k + 1]!));
      prev = now;
    }
    // Ends only move straight in or out with the shore, a little at each step…
    expect(worst / size).toBeLessThan(0.08);
    // …and in full detail every river runs through its mouth.
    let n = 0;
    for (const p of paths) {
      for (const m of [p.startMouth, p.endMouth]) {
        if (!m) continue;
        n++;
        expect(has(p.pts, m)).toBe(true);
      }
    }
    expect(n).toBeGreaterThan(20);
  });

  it('finds where a line crosses a polyline', () => {
    expect(firstCrossing(0, -1, 0, 1, [-1, 0, 1, 0])).toBeCloseTo(0.5);
    expect(firstCrossing(0, 1, 0, 2, [-1, 0, 1, 0])).toBe(-1);
  });
});
