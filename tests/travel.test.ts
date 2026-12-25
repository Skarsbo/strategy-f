import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { Biome } from '../src/core/gen/biome';
import { hexDistance } from '../src/core/hex';
import { DRY, OCEAN } from '../src/core/map';
import { LandValues } from '../src/core/people/land';
import { daylightHours, fordHours, snowGoing, Travel } from '../src/core/people/travel';
import { SeasonSim } from '../src/core/season';
import { Wildlife } from '../src/core/wildlife';
import { GAME_PARAMS } from './testParams';

const { map } = generateMap(GAME_PARAMS);
const land = new LandValues(map, GAME_PARAMS, new Wildlife(map, GAME_PARAMS));
const summer = new Travel(map, GAME_PARAMS);
const winter = new Travel(map, GAME_PARAMS);
const sim = new SeasonSim(map, GAME_PARAMS);
sim.goToWeek(7);
winter.setSeason(sim);

const all = [...Array(map.count).keys()];
const dry = all.filter((i) => map.waterBody[i] === DRY);
/** Good landing places spread around the coasts, on the main island and others. */
const landings = all.filter((i) => land.value.landing[i]! >= 0.6);
const homes = landings.filter((_, k) => k % Math.ceil(landings.length / 12) === 0);
const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]!;
const km = (a: number, b: number) => hexDistance({ q: map.q[a]!, r: map.r[a]! }, { q: map.q[b]!, r: map.r[b]! });
/** The furthest one gets from a tile in a day (km). */
const dayKm = (t: Travel, mode: Parameters<Travel['reach']>[0], from: number) => {
  const r = t.reach(mode, from, 1);
  return all.reduce((far, i) => (r.days[i]! <= 1 ? Math.max(far, km(from, i)) : far), 0);
};

describe('travel', () => {
  it('takes longer in deep snow and over big rivers, never less', () => {
    for (let d = 0; d < 2; d += 0.05) expect(snowGoing(d + 0.05)).toBeLessThanOrEqual(snowGoing(d));
    expect(snowGoing(0)).toBe(1);
    // Knee-deep snow: well under a mile an hour uphill, a mile or so on the level.
    expect(5 * snowGoing(0.5)).toBeGreaterThan(1);
    expect(5 * snowGoing(0.5)).toBeLessThan(2);
    for (let q = 0; q < 60; q += 0.5) expect(fordHours(q + 0.5)).toBeGreaterThanOrEqual(fordHours(q));
    expect(fordHours(0.1)).toBe(0);
  });

  it('has short days in winter', () => {
    expect(daylightHours(60, 50.5)).toBeCloseTo(5.5, 0);
    expect(daylightHours(60, 24.5)).toBeCloseTo(18.5, 0);
  });

  it('gives every step on foot a sensible time, slower uphill than down', () => {
    let up = 0;
    let down = 0;
    for (const i of dry) {
      for (let d = 0; d < 6; d++) {
        const h = summer.hours('foot', i, d);
        const j = map.neighbors[i * 6 + d]!;
        if (j < 0 || map.isWater(j)) {
          expect(h).toBe(Infinity);
          continue;
        }
        expect(h).toBeGreaterThan(1 / 6);
        if (h === Infinity) continue;
        expect(h).toBeLessThan(12);
        if (map.ground[j]! > map.ground[i]! + 50) {
          up += h;
          down += summer.hours('foot', j, (d + 3) % 6);
        }
      }
    }
    expect(up).toBeGreaterThan(down * 1.1);
  });

  it('gets 15–30 km a day through the wild on foot', () => {
    // On medieval roads 30–40 km.
    const far = median(homes.map((h) => dayKm(summer, 'foot', h)));
    expect(far).toBeGreaterThan(15);
    expect(far).toBeLessThan(30);
  });

  it('makes water the quick way: a day’s rowing 35–60 km, a day’s sailing 60–130 km', () => {
    const row = median(homes.map((h) => dayKm(summer, 'boat', h)));
    expect(row).toBeGreaterThan(35);
    expect(row).toBeLessThan(60);
    const sail = median(homes.map((h) => dayKm(summer, 'ship', h)));
    expect(sail).toBeGreaterThan(60);
    expect(sail).toBeLessThan(130);
  });

  it('is slow on foot in the snowy highlands in winter, and quicker on skis', () => {
    const high = dry.filter((i) => map.ground[i]! > 500 && map.biome[i] !== Biome.ICE);
    const speed = (t: Travel, mode: 'foot' | 'ski') => median(high.map((i) => t.speed(mode, i)));
    expect(speed(winter, 'foot')).toBeLessThan(0.6 * speed(summer, 'foot'));
    expect(speed(winter, 'ski')).toBeGreaterThan(1.8 * speed(winter, 'foot'));
    // Without snow the skis are no use.
    for (const i of high.slice(0, 200)) expect(summer.speed('ski', i)).toBe(summer.speed('foot', i));
  });

  it('crosses frozen lakes on foot in winter, by boat in summer', () => {
    const frozen = all.filter((i) => map.isLake(i) && winter.iceBears(i));
    expect(frozen.length).toBeGreaterThan(50);
    for (const i of frozen) {
      expect(winter.going(i)).toBeGreaterThan(0);
      expect(summer.going(i)).toBe(0);
      expect(summer.speed('boat', i)).toBeGreaterThan(0);
      for (let d = 0; d < 6; d++) {
        const j = map.neighbors[i * 6 + d]!;
        if (j >= 0 && map.isLake(j)) expect(winter.hours('boat', i, d)).toBe(Infinity);
      }
    }
  });

  it('works out the quickest way there, tile by tile', () => {
    const from = homes[0]!;
    for (const mode of ['foot', 'boat', 'ship'] as const) {
      const reach = summer.reach(mode, from);
      expect(reach.days[from]).toBe(0);
      for (const i of all) {
        if (i % 997 !== 0 || reach.days[i] === Infinity) continue;
        const way = summer.route(reach, i);
        expect(way[0]!.tile).toBe(from);
        expect(way.at(-1)!.tile).toBe(i);
        let days = 0;
        for (let k = 1; k < way.length; k++) {
          const d = map.directionTo(way[k - 1]!.tile, way[k]!.tile);
          expect(d).toBeGreaterThanOrEqual(0);
          // Once ashore, people don't get their boat back.
          if (way[k - 1]!.onFoot) expect(way[k]!.onFoot).toBe(true);
          if (mode === 'foot') days += summer.hours('foot', way[k - 1]!.tile, d) / summer.hoursPerDay('foot');
        }
        if (mode === 'foot') expect(reach.days[i]).toBeCloseTo(days, 3);
      }
    }
  });

  it('reaches other islands only over water', () => {
    const from = homes[0]!;
    const onFoot = summer.reach('foot', from);
    const byShip = summer.reach('ship', from);
    const overseas = dry.filter((i) => onFoot.days[i] === Infinity && byShip.days[i]! < Infinity);
    expect(overseas.length).toBeGreaterThan(100);
    expect(all.some((i) => map.waterBody[i] === OCEAN && onFoot.days[i]! < Infinity)).toBe(false);
  });

  it('works out a season once, and goes back to the summer', () => {
    const t = new Travel(map, GAME_PARAMS);
    const before = homes.map((i) => t.speed('foot', i));
    t.setSeason(sim);
    t.setSeason(null);
    expect(homes.map((i) => t.speed('foot', i))).toEqual(before);
  });
});
