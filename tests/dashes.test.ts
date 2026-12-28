import { describe, expect, it } from 'vitest';
import { dashes, joined } from '../src/render/dashes';

describe('dashed lines', () => {
  it('cover their share of the line, bends and all', () => {
    const quads = dashes([{ points: [0, 0, 3, 0, 3, 4], period: 1, share: 0.4 }], 0.1);
    let length = 0;
    for (let k = 0; k < quads.length; k += 8) length += Math.hypot(quads[k + 2]! - quads[k]!, quads[k + 3]! - quads[k + 1]!);
    expect(length).toBeCloseTo(0.4 * 7, 6);
    // Half a dash at the beginning, then a gap.
    expect(quads.slice(0, 8)).toEqual([0, 0.05, 0.2, 0.05, 0.2, -0.05, 0, -0.05].map((v) => expect.closeTo(v, 6)));
    expect(quads[8]).toBeCloseTo(0.8, 6);
  });

  it('go straight on where lines meet, and lose none', () => {
    const lines = [[0, 0, 1, 0], [2, 0.1, 1, 0], [1, 0, 1, 1], [5, 5, 6, 5, 6, 6, 5, 5]].map((l) => Float32Array.from(l));
    const out = joined(lines).map((l) => Array.from(l, (v) => Math.round(v * 10) / 10));
    expect(out).toHaveLength(3);
    expect(out).toContainEqual([0, 0, 1, 0, 2, 0.1]);
    expect(out).toContainEqual([1, 0, 1, 1]);
  });
});
