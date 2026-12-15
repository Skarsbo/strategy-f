import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { DRY, OCEAN } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';
import { normalCdf, SeasonSim, WEEKS_PER_YEAR, weekLabel } from '../src/core/season';

const params = { ...DEFAULT_PARAMS, seed: 'gamma' };
const { map } = generateMap(params);
const land = [...Array(map.count).keys()].filter((i) => map.waterBody[i] === DRY);
const highest = land.reduce((a, b) => (map.ground[b]! > map.ground[a]! ? b : a));
/** Warmest land tile: low, south, coastal. */
const warmest = land.reduce((a, b) => (map.temperature[b]! > map.temperature[a]! ? b : a));

describe('seasons', () => {
  it('averages to the yearly climate without weather', () => {
    const sim = new SeasonSim(map, params, { weather: false, sun: false });
    const sum = new Float64Array(map.count);
    for (let w = 0; w < WEEKS_PER_YEAR; w++) {
      sim.step();
      for (const i of land) sum[i] = sum[i]! + sim.temperature[i]!;
    }
    for (const i of land.slice(0, 200)) expect(sum[i]! / WEEKS_PER_YEAR).toBeCloseTo(map.temperature[i]!, 1);
  });

  it('keeps snow on the highest peak all year and none on the warmest coast in summer', () => {
    const sim = new SeasonSim(map, params);
    sim.goToWeek(30);
    expect(sim.snowCover[highest]!).toBeGreaterThan(0.9);
    expect(sim.snow[warmest]!).toBe(0);
  });

  it('freezes the sea in a cold climate but not in the mild default', () => {
    const seaIce = (sim: SeasonSim, m = map) => {
      let ice = 0;
      let sea = 0;
      for (let i = 0; i < m.count; i++) {
        if (m.waterBody[i] !== OCEAN) continue;
        sea++;
        ice += sim.seaIce[i]!;
      }
      return ice / sea;
    };
    const mild = new SeasonSim(map, params);
    mild.goToWeek(8);
    expect(seaIce(mild)).toBe(0);

    const coldParams = { ...params, seaLevelTempC: -2, seasonalSwingC: 12, precipitationMm: 500 };
    const coldMap = generateMap(coldParams).map;
    const cold = new SeasonSim(coldMap, coldParams);
    cold.goToWeek(10);
    expect(seaIce(cold, coldMap)).toBeGreaterThan(0.5);
    cold.goToWeek(32);
    expect(seaIce(cold, coldMap)).toBe(0);
  });

  it('has more snow in late winter than in late summer', () => {
    const sim = new SeasonSim(map, params);
    const total = () => land.reduce((s, i) => s + sim.snowCover[i]!, 0);
    sim.goToWeek(9);
    const winter = total();
    sim.goToWeek(34);
    expect(winter).toBeGreaterThan(2 * total());
  });

  it('freezes some lakes in winter and none in summer', () => {
    const sim = new SeasonSim(map, params);
    const frozen = () => [...Array(map.count).keys()].filter((i) => sim.lakeIce[i]! > 0.5).length;
    sim.goToWeek(6);
    expect(frozen()).toBeGreaterThan(0);
    sim.goToWeek(30);
    expect(frozen()).toBe(0);
  });

  it('replays the same weather, and rewinding gives the same week', () => {
    const a = new SeasonSim(map, params);
    const b = new SeasonSim(map, params);
    a.goToWeek(20);
    b.goToWeek(40);
    b.goToWeek(20);
    expect(Array.from(b.snow)).toEqual(Array.from(a.snow));
    expect(Array.from(b.temperature)).toEqual(Array.from(a.temperature));
  });

  it('differs from year to year', () => {
    const sim = new SeasonSim(map, params);
    sim.goToWeek(5);
    const first = sim.temperature[warmest]!;
    for (let w = 0; w < WEEKS_PER_YEAR; w++) sim.step();
    expect(sim.year).toBe(2);
    expect(sim.shownWeek).toBe(5);
    expect(sim.temperature[warmest]!).not.toBeCloseTo(first, 3);
  });

  it('leafs out in spring and colours in autumn', () => {
    const sim = new SeasonSim(map, params);
    sim.goToWeek(2);
    expect(sim.growth[warmest]!).toBeLessThan(20);
    sim.goToWeek(28);
    expect(sim.growth[warmest]!).toBeGreaterThan(300);
    expect(sim.chill[warmest]!).toBeLessThan(5);
    sim.goToWeek(46);
    expect(sim.chill[warmest]!).toBeGreaterThan(100);
  });
});

describe('helpers', () => {
  it('normal CDF', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 3);
  });
  it('week labels', () => {
    expect(weekLabel(0)).toBe('early January');
    expect(weekLabel(10)).toBe('mid March');
    expect(weekLabel(51)).toBe('late December');
  });
});
