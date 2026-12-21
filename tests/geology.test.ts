import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { Rock, ROCK_COUNT, type RockType } from '../src/core/gen/geology';
import { Soil, soilFertility } from '../src/core/gen/soil';
import { DRY, type HexMap } from '../src/core/map';
import { GAME_PARAMS, TEST_PARAMS } from './testParams';

function landShares(map: HexMap): { share: number[]; meanAlt: number[] } {
  const n = new Array<number>(ROCK_COUNT).fill(0);
  const alt = new Array<number>(ROCK_COUNT).fill(0);
  let land = 0;
  for (let i = 0; i < map.count; i++) {
    if (map.waterBody[i] !== DRY) continue;
    land++;
    n[map.bedrock[i]!]++;
    alt[map.bedrock[i]!] += map.ground[i]!;
  }
  return { share: n.map((c) => c / land), meanAlt: alt.map((a, k) => a / Math.max(1, n[k]!)) };
}

describe('geology', () => {
  const { map } = generateMap(TEST_PARAMS);

  it('is deterministic', () => {
    const again = generateMap(TEST_PARAMS).map;
    expect(again.bedrock).toEqual(map.bedrock);
    expect(again.parentRock).toEqual(map.parentRock);
  });

  it('has shield, mountain belts and sedimentary basins, with the sediments in the lowlands', () => {
    const { share, meanAlt } = landShares(map);
    expect(share[Rock.GNEISS]! + share[Rock.GRANITE]!).toBeGreaterThan(0.2);
    expect(share[Rock.SCHIST]!).toBeGreaterThan(0.15);
    const cover = share[Rock.SANDSTONE]! + share[Rock.SHALE]! + share[Rock.LIMESTONE]! + share[Rock.CHALK]!;
    expect(cover).toBeGreaterThan(0.15);
    expect(cover).toBeLessThan(0.5);
    for (const r of [Rock.GREENSTONE, Rock.LIMESTONE, Rock.CHALK] as RockType[]) expect(share[r]!).toBeGreaterThan(0);
    // Basalt provinces are rarer: not every map has one, but most do.
    const basalt = ['alpha', 'beta', 'gamma', 'delta'].map((seed) => landShares(generateMap({ ...TEST_PARAMS, seed }).map).share[Rock.BASALT]!);
    expect(basalt.every((b) => b > 0)).toBe(true);
    // Mountain belts stand high, the youngest sediments lie lowest.
    expect(meanAlt[Rock.SCHIST]!).toBeGreaterThan(2 * meanAlt[Rock.LIMESTONE]!);
    expect(meanAlt[Rock.CHALK]!).toBeLessThan(meanAlt[Rock.GNEISS]!);
  });

  it('builds till partly from rock the ice carried in', () => {
    let till = 0;
    let carried = 0;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
      expect(map.soilBase[i]!).toBeGreaterThanOrEqual(0);
      expect(map.soilBase[i]!).toBeLessThanOrEqual(1);
      const f = soilFertility(map, i);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThanOrEqual(1);
      if (map.soil[i] === Soil.ROCK || map.soil[i] === Soil.RESIDUAL) expect(map.parentRock[i]).toBe(map.bedrock[i]);
      if (map.soil[i] !== Soil.TILL) continue;
      till++;
      if (map.parentRock[i] !== map.bedrock[i]) carried++;
    }
    expect(till).toBeGreaterThan(50);
    expect(carried / till).toBeGreaterThan(0.03);
    expect(carried / till).toBeLessThan(0.6);
  });

  it('looks the same at 1 km tiles', () => {
    const fine = generateMap(GAME_PARAMS).map;
    const a = landShares(map).share;
    const b = landShares(fine).share;
    for (let k = 0; k < ROCK_COUNT; k++) expect(Math.abs(a[k]! - b[k]!)).toBeLessThan(0.06);
  }, 30000);
});
