import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { applyShorelines } from '../src/core/gen/shoreline';
import { Soil } from '../src/core/gen/soil';
import { hexToPixel } from '../src/core/hex';
import { DRY, HexMap, OCEAN } from '../src/core/map';
import { TEST_PARAMS } from './testParams';

/** A low island 200 km across under a 1.5 km ice cap, in a sea; 5 km tiles. */
function icedIsland(): HexMap {
  const map = new HexMap(40);
  for (let i = 0; i < map.count; i++) {
    const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, 5 / Math.sqrt(3));
    const d = Math.hypot(x, y);
    const land = d < 100;
    map.ground[i] = land ? 5 + (100 - d) * 2 : -100;
    map.waterBody[i] = land ? DRY : OCEAN;
    map.water[i] = land ? map.ground[i]! : 0;
    map.iceThickness[i] = land ? 1500 * Math.sqrt(1 - d / 100) : 0;
  }
  return map;
}

describe('old shorelines', () => {
  it('floods the land the ice pushed down, from the sea inwards', () => {
    const map = icedIsland();
    applyShorelines(map, { tileSizeKm: 5 });
    const coast = map.indexOf(19, 0); // ~95 km out, a few metres up
    const centre = map.indexOf(0, 0);
    expect(map.marineLimit[centre]!).toBeGreaterThan(map.marineLimit[coast]!);
    expect(map.marineLimit[coast]!).toBeGreaterThan(20);
    expect(map.postglacialSea[coast]).toBe(1);
    expect(map.postglacialSea[centre]).toBe(0);
    for (let i = 0; i < map.count; i++) {
      if (map.postglacialSea[i]) expect(map.ground[i]!).toBeLessThan(map.marineLimit[i]!);
    }
    // No ice, no raised shores.
    map.iceThickness.fill(0);
    applyShorelines(map, { tileSizeKm: 5 });
    expect(map.postglacialSea.every((v) => v === 0)).toBe(true);
  });

  it('leaves marine clay and old beaches below the old shoreline after a cold ice age', () => {
    // The 275 km world's ice caps are small, so the old shoreline is low (~30 m) and marine clay is rare.
    const { map } = generateMap({ ...TEST_PARAMS, seed: 'beta', iceAgeCoolingC: 14 });
    let clay = 0;
    let beach = 0;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
      if (map.soil[i] === Soil.MARINE_CLAY) clay++;
      if (map.soil[i] === Soil.BEACH) beach++;
      if (map.soil[i] === Soil.MARINE_CLAY || map.soil[i] === Soil.BEACH) expect(map.postglacialSea[i]).toBe(1);
    }
    expect(clay).toBeGreaterThan(0);
    expect(beach).toBeGreaterThan(0);
  });
});
