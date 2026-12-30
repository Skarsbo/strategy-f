import type { GroundGrid } from './ground';
import { stepOf, type Trails } from './trails';

/**
 * The trails as lines, to draw: from one fork, farm or end to the next, each with
 * how much it is used. The trails themselves are steps between small squares; here the
 * steps are joined up and the corners of the squares evened out.
 */
export interface TrailLine {
  /** x, y, x, y … (km). */
  points: Float32Array;
  /** The squares the points stand for (places on the grid): points move a little as trails change, these don't. */
  at: Int32Array;
  /** Journeys a year. */
  use: number;
}

/** Steps used less than this aren't worth a line (journeys a year). */
const FAINTEST = 2;
/** The corners are evened out over about this distance (km). */
const SMOOTHING_KM = 0.2;

/** `fixed`: places on the grid that the lines must go through exactly (farms, meeting places). */
export function trailLines(trails: Trails, grid: GroundGrid, fixed: Iterable<number>): TrailLine[] {
  // The squares on the trails, numbered as they turn up, and the steps between them.
  const number = new Map<number, number>();
  const at: number[] = [];
  const node = (c: number) => {
    let k = number.get(c);
    if (k === undefined) {
      number.set(c, (k = at.length));
      at.push(c);
    }
    return k;
  };
  const from: number[] = [];
  const to: number[] = [];
  const use: number[] = [];
  trails.steps.forEach((key, k) => {
    if (trails.use[k]! < FAINTEST) return;
    const step = stepOf(grid, key);
    if (step.kind !== 'land') return;
    from.push(node(step.a));
    to.push(node(step.b));
    use.push(trails.use[k]!);
  });
  const n = at.length;
  const near: number[][] = Array.from({ length: n }, () => []);
  for (let e = 0; e < use.length; e++) {
    near[from[e]!]!.push(e);
    near[to[e]!]!.push(e);
  }
  const other = (e: number, i: number) => (from[e] === i ? to[e]! : from[e]!);

  // Where three squares are joined all round, the least used side adds nothing to see.
  const hidden = new Uint8Array(use.length);
  for (let e = 0; e < use.length; e++) {
    const [a, b] = [from[e]!, to[e]!];
    for (const f of near[a]!) {
      if (f === e || use[f]! < use[e]! || hidden[f]) continue;
      const c = other(f, a);
      const g = near[c]!.find((x) => other(x, c) === b);
      if (g === undefined || use[g]! < use[e]! || hidden[g]) continue;
      hidden[e] = 1;
      break;
    }
  }
  for (let i = 0; i < n; i++) near[i] = near[i]!.filter((e) => !hidden[e]);

  const pinned = new Uint8Array(n);
  for (const c of fixed) {
    const k = number.get(c);
    if (k !== undefined) pinned[k] = 1;
  }
  let x = Float32Array.from(at, (c) => grid.x0 + (c % grid.width) * grid.cellKm);
  let y = Float32Array.from(at, (c) => grid.y0 + Math.floor(c / grid.width) * grid.cellKm);
  // Evened out over about the same distance whatever the size of the squares.
  const rounds = Math.max(1, Math.min(8, Math.round((SMOOTHING_KM / grid.cellKm) ** 2 / 3)));
  for (let r = 0; r < rounds; r++) {
    const [nx, ny] = [x.slice(), y.slice()];
    for (let i = 0; i < n; i++) {
      if (pinned[i] || near[i]!.length < 2) continue;
      let [sx, sy, w] = [0, 0, 0];
      for (const e of near[i]!) {
        const j = other(e, i);
        sx += use[e]! * x[j]!;
        sy += use[e]! * y[j]!;
        w += use[e]!;
      }
      nx[i] = (x[i]! + sx / w) / 2;
      ny[i] = (y[i]! + sy / w) / 2;
    }
    [x, y] = [nx, ny];
  }

  const lines: TrailLine[] = [];
  const drawn = new Uint8Array(use.length);
  const follow = (start: number, first: number) => {
    const points = [x[start]!, y[start]!];
    const squares = [at[start]!];
    let sum = 0;
    let steps = 0;
    let i = start;
    let e = first;
    for (;;) {
      drawn[e] = 1;
      sum += use[e]!;
      steps++;
      i = other(e, i);
      points.push(x[i]!, y[i]!);
      squares.push(at[i]!);
      if (near[i]!.length !== 2) break;
      const next = near[i]![0] === e ? near[i]![1]! : near[i]![0]!;
      if (drawn[next]) break;
      e = next;
    }
    lines.push({ points: Float32Array.from(points), at: Int32Array.from(squares), use: sum / steps });
  };
  for (let i = 0; i < n; i++) if (near[i]!.length !== 2) for (const e of near[i]!) if (!drawn[e]) follow(i, e);
  // What is left goes round in rings.
  for (let e = 0; e < use.length; e++) if (!drawn[e] && !hidden[e]) follow(from[e]!, e);
  return lines;
}

/** The points of a line that are needed to stay within `off` (km) of it (Douglas and Peucker). */
export function simplified(points: Float32Array, off: number): number[] {
  const n = points.length / 2;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const parts: [number, number][] = [[0, n - 1]];
  for (let part = parts.pop(); part; part = parts.pop()) {
    const [a, b] = part;
    const [ax, ay] = [points[2 * a]!, points[2 * a + 1]!];
    const [dx, dy] = [points[2 * b]! - ax, points[2 * b + 1]! - ay];
    const len = Math.hypot(dx, dy);
    let far = off;
    let k = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = [points[2 * i]! - ax, points[2 * i + 1]! - ay];
      const d = len > 1e-9 ? Math.abs(px * dy - py * dx) / len : Math.hypot(px, py);
      if (d > far) [k, far] = [i, d];
    }
    if (k < 0) continue;
    keep[k] = 1;
    parts.push([a, k], [k, b]);
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[2 * i]!, points[2 * i + 1]!);
  return out;
}
