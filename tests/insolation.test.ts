import { describe, expect, it } from 'vitest';
import { slopeSunlight, sunDay, SunlightTable } from '../src/core/gen/insolation';

// Gradients are (east, south) in m/m: rising towards the north (gy < 0) means facing south.
const SOUTH_FACING = [0, -0.4] as const;
const NORTH_FACING = [0, 0.4] as const;

describe('insolation', () => {
  it('gives level ground exactly 1', () => {
    for (const week of [0, 13, 25, 40]) expect(slopeSunlight(sunDay(60, week), 0, 0)).toBeCloseTo(1, 6);
  });

  it('favours south-facing slopes, most in winter', () => {
    const summer = sunDay(60, 25);
    const winter = sunDay(60, 50);
    const sS = slopeSunlight(summer, ...SOUTH_FACING);
    const nS = slopeSunlight(summer, ...NORTH_FACING);
    const sW = slopeSunlight(winter, ...SOUTH_FACING);
    const nW = slopeSunlight(winter, ...NORTH_FACING);
    expect(sS).toBeGreaterThan(1);
    expect(nS).toBeLessThan(1);
    expect(sW / nW).toBeGreaterThan(sS / nS);
    // A steep north slope at 60° N gets almost only skylight in midwinter.
    expect(nW).toBeLessThan(0.4);
  });

  it('tabulates accurately', () => {
    const day = sunDay(60, 8);
    const table = new SunlightTable(day);
    for (const [gx, gy] of [[0, 0], [0.13, -0.27], [-0.4, 0.05], [0.71, 0.33]] as const) {
      expect(table.at(gx, gy)).toBeCloseTo(slopeSunlight(day, gx, gy), 2);
    }
  });

  it('treats east and west slopes alike', () => {
    const day = sunDay(60, 20);
    expect(slopeSunlight(day, 0.3, 0)).toBeCloseTo(slopeSunlight(day, -0.3, 0), 5);
  });

  it('has a weak sun in winter and none in polar night', () => {
    expect(sunDay(60, 25).strength).toBeCloseTo(1, 2);
    expect(sunDay(60, 51).strength).toBeLessThan(0.15);
    expect(sunDay(75, 51).level).toBe(0);
  });
});
