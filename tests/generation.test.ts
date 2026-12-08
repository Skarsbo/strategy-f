import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { applyHydrology } from '../src/core/gen/hydrology';
import { MinHeap } from '../src/core/heap';
import { DRY, FIRST_LAKE, HexMap, OCEAN } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';
import { createRng } from '../src/core/rng';

describe('rng', () => {
  it('is deterministic per seed and differs between seeds', () => {
    const a = createRng('x');
    const b = createRng('x');
    const c = createRng('y');
    const sa = [a.next(), a.next(), a.next()];
    expect([b.next(), b.next(), b.next()]).toEqual(sa);
    expect([c.next(), c.next(), c.next()]).not.toEqual(sa);
  });

  it('forks independent streams', () => {
    const r = createRng('x');
    expect(r.fork('a').next()).toBe(createRng('x').fork('a').next());
    expect(r.fork('a').next()).not.toBe(r.fork('b').next());
  });
});

describe('MinHeap', () => {
  it('pops in key order', () => {
    const h = new MinHeap();
    const keys = [5, 1, 9, 3, 3, 7, 0, 2];
    keys.forEach((k, i) => h.push(i, k));
    const out: number[] = [];
    while (h.size > 0) out.push(keys[h.pop()!]!);
    expect(out).toEqual([...keys].sort((a, b) => a - b));
  });
});

describe('hydrology', () => {
  it('fills a deep inland basin as a lake and a shallow one with sediment', () => {
    const map = new HexMap(6);
    map.ground.fill(100);
    for (let i = 0; i < map.count; i++) if (map.isEdge(i)) map.ground[i] = -50;
    const deep = map.indexOf(-2, 0);
    const shallow = map.indexOf(2, 0);
    map.ground[deep] = 40; // 60 m below its rim
    map.ground[shallow] = 95; // 5 m below its rim

    const res = applyHydrology(map, { minLakeDepthM: 20, maxLakeTiles: 10 });
    expect(res.lakeCount).toBe(1);
    expect(map.waterBody[deep]).toBe(FIRST_LAKE);
    expect(map.water[deep]).toBe(100);
    expect(map.depth(deep)).toBe(60);
    expect(map.waterBody[shallow]).toBe(DRY);
    expect(map.ground[shallow]).toBe(100);
    for (let i = 0; i < map.count; i++) {
      if (map.isEdge(i)) expect(map.waterBody[i]).toBe(OCEAN);
    }
  });
});

describe('generateMap', () => {
  const seeds = ['strategy', 'alpha', 'beta', 'gamma', '12345'];

  it('is deterministic', () => {
    const a = generateMap({ ...DEFAULT_PARAMS, seed: 'det' });
    const b = generateMap({ ...DEFAULT_PARAMS, seed: 'det' });
    expect(Array.from(b.map.ground)).toEqual(Array.from(a.map.ground));
    expect(Array.from(b.map.waterBody)).toEqual(Array.from(a.map.waterBody));
  });

  it('respects the size setting', () => {
    expect(generateMap({ ...DEFAULT_PARAMS, tilesAcross: 55 }).map.radius).toBe(27);
    expect(generateMap({ ...DEFAULT_PARAMS, tilesAcross: 101 }).map.radius).toBe(50);
  });

  for (const seed of seeds) {
    it(`produces a valid island world (seed "${seed}")`, () => {
      const { map, stats } = generateMap({ ...DEFAULT_PARAMS, seed });

      // The rim is open ocean, the centre is land.
      for (let i = 0; i < map.count; i++) if (map.isEdge(i)) expect(map.waterBody[i]).toBe(OCEAN);
      expect(map.waterBody[map.indexOf(0, 0)]).not.toBe(OCEAN);

      // A large central island plus several smaller ones.
      const landShare = stats.landTiles / stats.tiles;
      expect(landShare).toBeGreaterThan(0.12);
      expect(landShare).toBeLessThan(0.55);
      expect(stats.landmasses).toBeGreaterThanOrEqual(4);

      for (let i = 0; i < map.count; i++) {
        const g = map.ground[i]!;
        const wb = map.waterBody[i]!;
        expect(Number.isFinite(g)).toBe(true);
        if (wb === DRY) {
          expect(Number.isNaN(map.water[i]!)).toBe(true);
          expect(g).toBeGreaterThanOrEqual(0);
        } else {
          expect(map.water[i]!).toBeGreaterThan(g);
          if (wb === OCEAN) expect(map.water[i]).toBe(0);
          else expect(map.water[i]!).toBeGreaterThanOrEqual(0);
        }
      }

      // Every dry tile drains to the sea: re-running hydrology finds no new basins.
      const before = Array.from(map.waterBody);
      const again = applyHydrology(map, DEFAULT_PARAMS);
      expect(again.filledBasins).toBe(0);
      expect(again.lakeCount).toBe(stats.lakeCount);
      expect(Array.from(map.waterBody).map((v) => (v === DRY ? 0 : 1))).toEqual(
        before.map((v) => (v === DRY ? 0 : 1)),
      );
    });
  }
});
