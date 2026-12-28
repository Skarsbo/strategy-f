import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { pixelToHex, sizeForWidth } from '../src/core/hex';
import { Ground } from '../src/core/people/ground';
import { noTrails, Ways } from '../src/core/people/trails';
import { Travel } from '../src/core/people/travel';
import { wayLine } from '../src/render/lanes';
import { TEST_PARAMS } from './testParams';

describe('boat routes', () => {
  it('are drawn on the water, round the headlands', () => {
    const { map } = generateMap(TEST_PARAMS);
    const ground = new Ground(map, TEST_PARAMS, new Travel(map, TEST_PARAMS), 0.5);
    const ways = new Ways(ground);
    ways.sync(noTrails());
    const { grid } = ground;
    const water = grid.width * grid.height;
    const size = sizeForWidth(TEST_PARAMS.tileSizeKm);
    ways.spread('freight', [ground.shore[Math.floor(ground.shore.length / 2)]!]);
    let afloat = 0;
    for (let k = 0; k < ground.shore.length; k += Math.ceil(ground.shore.length / 200)) {
      const i = ground.shore[k]!;
      if (ways.cost(i) === Infinity) continue;
      const way = ways.wayTo(i).map((j) => ways.idOf(j));
      const line = wayLine(way, grid, map, size, TEST_PARAMS.tileSizeKm);
      for (let n = 0; n + 1 < way.length; n++) {
        if (way[n]! < water || way[n + 1]! < water) continue;
        for (let s = 0; s <= 1; s += 0.25) {
          const h = pixelToHex(line[2 * n]! + s * (line[2 * n + 2]! - line[2 * n]!), line[2 * n + 1]! + s * (line[2 * n + 3]! - line[2 * n + 1]!), size);
          expect(map.isWater(map.indexOf(h.q, h.r))).toBe(true);
          afloat++;
        }
      }
    }
    expect(afloat).toBeGreaterThan(1000);
  });
});
