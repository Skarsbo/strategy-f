import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { hexDistance } from '../src/core/hex';
import { DRY, HexMap } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';
import { SPECIES, type SpeciesId, Wildlife } from '../src/core/wildlife';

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
    expect(wolf.far).toBeLessThan(0.8);

    const deer = best(w, 'deer');
    const full = w.density.deer[deer]!;
    w.harvest('deer', deer, 1e9);
    expect(w.density.deer[deer]!).toBeLessThan(0.5 * full);
    for (let y = 0; y < 15; y++) w.step();
    expect(w.density.deer[deer]!).toBeGreaterThan(0.8 * full);
  });

  it('keeps salmon below waterfalls', () => {
    const w = new Wildlife(map, params);
    for (let i = 0; i < map.count; i++) if (map.waterfall[i]! > 0) expect(w.habitat.salmon[i]).toBe(0);
  });
});
