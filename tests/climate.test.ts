import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { Biome } from '../src/core/gen/biome';
import { actualEvaporation, applyClimate, LAPSE_RATE_C_PER_M, presentSnowline } from '../src/core/gen/climate';
import { applyHydrology } from '../src/core/gen/hydrology';
import { Soil } from '../src/core/gen/soil';
import { SUN_WARMING_C } from '../src/core/gen/insolation';
import { hexToPixel } from '../src/core/hex';
import { DRY, HexMap } from '../src/core/map';
import { GAME_PARAMS, TEST_PARAMS } from './testParams';

/** An island with a north–south mountain ridge down the middle. Tiles are 10 km. */
function ridgeIsland(): HexMap {
  const map = new HexMap(20);
  for (let i = 0; i < map.count; i++) {
    const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, 10 / Math.sqrt(3));
    const r = Math.hypot(x, y);
    map.ground[i] = r > 150 ? -200 : 100 + 1800 * Math.exp(-((x / 30) ** 2));
  }
  return map;
}

describe('climate', () => {
  const p = { ...TEST_PARAMS, tileSizeKm: 10, windFromDeg: 270 };
  const map = ridgeIsland();
  applyHydrology(map, p);
  applyClimate(map, p);
  const at = (xKm: number) => {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < map.count; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, 10 / Math.sqrt(3));
      const d = Math.hypot(x - xKm, y);
      if (d < bestD) [best, bestD] = [i, d];
    }
    return best;
  };

  it('rains more on the slope facing the wind than in its lee', () => {
    expect(map.precipitation[at(-30)]!).toBeGreaterThan(2 * map.precipitation[at(30)]!);
  });

  it('gets colder with height', () => {
    const low = at(-120);
    const high = at(0);
    const drop = map.temperature[low]! - map.temperature[high]!;
    expect(drop).toBeCloseTo(LAPSE_RATE_C_PER_M * (map.ground[high]! - map.ground[low]!), 0);
  });

  it('has bigger seasonal swings inland than on the coast', () => {
    expect(map.seasonality[at(0)]!).toBeGreaterThan(map.seasonality[at(-140)]!);
  });

  it('never runs off more than falls', () => {
    for (let i = 0; i < map.count; i++) {
      expect(map.runoff[i]!).toBeGreaterThanOrEqual(0);
      expect(map.runoff[i]!).toBeLessThanOrEqual(map.precipitation[i]! + 1e-3);
    }
  });

  it('evaporates less than both precipitation and potential evaporation', () => {
    for (const [pr, pet] of [[300, 600], [1000, 600], [3000, 400]]) {
      const et = actualEvaporation(pr!, pet!);
      expect(et).toBeLessThan(pr!);
      expect(et).toBeLessThan(pet!);
    }
  });

  it('puts the present-day snowline where summers average 0 °C', () => {
    const s = presentSnowline(TEST_PARAMS);
    expect(TEST_PARAMS.seaLevelTempC + TEST_PARAMS.seasonalSwingC - LAPSE_RATE_C_PER_M * s).toBeCloseTo(0, 6);
  });
});

describe('soil and biomes', () => {
  const { map } = generateMap({ ...TEST_PARAMS, seed: 'gamma' });

  it('gives every land tile a soil and a biome, and water none', () => {
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] === DRY) {
        expect(map.soil[i]).not.toBe(Soil.NONE);
        expect(map.biome[i]).not.toBe(Biome.NONE);
        expect(map.soilDepth[i]!).toBeGreaterThan(0);
      } else {
        expect(map.soil[i]).toBe(Soil.NONE);
        expect(map.biome[i]).toBe(Biome.NONE);
      }
    }
  });

  it('keeps forest below the tree line', () => {
    const forest: number[] = [Biome.BOREAL, Biome.PINE, Biome.BIRCH, Biome.MIXED, Biome.DECIDUOUS];
    for (let i = 0; i < map.count; i++) {
      // Sunny slopes count as warmer, as in the biome classification.
      const summer = map.temperature[i]! + map.seasonality[i]! + SUN_WARMING_C * (map.insolation[i]! - 1);
      if (forest.includes(map.biome[i]!)) expect(summer).toBeGreaterThanOrEqual(10);
    }
  });

  it('leaves broken arcs of end moraine at the edge of the ice, not closed rings', () => {
    const { map: game } = generateMap(GAME_PARAMS);
    const shares: number[] = [];
    let sand = 0;
    for (let i = 0; i < game.count; i++) {
      if (game.waterBody[i] !== DRY || game.iceFlux[i]! > 0) continue;
      if (game.soil[i] === Soil.OUTWASH) sand++;
      if (game.hasNeighbour(i, (j) => game.iceFlux[j]! > 0)) shares.push(game.moraine[i]!);
      else expect(game.moraine[i]).toBe(0);
    }
    const ridges = shares.filter((s) => s > 0);
    expect(ridges.length / shares.length).toBeGreaterThan(0.3);
    expect(ridges.length / shares.length).toBeLessThan(0.75);
    // Big where much ice arrived, small elsewhere.
    expect(Math.max(...ridges)).toBeGreaterThan(2 * Math.min(...ridges));
    expect(sand).toBeGreaterThan(20);
  });
});
