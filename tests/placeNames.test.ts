import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { HexMap, OCEAN } from '../src/core/map';
import { forEachWithin } from '../src/core/neighbourhood';
import { findInlets } from '../src/core/people/inlets';
import { LandValues } from '../src/core/people/land';
import { Names } from '../src/core/people/placeNames';
import { DEFAULT_PARAMS } from '../src/core/params';
import { Resources } from '../src/core/resources';
import { createRng } from '../src/core/rng';
import { Wildlife } from '../src/core/wildlife';

/** Land all over, with water cut into it. */
function carved(radius: number, sea: (q: number, r: number) => boolean): HexMap {
  const map = new HexMap(radius);
  for (let i = 0; i < map.count; i++) if (sea(map.q[i]!, map.r[i]!)) map.waterBody[i] = OCEAN;
  return map;
}

describe('narrow waters', () => {
  it('finds a fjord, a sound, and neither in an open bay', () => {
    const [fjord, ...more] = findInlets(carved(30, (q, r) => r < -10 || (q >= 4 && q <= 6 && r < 8)), 1);
    expect(more).toHaveLength(0);
    expect(fjord!.kind).toBe('fjord');
    expect(fjord!.km).toBeGreaterThan(12);
    const [sound] = findInlets(carved(30, (q, r) => r < -10 || r > 10 || (q >= 4 && q <= 6)), 1);
    expect(sound!.kind).toBe('sound');
    expect(findInlets(carved(30, (_, r) => r < -10), 1)).toHaveLength(0);
  });
});

describe('names of places', () => {
  const p = { ...DEFAULT_PARAMS, seed: 'strategy' };
  const { map } = generateMap(p);
  const land = new LandValues(map, p, new Wildlife(map, p));
  const resources = new Resources(map, p);
  const names = new Names(map, p.tileSizeKm, land, resources, createRng('names'));

  it('follow what lies around', () => {
    const rng = createRng('places');
    let oaks = 0;
    for (let k = 0; k < 3000; k++) {
      const i = rng.int(0, map.count - 1);
      if (map.isWater(i)) continue;
      const name = names.place(i, new Set(), rng);
      const sea = map.hasNeighbour(i, (j) => map.waterBody[j] === OCEAN);
      if (/(vik|våg|hamn|nes|strand|sund|botn)$/.test(name)) expect(sea).toBe(true);
      if (/(dal|foss|berg)$/.test(name)) expect(sea).toBe(false);
      if (/^Sel|^Salt|^Sild/.test(name)) expect(sea).toBe(true);
      if (!name.startsWith('Eike') || sea) continue;
      oaks++;
      let near = 0;
      forEachWithin(map, i, 3, (j) => (near = Math.max(near, resources.richness.oak[j]!)));
      expect(near).toBeGreaterThan(0);
    }
    expect(oaks).toBeGreaterThan(10);
  });

  it('are the same for the same island, and never given twice', () => {
    const again = new Names(map, p.tileSizeKm, land, resources, createRng('names'));
    expect(again.waters.map((w) => w.name)).toEqual(names.waters.map((w) => w.name));
    expect(new Set(names.waters.map((w) => w.name)).size).toBe(names.waters.length);
    expect(names.waters.length).toBeGreaterThan(5);
    const tile = map.count >> 1;
    const taken = new Set<string>();
    for (let k = 0; k < 60; k++) taken.add(names.place(tile, taken, createRng(`p${k}`)));
    expect(taken.size).toBe(60);
  });
});
