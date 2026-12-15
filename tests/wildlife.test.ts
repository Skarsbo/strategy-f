import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { hexDistance } from '../src/core/hex';
import { DRY, HexMap } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';
import { SPECIES, type SpeciesId, summerShare, Wildlife } from '../src/core/wildlife';

const params = { ...DEFAULT_PARAMS, seed: 'gamma' };
const { map } = generateMap(params);
const km2 = HexMap.tileAreaM2(params.tileSizeKm) / 1e6;

/** The land tile with the most of a species. */
function best(w: Wildlife, id: SpeciesId): number {
  let b = -1;
  for (let i = 0; i < map.count; i++) if (map.waterBody[i] === DRY && (b < 0 || w.density[id][i]! > w.density[id][b]!)) b = i;
  return b;
}

describe('wildlife', () => {
  it('settles near the carrying capacity', () => {
    const w = new Wildlife(map, params);
    for (const s of SPECIES) {
      const capacity = w.habitat[s.id].reduce((a, h) => a + h * km2, 0);
      if (capacity === 0) continue;
      expect(w.total(s.id) / capacity, s.id).toBeGreaterThan(0.7);
      expect(w.total(s.id) / capacity, s.id).toBeLessThan(1.3);
    }
  });

  it('feels hunting further away for wide-ranging species, and recovers', () => {
    const w = new Wildlife(map, params);
    const depletion = (id: SpeciesId) => {
      const t = best(w, id);
      // A tile about 15 km away.
      let far = -1;
      for (let i = 0; i < map.count; i++) {
        if (map.waterBody[i] !== DRY || w.density[id][i]! <= 0) continue;
        const d = hexDistance({ q: map.q[t]!, r: map.r[t]! }, { q: map.q[i]!, r: map.r[i]! }) * params.tileSizeKm;
        if (d >= 15 && d <= 25) {
          far = i;
          break;
        }
      }
      const before = w.density[id][far]!;
      const nearBefore = w.density[id][t]!;
      w.harvest(id, t, 1e9);
      return { far: w.density[id][far]! / before, near: w.density[id][t]! / nearBefore };
    };
    const hare = depletion('hare');
    const wolf = depletion('wolf');
    expect(hare.near).toBeLessThan(0.5);
    expect(hare.far).toBeGreaterThan(0.95);
    expect(wolf.far).toBeLessThan(0.9);

    const deer = best(w, 'deer');
    const full = w.density.deer[deer]!;
    // Hunted out three years running (one hunt only reaches the tile's share of the herds around it).
    for (let k = 0; k < 3; k++) w.harvest('deer', deer, 1e9);
    expect(w.density.deer[deer]!).toBeLessThan(0.5 * full);
    for (let y = 0; y < 15; y++) w.step();
    expect(w.density.deer[deer]!).toBeGreaterThan(0.8 * full);
  });

  it('keeps salmon below waterfalls', () => {
    const w = new Wildlife(map, params);
    for (let i = 0; i < map.count; i++) if (map.waterfall[i]! > 0) expect(w.habitat.salmon[i]).toBe(0);
  });

  it('lets predators follow their prey without the prey feeling them', () => {
    const a = new Wildlife(map, params);
    const b = new Wildlife(map, params);
    // Wolves hunted out in b: the deer don't notice.
    for (let i = 0; i < map.count; i++) b.harvest('wolf', i, 1e9);
    expect(b.total('wolf')).toBeLessThan(0.01 * a.total('wolf'));
    for (let y = 0; y < 5; y++) {
      a.step();
      b.step();
    }
    expect(b.total('deer')).toBeCloseTo(a.total('deer'), 6);
    expect(b.total('moose')).toBeCloseTo(a.total('moose'), 6);

    // Deer and moose hunted hard in a: the wolves fall behind them and come back without overshooting.
    const wolves = a.total('wolf');
    for (const id of ['deer', 'moose'] as const) {
      for (let i = 0; i < map.count; i++) a.harvest(id, i, 0.7 * a.density[id][i]! * km2);
    }
    let low = Infinity;
    let high = 0;
    for (let y = 0; y < 40; y++) {
      a.step();
      low = Math.min(low, a.total('wolf'));
      high = Math.max(high, a.total('wolf'));
    }
    expect(low).toBeLessThan(0.85 * wolves);
    expect(high).toBeLessThan(1.02 * wolves);
    expect(a.total('wolf')).toBeGreaterThan(0.95 * wolves);
  });

  it('moves migrants with the seasons and keeps their numbers', () => {
    const w = new Wildlife(map, params);
    const JAN = 2;
    const JUL = 28;
    const sum = (id: SpeciesId, week: number) => w.densityAt(id, week).reduce((a, d) => a + d * km2, 0);
    const altitude = (id: SpeciesId, week: number) => {
      const d = w.densityAt(id, week);
      let n = 0;
      let h = 0;
      for (let i = 0; i < map.count; i++) {
        if (map.waterBody[i] !== DRY) continue;
        n += d[i]!;
        h += d[i]! * map.ground[i]!;
      }
      return h / n;
    };
    // Reindeer summer in the mountains, deer graze higher in summer.
    for (const id of ['reindeer', 'deer'] as const) {
      expect(sum(id, JAN) / w.total(id), id).toBeCloseTo(1, 3);
      expect(sum(id, JUL) / w.total(id), id).toBeCloseTo(1, 3);
    }
    expect(altitude('reindeer', JUL) - altitude('reindeer', JAN)).toBeGreaterThan(300);
    expect(altitude('deer', JUL) - altitude('deer', JAN)).toBeGreaterThan(100);
    // Bears sleep, seabirds and salmon are at sea, most geese have gone.
    expect(sum('bear', JAN)).toBe(0);
    expect(sum('bear', JUL) / w.total('bear')).toBeCloseTo(1, 3);
    expect(sum('seabird', JAN)).toBe(0);
    expect(sum('salmon', 6)).toBe(0);
    expect(sum('goose', JAN)).toBeLessThan(0.1 * sum('goose', JUL));
    expect(summerShare('salmon', 36)).toBe(1);
    // Nothing to catch where they aren't.
    let cliff = 0;
    for (let i = 0; i < map.count; i++) if (w.density.seabird[i]! > w.density.seabird[cliff]!) cliff = i;
    expect(w.harvest('seabird', cliff, 1000, JAN)).toBe(0);
    expect(w.harvest('seabird', cliff, 1000, JUL)).toBeGreaterThan(0);
  });

  it('has game birds', () => {
    const w = new Wildlife(map, params);
    for (const id of ['grouse', 'ptarmigan', 'duck', 'goose', 'eider', 'seabird'] as const) {
      expect(w.total(id), id).toBeGreaterThan(1000);
    }
  });
});
