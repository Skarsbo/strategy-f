import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { applyHydrology } from '../src/core/gen/hydrology';
import { MinHeap } from '../src/core/heap';
import { DRY, FIRST_LAKE, HexMap, OCEAN } from '../src/core/map';
import { GAME_PARAMS, TEST_PARAMS } from './testParams';
import { createRng } from '../src/core/rng';
import { hexLength } from '../src/core/hex';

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

    const res = applyHydrology(map, { ...TEST_PARAMS, minLakeDepthM: 20, maxLakeAreaKm2: 800 });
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
    const a = generateMap({ ...TEST_PARAMS, seed: 'det' });
    const b = generateMap({ ...TEST_PARAMS, seed: 'det' });
    expect(Array.from(b.map.ground)).toEqual(Array.from(a.map.ground));
    expect(Array.from(b.map.waterBody)).toEqual(Array.from(a.map.waterBody));
  });

  it('respects the size setting', () => {
    expect(generateMap({ ...TEST_PARAMS, tilesAcross: 55 }).map.radius).toBe(27);
    expect(generateMap({ ...TEST_PARAMS, tilesAcross: 101 }).map.radius).toBe(50);
  });

  it('carves fjords on some maps', () => {
    const fjords = seeds.map((seed) => generateMap({ ...TEST_PARAMS, seed }).stats.fjordTiles);
    expect(fjords.filter((n) => n > 0).length).toBeGreaterThanOrEqual(3);
  });

  it("works at the game's 1 km tiles", () => {
    const { map, stats } = generateMap({ ...GAME_PARAMS, seed: 'fine' });
    expect(stats.landTiles).toBeGreaterThan(0);
    for (let i = 0; i < map.count; i++) if (map.isEdge(i)) expect(map.waterBody[i]).toBe(OCEAN);
    checkDrainage(map, GAME_PARAMS.tileSizeKm);
  }, 30000);

  for (const seed of seeds) {
    it(`produces a valid island world (seed "${seed}")`, () => {
      const { map, stats } = generateMap({ ...TEST_PARAMS, seed });

      // The rim is open ocean; the centre is mostly land (a fjord may cut through it).
      for (let i = 0; i < map.count; i++) if (map.isEdge(i)) expect(map.waterBody[i]).toBe(OCEAN);
      let central = 0;
      let centralLand = 0;
      for (let i = 0; i < map.count; i++) {
        if (hexLength(map.q[i]!, map.r[i]!) > 3) continue;
        central++;
        if (map.waterBody[i] !== OCEAN) centralLand++;
      }
      expect(centralLand / central).toBeGreaterThan(0.6);

      // The ice age left its mark: glaciers on the mountains.
      expect(stats.glaciatedTiles).toBeGreaterThan(0);

      // A large central island plus smaller ones (at 5 km tiles the smallest islands are only a few tiles, or none).
      const landShare = stats.landTiles / stats.tiles;
      expect(landShare).toBeGreaterThan(0.12);
      expect(landShare).toBeLessThan(0.55);
      expect(stats.landmasses).toBeGreaterThanOrEqual(2);

      for (let i = 0; i < map.count; i++) {
        const g = map.ground[i]!;
        const wb = map.waterBody[i]!;
        expect(Number.isFinite(g)).toBe(true);
        if (wb === DRY) {
          expect(g).toBeGreaterThanOrEqual(0);
          // Water table: below or at the ground, at the ground along rivers.
          expect(map.water[i]!).toBeLessThanOrEqual(g);
          if (map.flow[i]! >= TEST_PARAMS.riverMinFlow) expect(map.water[i]).toBe(g);
        } else {
          expect(map.water[i]!).toBeGreaterThan(g);
          if (wb === OCEAN) expect(map.water[i]).toBe(0);
          else expect(map.water[i]!).toBeGreaterThanOrEqual(0);
        }
      }

      checkDrainage(map, TEST_PARAMS.tileSizeKm);

      // Every dry tile drains to the sea: re-running hydrology finds no new basins.
      const before = Array.from(map.waterBody);
      const again = applyHydrology(map, TEST_PARAMS);
      expect(again.filledBasins).toBe(0);
      expect(again.lakeCount).toBe(stats.lakeCount);
      expect(Array.from(map.waterBody).map((v) => (v === DRY ? 0 : 1))).toEqual(
        before.map((v) => (v === DRY ? 0 : 1)),
      );
    });
  }
});

/** Drainage reaches the sea without loops or uphill steps, and conserves water. */
function checkDrainage(map: HexMap, tileKm: number) {
  const toM3s = (mm: number) => (mm / 1000) * HexMap.tileAreaM2(tileKm) / (365.25 * 24 * 3600);
  let runoffTotal = 0;
  let nonOcean = 0;
  let intoSea = 0;
  for (let i = 0; i < map.count; i++) {
    if (map.waterBody[i] === OCEAN) {
      expect(map.flow[i]).toBe(0);
      continue;
    }
    nonOcean++;
    runoffTotal += toM3s(map.runoff[i]!);
    const j = map.downstream[i]!;
    if (j < 0 || map.waterBody[j] === OCEAN) intoSea += map.flow[i]!;
    if (j >= 0) {
      expect(map.surface(j)).toBeLessThanOrEqual(map.surface(i) + 1e-3);
      if (map.waterBody[j] !== OCEAN) expect(map.flow[j]!).toBeGreaterThanOrEqual(map.flow[i]!);
    }
    // Following the flow ends at the sea within `count` steps.
    let k = i;
    let steps = 0;
    while (k >= 0 && map.waterBody[k] !== OCEAN) {
      k = map.downstream[k]!;
      expect(++steps).toBeLessThanOrEqual(map.count);
    }
  }
  expect(nonOcean).toBeGreaterThan(0);
  expect(intoSea / runoffTotal).toBeCloseTo(1, 3);
}
