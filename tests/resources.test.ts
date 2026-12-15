import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { Rock } from '../src/core/gen/geology';
import { Soil } from '../src/core/gen/soil';
import { DRY, OCEAN } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';
import { peltQuality, RESOURCES, Resources } from '../src/core/resources';
import { Wildlife } from '../src/core/wildlife';

describe('resources', () => {
  const { map } = generateMap(DEFAULT_PARAMS);
  const res = new Resources(map, DEFAULT_PARAMS);
  const land: number[] = [];
  for (let i = 0; i < map.count; i++) if (map.waterBody[i] === DRY) land.push(i);
  const share = (id: (typeof RESOURCES)[number]['id'], min = 0.05) =>
    land.filter((i) => res.richness[id][i]! >= min).length / land.length;

  it('is deterministic and within 0–1', () => {
    const again = new Resources(map, DEFAULT_PARAMS);
    for (const r of RESOURCES) {
      expect(again.richness[r.id]).toEqual(res.richness[r.id]);
      for (const v of res.richness[r.id]) expect(v >= 0 && v <= 1).toBe(true);
    }
  });

  it('finds every land resource somewhere, the rare ones rarely', () => {
    for (const id of ['bogIron', 'clay', 'whetstone', 'flint', 'oak', 'pine', 'wood', 'salt'] as const) {
      expect(share(id), id).toBeGreaterThan(0.01);
    }
    expect(share('soapstone')).toBeGreaterThan(0);
    expect(share('soapstone')).toBeLessThan(0.02);
    expect(share('copper')).toBeLessThan(0.05);
    expect(share('bogIron')).toBeLessThan(0.4);
  });

  it('follows the ground beneath', () => {
    for (const i of land) {
      if (res.richness.soapstone[i]! > 0) expect(map.bedrock[i]).toBe(Rock.SOAPSTONE);
      if (res.richness.copper[i]! > 0) expect(map.bedrock[i]).toBe(Rock.GREENSTONE);
      if (res.richness.peat[i]! > 0) expect(map.soil[i]).toBe(Soil.PEAT);
      if (res.richness.flint[i]! > 0) expect(map.bedrock[i] === Rock.CHALK || map.parentRock[i] === Rock.CHALK).toBe(true);
    }
    // Bog iron where the water table is high.
    const wet = (i: number) => map.ground[i]! - map.water[i]! < 2;
    const iron = land.filter((i) => res.richness.bogIron[i]! >= 0.2);
    expect(iron.length).toBeGreaterThan(0);
    expect(iron.filter(wet).length / iron.length).toBeGreaterThan(0.9);
    // Salt only on the sea coast; lake ore only in lakes.
    for (let i = 0; i < map.count; i++) {
      if (res.richness.salt[i]! > 0) {
        let coast = false;
        for (let d = 0; d < 6; d++) {
          const j = map.neighbors[i * 6 + d]!;
          if (j >= 0 && map.waterBody[j] === OCEAN) coast = true;
        }
        expect(coast).toBe(true);
      }
      if (res.richness.lakeIron[i]! > 0) expect(map.waterBody[i]! > 0).toBe(true);
    }
  });

  it('has fur animals in the forest, with better pelts where winters are cold', () => {
    const w = new Wildlife(map, DEFAULT_PARAMS);
    for (const id of ['marten', 'fox', 'squirrel', 'otter', 'beaver'] as const) expect(w.total(id), id).toBeGreaterThan(0);
    const d = w.densityAt('marten', -1);
    let inForest = 0;
    let all = 0;
    for (const i of land) {
      all += d[i]!;
      if (map.treeCover[i]! > 0.5) inForest += d[i]!;
    }
    expect(inForest / all).toBeGreaterThan(0.9);
    expect(peltQuality(-15)).toBeGreaterThan(peltQuality(0));
    expect(peltQuality(5)).toBe(0);
  });
});
