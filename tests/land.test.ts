import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { DRY, OCEAN } from '../src/core/map';
import { growingDegreeDays, LAND_VALUES, LandValues, PERSON_MCAL } from '../src/core/people/land';
import { Wildlife } from '../src/core/wildlife';
import { GAME_PARAMS } from './testParams';

describe('what the land gives people', () => {
  const { map } = generateMap(GAME_PARAMS);
  const wildlife = new Wildlife(map, GAME_PARAMS);
  const land = new LandValues(map, GAME_PARAMS, wildlife);
  const dry: number[] = [];
  for (let i = 0; i < map.count; i++) if (map.waterBody[i] === DRY) dry.push(i);
  const mean = (tiles: number[], of: (i: number) => number) => tiles.reduce((s, i) => s + of(i), 0) / tiles.length;

  it('is deterministic, never negative, and within the scale', () => {
    const again = new LandValues(map, GAME_PARAMS, wildlife);
    for (const { id } of LAND_VALUES) {
      expect(again.value[id]).toEqual(land.value[id]);
      expect(land.value[id].every((v) => v >= 0)).toBe(true);
    }
    for (const id of ['farm', 'landing'] as const) expect(land.value[id].every((v) => v <= 1)).toBe(true);
    for (const share of [land.open, land.ploughable, land.shelter, land.freshWater]) expect(share.every((v) => v >= 0 && v <= 1.0001)).toBe(true);
  });

  it('counts degree-days like a sum over the year', () => {
    for (const [m, s] of [[7, 10], [2, 12], [-8, 10], [20, 5]] as const) {
      let sum = 0;
      for (let d = 0; d < 365; d++) sum += Math.max(0, m + s * Math.cos((2 * Math.PI * d) / 365) - 5);
      expect(Math.abs(growingDegreeDays(m, s, 5) - sum)).toBeLessThan(5);
    }
  });

  it('grows grain in the lowlands, not in the mountains', () => {
    const grown = dry.filter((i) => land.grainKgHa[i]! >= 300);
    expect(grown.length).toBeGreaterThan(dry.length * 0.1);
    // Barley ripened up to about 550–600 m in southern Norway.
    const highest = grown.reduce((h, i) => Math.max(h, map.ground[i]!), 0);
    expect(highest).toBeGreaterThan(350);
    expect(highest).toBeLessThan(850);
    // Medieval yields: some hundred kilos a hectare.
    const typical = mean(dry.filter((i) => map.ground[i]! < 200 && land.ploughable[i]! > 0.3), (i) => land.grainKgHa[i]!);
    expect(typical).toBeGreaterThan(400);
    expect(typical).toBeLessThan(900);
  });

  it('has little hay in the woods: a tile of forest keeps a cow or two', () => {
    const forest = dry.filter((i) => map.treeCover[i]! > 0.95 && map.ground[i]! < 300);
    expect(mean(forest, (i) => land.value.hay[i]! * land.tileKm2)).toBeLessThan(6);
    expect(land.value.hay.every((t) => t <= 110)).toBe(true);
  });

  it('puts landing places on sheltered sea coasts only', () => {
    let good = 0;
    for (let i = 0; i < map.count; i++) {
      if (land.value.landing[i]! <= 0) continue;
      expect(map.waterBody[i] === DRY && map.hasNeighbour(i, (j) => map.waterBody[j] === OCEAN)).toBe(true);
      if (land.value.landing[i]! >= 0.6) good++;
    }
    expect(good).toBeGreaterThan(20);
  });

  it('feeds few people by hunting alone', () => {
    let people = 0;
    for (const i of dry) people += land.value.hunting[i]! * land.tileKm2;
    const perKm2 = people / (dry.length * land.tileKm2);
    // Foragers without fish or crops: a few people per 100 km².
    expect(perKm2).toBeGreaterThan(0.01);
    expect(perKm2).toBeLessThan(0.15);
    expect(PERSON_MCAL).toBeGreaterThan(700);
  });

  it('finds excellent farm sites, but only on a small part of the land', () => {
    const share = (min: number) => dry.filter((i) => land.value.farm[i]! >= min).length / dry.length;
    expect(share(0.6)).toBeGreaterThan(0.005);
    expect(share(0.6)).toBeLessThan(0.15);
  });
});
