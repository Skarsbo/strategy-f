import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { hexToPixel, sizeForWidth } from '../src/core/hex';
import { RiverCourse } from '../src/core/riverGeometry';
import { GAME_PARAMS, TEST_PARAMS } from './testParams';

describe('river courses', () => {
  const { map } = generateMap({ ...TEST_PARAMS, seed: 'rivers' });
  const size = sizeForWidth(TEST_PARAMS.tileSizeKm);
  const course = new RiverCourse(map, size);
  const centre = (i: number) => hexToPixel(map.q[i]!, map.r[i]!, size);
  const apothem = (size * Math.sqrt(3)) / 2;
  const streams: number[] = [];
  for (let i = 0; i < map.count; i++) if (!map.isWater(i) && map.downstream[i]! >= 0) streams.push(i);

  it('keep to their tiles', () => {
    for (const i of streams) {
      const c = centre(i);
      const J = course.junction(i);
      expect(Math.hypot(J.x - c.x, J.y - c.y)).toBeLessThan(apothem);
      // Crossings lie on the shared edge: as far from one centre as from the other, and within the edge.
      const j = map.downstream[i]!;
      const d = centre(j);
      const X = course.crossing(i, j);
      const a = Math.hypot(X.x - c.x, X.y - c.y);
      expect(a).toBeCloseTo(Math.hypot(X.x - d.x, X.y - d.y), 6);
      expect(a).toBeLessThan(size);
    }
  });

  it('hide the six directions water can leave a tile in', () => {
    // Share of steps between junctions within 3° of a hex direction; 10 % if directions were even.
    let along = 0;
    for (const i of streams) {
      const a = course.junction(i);
      const b = course.junction(map.downstream[i]!);
      const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 360;
      const off = Math.abs(((deg + 30) % 60) - 30);
      if (off < 3) along++;
    }
    expect(along / streams.length).toBeLessThan(0.25);
  });
});

describe('waterfalls', () => {
  it('drop out of hanging valleys here and there', () => {
    const { map, stats } = generateMap(GAME_PARAMS);
    expect(stats.waterfalls).toBeGreaterThan(5);
    expect(stats.waterfalls).toBeLessThan(80);
    for (let i = 0; i < map.count; i++) {
      if (map.waterfall[i]! <= 0) continue;
      const j = map.downstream[i]!;
      expect(map.surface(i)).toBeGreaterThan(map.surface(j));
      expect(map.glacialErosion[j]!).toBeGreaterThan(map.glacialErosion[i]!);
    }
  });
});
