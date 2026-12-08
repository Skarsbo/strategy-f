import { describe, expect, it } from 'vitest';
import {
  DIRECTIONS,
  edgeCornerIndices,
  hexCorners,
  hexDistance,
  hexToPixel,
  hexagonTileCount,
  pixelToHex,
  radiusForTilesAcross,
  sizeForWidth,
} from '../src/core/hex';
import { HexMap } from '../src/core/map';

describe('hex math', () => {
  it('measures distance in tiles', () => {
    expect(hexDistance({ q: 0, r: 0 }, { q: 0, r: 0 })).toBe(0);
    for (const d of DIRECTIONS) expect(hexDistance({ q: 0, r: 0 }, d)).toBe(1);
    expect(hexDistance({ q: 0, r: 0 }, { q: 3, r: -1 })).toBe(3);
    expect(hexDistance({ q: -2, r: 5 }, { q: 1, r: -1 })).toBe(6);
  });

  it('places neighbours one tile-width apart (pointy-top)', () => {
    const size = sizeForWidth(10);
    for (const d of DIRECTIONS) {
      const p = hexToPixel(d.q, d.r, size);
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(10, 9);
    }
    // East neighbour is level: pointy-top tiles form horizontal rows.
    expect(hexToPixel(1, 0, size).y).toBeCloseTo(0, 9);
  });

  it('has pointy-top corners (a vertex straight up)', () => {
    const c = hexCorners(0, 0, 1);
    const ys = c.filter((_, i) => i % 2 === 1);
    expect(Math.min(...ys)).toBeCloseTo(-1, 9);
    expect(Math.max(...ys)).toBeCloseTo(1, 9);
  });

  it('round-trips hex → pixel → hex, including near tile borders', () => {
    const size = 7.3;
    for (let q = -6; q <= 6; q++) {
      for (let r = -6; r <= 6; r++) {
        const p = hexToPixel(q, r, size);
        expect(pixelToHex(p.x, p.y, size)).toEqual({ q, r });
        // Points 90% of the way to each corner still belong to this tile.
        const c = hexCorners(p.x, p.y, size);
        for (let k = 0; k < 6; k++) {
          const x = p.x + 0.9 * (c[2 * k]! - p.x);
          const y = p.y + 0.9 * (c[2 * k + 1]! - p.y);
          expect(pixelToHex(x, y, size)).toEqual({ q, r });
        }
      }
    }
  });

  it('finds the edge shared with each neighbour', () => {
    const size = 2;
    const c = hexCorners(0, 0, size);
    DIRECTIONS.forEach((dir, d) => {
      const [a, b] = edgeCornerIndices(d);
      const mid = { x: (c[2 * a]! + c[2 * b]!) / 2, y: (c[2 * a + 1]! + c[2 * b + 1]!) / 2 };
      const n = hexToPixel(dir.q, dir.r, size);
      // The edge midpoint lies halfway to the neighbour's centre.
      expect(mid.x).toBeCloseTo(n.x / 2, 9);
      expect(mid.y).toBeCloseTo(n.y / 2, 9);
    });
  });

  it('converts tiles-across to radius', () => {
    expect(radiusForTilesAcross(55)).toBe(27);
    expect(radiusForTilesAcross(56)).toBe(27);
    expect(radiusForTilesAcross(51)).toBe(25);
    expect(hexagonTileCount(27)).toBe(2269);
  });
});

describe('HexMap', () => {
  const map = new HexMap(5);

  it('holds a hexagon of tiles with a unique index each', () => {
    expect(map.count).toBe(hexagonTileCount(5));
    for (let i = 0; i < map.count; i++) {
      expect(map.indexOf(map.q[i]!, map.r[i]!)).toBe(i);
    }
    expect(map.indexOf(6, 0)).toBe(-1);
    expect(map.indexOf(3, 3)).toBe(-1);
  });

  it('knows neighbours and edges', () => {
    const centre = map.indexOf(0, 0);
    for (let d = 0; d < 6; d++) expect(map.neighbors[centre * 6 + d]).toBeGreaterThanOrEqual(0);
    const corner = map.indexOf(5, 0);
    expect(map.isEdge(corner)).toBe(true);
    expect(map.isEdge(centre)).toBe(false);
    const outside = Array.from(map.neighbors.subarray(corner * 6, corner * 6 + 6)).filter((n) => n < 0);
    expect(outside.length).toBe(3);
    // Neighbour relation is symmetric.
    for (let i = 0; i < map.count; i++) {
      for (let d = 0; d < 6; d++) {
        const n = map.neighbors[i * 6 + d]!;
        if (n >= 0) expect(map.neighbors[n * 6 + ((d + 3) % 6)]).toBe(i);
      }
    }
  });

  it('has a flat-top outline: top row is a full horizontal edge', () => {
    let topRow = 0;
    for (let i = 0; i < map.count; i++) if (map.r[i] === -5) topRow++;
    expect(topRow).toBe(6);
  });
});
