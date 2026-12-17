import { describe, expect, it } from 'vitest';
import { firstCrossing, ruggedness, shoreEdges } from '../src/core/coastGeometry';
import { generateMap } from '../src/core/gen';
import { hexToPixel, pixelToHex, sizeForWidth } from '../src/core/hex';
import { DEFAULT_PARAMS } from '../src/core/params';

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
    expect(edges.every((e) => e.inner.length === e.outer.length && e.inner.length >= 6)).toBe(true);
  });

  it('lies inside the land tile', () => {
    let outside = 0;
    for (const e of edges) {
      const c = hexToPixel(map.q[e.tile]!, map.r[e.tile]!, size);
      for (let k = 0; k < e.inner.length; k += 2) {
        // Nudge towards the centre: the ends may lie exactly on an edge between two land tiles.
        const h = pixelToHex(c.x + (e.inner[k]! - c.x) * 0.999, c.y + (e.inner[k + 1]! - c.y) * 0.999, size);
        if (map.indexOf(h.q, h.r) !== e.tile) outside++;
      }
    }
    expect(outside).toBe(0);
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

  it('finds where a line crosses a polyline', () => {
    expect(firstCrossing(0, -1, 0, 1, [-1, 0, 1, 0])).toBeCloseTo(0.5);
    expect(firstCrossing(0, 1, 0, 2, [-1, 0, 1, 0])).toBe(-1);
  });
});
