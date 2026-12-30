import { simplified, type TrailLine } from '../core/people/trailLines';

/** Lines joined end to end, in the order and direction one follows them. */
export type Chain = { line: TrailLine; back: boolean }[];

/** A stretch to dash: points (x, y, x, y, …), and how much each piece between two of them is used. */
export interface Stretch {
  points: readonly number[];
  use: readonly number[];
}

/** Lines much more or less used are joined less gladly: a trail e times busier counts like a bend of so much (cosine). */
const UNLIKE = 1;

/**
 * Join lines that meet end to end into longer ones, going on as straight as possible and along the ways
 * as much used where several meet, so that dashes run on past the forks.
 */
export function joined(lines: readonly TrailLine[]): Chain[] {
  // An end is 2 × line, + 1 for the far end.
  const meeting = new Map<string, number[]>();
  const point = (end: number, n: number) => {
    const p = lines[end >> 1]!.points;
    const k = end & 1 ? p.length - 2 - 2 * n : 2 * n;
    return [p[k]!, p[k + 1]!] as const;
  };
  lines.forEach((_, l) => {
    for (const end of [2 * l, 2 * l + 1]) {
      const key = point(end, 0).join();
      const ends = meeting.get(key);
      if (ends) ends.push(end);
      else meeting.set(key, [end]);
    }
  });
  const next = new Int32Array(2 * lines.length).fill(-1);
  for (const ends of meeting.values()) {
    const away = ends.map((e) => {
      const [a, b] = [point(e, 0), point(e, 1)];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const use = ends.map((e) => Math.log(lines[e >> 1]!.use));
    const pairs: [number, number, number][] = [];
    for (let i = 0; i < ends.length; i++) {
      for (let j = 0; j < i; j++) {
        const bend = Math.cos(away[i]! - away[j]!);
        if (bend <= 0) pairs.push([bend + UNLIKE * Math.abs(use[i]! - use[j]!), ends[i]!, ends[j]!]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    for (const [, a, b] of pairs) {
      if (next[a]! >= 0 || next[b]! >= 0) continue;
      next[a] = b;
      next[b] = a;
    }
  }
  const out: Chain[] = [];
  const done = new Uint8Array(lines.length);
  const follow = (start: number) => {
    const chain: Chain = [];
    for (let end = start; end >= 0 && !done[end >> 1]; end = next[end ^ 1]!) {
      done[end >> 1] = 1;
      chain.push({ line: lines[end >> 1]!, back: (end & 1) === 1 });
    }
    out.push(chain);
  };
  for (let end = 0; end < next.length; end++) if (next[end]! < 0 && !done[end >> 1]) follow(end);
  // What is left goes round in rings.
  for (let l = 0; l < lines.length; l++) if (!done[l]) follow(2 * l);
  return out;
}

/** A number for a square that has nothing to do with where it lies. */
function lot(square: number): number {
  let h = Math.imul(square ^ (square >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

/**
 * Cut a chain into stretches that are dashed one by one, so that a change somewhere moves the
 * dashes nearby only. The cuts are at squares drawn by lot: those with the highest number among all within `apart`
 * points to either side. Pieces used less than `least` are left out; points not needed to stay within `off` km too.
 */
export function stretches(chain: Chain, apart: number, least: number, off: number): Stretch[] {
  if (chain.every(({ line }) => line.use < least)) return [];
  const lots: number[] = [];
  for (const { line, back } of chain) {
    const n = line.at.length;
    for (let k = lots.length ? 1 : 0; k < n; k++) lots.push(lot(line.at[back ? n - 1 - k : k]!));
  }
  const cutAt = (i: number) => {
    if (i < apart || i >= lots.length - apart) return false;
    for (let d = 1; d <= apart; d++) if (lots[i - d]! >= lots[i]! || lots[i + d]! > lots[i]!) return false;
    return true;
  };
  const out: Stretch[] = [];
  let points: number[] = [];
  let use: number[] = [];
  const end = () => {
    if (use.length) out.push({ points, use });
    [points, use] = [[], []];
  };
  const add = (piece: number[], of: number) => {
    const p = simplified(Float32Array.from(piece), off);
    for (let k = points.length ? 2 : 0; k < p.length; k++) points.push(p[k]!);
    for (let k = 2; k < p.length; k += 2) use.push(of);
  };
  let i = 0;
  for (const { line, back } of chain) {
    const n = line.at.length;
    if (line.use < least) {
      end();
      i += n - 1;
      continue;
    }
    let piece: number[] = [];
    for (let k = 0; k < n; k++) {
      const m = back ? n - 1 - k : k;
      piece.push(line.points[2 * m]!, line.points[2 * m + 1]!);
      if (k > 0) i++;
      if (k === 0 || k === n - 1 || !cutAt(i)) continue;
      add(piece, line.use);
      end();
      piece = piece.slice(-2);
    }
    add(piece, line.use);
    if (cutAt(i)) end();
  }
  end();
  return out;
}

/**
 * Lay dashes along a stretch: for every one, or part of one between two points, a four-sided piece (its corners, x, y) goes to
 * `out(use)`. Dash and gap together are about `period` long, a little more or less so that the
 * stretch begins and ends with half a dash; `share(use)` of it is dash.
 */
export function dashes({ points, use }: Stretch, period: number, width: number, share: (use: number) => number, out: (use: number) => number[] | null): void {
  const along = [0];
  for (let k = 2; k < points.length; k += 2) along.push(along.at(-1)! + Math.hypot(points[k]! - points[k - 2]!, points[k + 1]! - points[k - 1]!));
  const length = along.at(-1)!;
  if (!length) return;
  const count = Math.max(1, Math.round(length / period));
  const step = length / count;
  let first = 0;
  for (let n = 0; n <= count; n++) {
    const middle = n * step;
    while (first < use.length - 1 && along[first + 1]! < middle) first++;
    const to = out(use[first]!);
    if (!to) continue;
    const half = (share(use[first]!) * step) / 2;
    let k = first;
    while (k > 0 && along[k]! > middle - half) k--;
    for (; k < use.length && along[k]! < middle + half; k++) {
      const d = along[k + 1]! - along[k]!;
      const a = Math.max(0, middle - half - along[k]!);
      const b = Math.min(d, middle + half - along[k]!);
      if (b <= a) continue;
      const [ax, ay] = [points[2 * k]!, points[2 * k + 1]!];
      const [ux, uy] = [(points[2 * k + 2]! - ax) / d, (points[2 * k + 3]! - ay) / d];
      const [nx, ny] = [(-uy * width) / 2, (ux * width) / 2];
      const [fx, fy, tx, ty] = [ax + a * ux, ay + a * uy, ax + b * ux, ay + b * uy];
      to.push(fx + nx, fy + ny, tx + nx, ty + ny, tx - nx, ty - ny, fx - nx, fy - ny);
    }
  }
}
