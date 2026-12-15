import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { Biome } from '../src/core/gen/biome';
import { SUN_WARMING_C } from '../src/core/gen/insolation';
import { DRY } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';

describe('vegetation', () => {
  const { map } = generateMap({ ...DEFAULT_PARAMS, tilesAcross: 275, tileSizeKm: 2 });
  // The plants' summer: sunny slopes count warmer.
  const summer = (i: number) => map.temperature[i]! + map.seasonality[i]! + SUN_WARMING_C * (map.insolation[i]! - 1);

  it('gives every land tile tree shares that add up to one', () => {
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY) continue;
      expect(map.treeCover[i]!).toBeGreaterThanOrEqual(0);
      expect(map.treeCover[i]!).toBeLessThanOrEqual(1);
      expect(map.broadleaf[i]! + map.conifer[i]! + map.birch[i]!).toBeCloseTo(1, 5);
    }
  });

  it('changes tree cover gradually with the climate; sharply only where the ground does', () => {
    // Sharp edges are real where the ground changes: bogs, heath and rock; a steep
    // slope through the tree line (> 1 °C between neighbours); groundwater by a river.
    const waterTable = (i: number) => map.ground[i]! - map.water[i]!;
    const gradual = new Set<number>([Biome.TUNDRA, Biome.BOREAL, Biome.PINE, Biome.BIRCH, Biome.MIXED, Biome.DECIDUOUS, Biome.GRASSLAND, Biome.STEPPE]);
    let pairs = 0;
    let jumps = 0;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY || !gradual.has(map.biome[i]!)) continue;
      for (let d = 0; d < 3; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0 || map.waterBody[j] !== DRY || !gradual.has(map.biome[j]!)) continue;
        if (Math.abs(summer(i) - summer(j)) > 1 || Math.abs(waterTable(i) - waterTable(j)) > 2) continue;
        pairs++;
        if (Math.abs(map.treeCover[i]! - map.treeCover[j]!) > 0.5) jumps++;
      }
    }
    expect(pairs).toBeGreaterThan(5000);
    expect(jumps / pairs).toBeLessThan(0.01);
  });

  it('has birch at the tree line and broadleaf in the warm lowlands', () => {
    let birchHigh = 0;
    let nHigh = 0;
    let broadWarm = 0;
    let nWarm = 0;
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY || map.treeCover[i]! < 0.3) continue;
      const s = summer(i);
      if (s < 11.5) {
        nHigh++;
        birchHigh += map.birch[i]!;
      } else if (s > 15) {
        nWarm++;
        broadWarm += map.broadleaf[i]!;
      }
    }
    expect(birchHigh / nHigh).toBeGreaterThan(0.6);
    expect(broadWarm / nWarm).toBeGreaterThan(birchHigh / nHigh - 0.6);
    expect(broadWarm / nWarm).toBeGreaterThan(0.25);
  });
});
