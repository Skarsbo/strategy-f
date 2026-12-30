import { describe, expect, it } from 'vitest';
import type { TrailLine } from '../src/core/people/trailLines';
import { dashes, joined, type Stretch, stretches } from '../src/render/dashes';

/** A line through these points; its squares are numbered by where they lie. */
const line = (points: number[], use = 10): TrailLine => ({ points: Float32Array.from(points), at: Int32Array.from({ length: points.length / 2 }, (_, k) => 1000 * points[2 * k + 1]! + points[2 * k]!), use });

function laid(s: Stretch, period: number, share: (use: number) => number, width = 0.1): number[] {
  const out: number[] = [];
  dashes(s, period, width, share, () => out);
  return out;
}

describe('dashed lines', () => {
  it('cover their share of the line, bends and all', () => {
    const quads = laid({ points: [0, 0, 3, 0, 3, 4], use: [1, 1] }, 1, () => 0.4);
    let length = 0;
    for (let k = 0; k < quads.length; k += 8) length += Math.hypot(quads[k + 2]! - quads[k]!, quads[k + 3]! - quads[k + 1]!);
    expect(length).toBeCloseTo(0.4 * 7, 6);
    // Half a dash at the beginning, then a gap.
    expect(quads.slice(0, 8)).toEqual([0, 0.05, 0.2, 0.05, 0.2, -0.05, 0, -0.05].map((v) => expect.closeTo(v, 6)));
    expect(quads[8]).toBeCloseTo(0.8, 6);
  });

  it('get longer where the trail is more used', () => {
    const quads = laid({ points: [0, 0, 5, 0, 10, 0], use: [2, 6] }, 1, (use) => use / 10);
    const lengths: number[] = [];
    for (let k = 0; k < quads.length; k += 8) lengths.push(quads[k + 2]! - quads[k]!);
    expect(lengths[1]).toBeCloseTo(0.2, 6);
    expect(lengths.at(-2)).toBeCloseTo(0.6, 6);
  });

  it('go straight on where lines meet, along the way as much used, and lose none', () => {
    const lines = [line([0, 0, 1, 0]), line([2, 0.1, 1, 0]), line([1, 0, 1, 1]), line([5, 5, 6, 5, 6, 6, 5, 5])];
    expect(joined(lines).map((c) => c.map((l) => lines.indexOf(l.line)))).toEqual([[0, 1], [2], [3]]);
    const busy = [line([0, 0, 1, 0], 500), line([1, 0, 2, 0], 10), line([1, 0, 2, 0.5], 480)];
    expect(joined(busy).map((c) => c.map((l) => busy.indexOf(l.line)))).toEqual([[0, 2], [1]]);
  });

  it('stay where they are when the line grows somewhere else', () => {
    const long = Array.from({ length: 400 }, (_, k) => [k, 0]).flat();
    const cut = (points: number[]) => stretches(joined([line(points)])[0]!, 20, 1, 0.01);
    const [before, after] = [cut(long), cut([...long, 400, 0, 401, 0, 402, 0])].map((all) => new Set(all.flatMap((s) => laid(s, 4, () => 0.5)).map((v) => v.toFixed(3))));
    const kept = [...before!].filter((v) => after!.has(v)).length;
    expect(cut(long).length).toBeGreaterThan(4);
    expect(kept / before!.size).toBeGreaterThan(0.75);
    // And nothing is lost by cutting.
    expect(cut(long).reduce((a, s) => a + s.points.at(-2)! - s.points[0]!, 0)).toBeCloseTo(399, 3);
  });
});
