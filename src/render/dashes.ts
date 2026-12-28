import { Mesh, MeshGeometry, Texture } from 'pixi.js';

/** A line to dash: points (x, y, x, y, …), the length of dash and gap together, and the share of it that is dash. */
export interface Dashed {
  points: readonly number[];
  period: number;
  share: number;
}

/**
 * Join lines that meet end to end into longer ones, going on as straight as possible where several
 * meet, so that dashes run on past the forks.
 */
export function joined(lines: readonly Float32Array[]): Float32Array[] {
  // An end is 2 × line, + 1 for the far end.
  const meeting = new Map<string, number[]>();
  const point = (end: number, n: number) => {
    const p = lines[end >> 1]!;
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
    const pairs: [number, number, number][] = [];
    for (let i = 0; i < ends.length; i++) for (let j = 0; j < i; j++) pairs.push([Math.cos(away[i]! - away[j]!), ends[i]!, ends[j]!]);
    pairs.sort((a, b) => a[0] - b[0]);
    for (const [cos, a, b] of pairs) {
      if (cos > 0 || next[a]! >= 0 || next[b]! >= 0) continue;
      next[a] = b;
      next[b] = a;
    }
  }
  const out: Float32Array[] = [];
  const done = new Uint8Array(lines.length);
  const follow = (start: number) => {
    const points: number[] = [];
    for (let end = start; end >= 0 && !done[end >> 1]; end = next[end ^ 1]!) {
      done[end >> 1] = 1;
      const n = lines[end >> 1]!.length / 2;
      for (let k = points.length ? 1 : 0; k < n; k++) points.push(...point(end, k));
    }
    out.push(Float32Array.from(points));
  };
  for (let end = 0; end < next.length; end++) if (next[end]! < 0 && !done[end >> 1]) follow(end);
  // What is left goes round in rings.
  for (let l = 0; l < lines.length; l++) if (!done[l]) follow(2 * l);
  return out;
}

/**
 * The corners (x, y) of a four-sided piece for every dash, or part of one between two points. The
 * period gives a little so that every line begins and ends with half a dash.
 */
export function dashes(lines: Iterable<Dashed>, width: number): number[] {
  const out: number[] = [];
  for (const { points, period, share } of lines) {
    let length = 0;
    for (let k = 2; k < points.length; k += 2) length += Math.hypot(points[k]! - points[k - 2]!, points[k + 1]! - points[k - 1]!);
    if (!length) continue;
    const step = length / Math.max(1, Math.round(length / period));
    const half = (share * step) / 2;
    let along = 0;
    for (let k = 2; k < points.length; k += 2) {
      const [ax, ay] = [points[k - 2]!, points[k - 1]!];
      const d = Math.hypot(points[k]! - ax, points[k + 1]! - ay);
      if (!d) continue;
      const [ux, uy] = [(points[k]! - ax) / d, (points[k + 1]! - ay) / d];
      const [nx, ny] = [(-uy * width) / 2, (ux * width) / 2];
      for (let n = Math.ceil((along - half) / step); n * step - half < along + d; n++) {
        const from = Math.max(0, n * step - half - along);
        const to = Math.min(d, n * step + half - along);
        if (to <= from) continue;
        const [fx, fy, tx, ty] = [ax + from * ux, ay + from * uy, ax + to * ux, ay + to * uy];
        out.push(fx + nx, fy + ny, tx + nx, ty + ny, tx - nx, ty - ny, fx - nx, fy - ny);
      }
      along += d;
    }
  }
  return out;
}

/** Any number of dashed lines of one width and colour, drawn as one mesh: there can be a hundred thousand dashes. */
export class DashMesh {
  readonly mesh = new Mesh({ geometry: new MeshGeometry({}), texture: Texture.WHITE });

  constructor(color: number, alpha: number) {
    this.mesh.tint = color;
    this.mesh.alpha = alpha;
    this.mesh.visible = false;
  }

  set(lines: Iterable<Dashed>, width: number): void {
    const positions = Float32Array.from(dashes(lines, width));
    const n = positions.length / 8;
    this.mesh.visible = n > 0;
    if (!n) return;
    const indices = new Uint32Array(6 * n);
    for (let k = 0; k < n; k++) indices.set([4 * k, 4 * k + 1, 4 * k + 2, 4 * k, 4 * k + 2, 4 * k + 3], 6 * k);
    const old = this.mesh.geometry;
    this.mesh.geometry = new MeshGeometry({ positions, indices });
    old.destroy(true);
  }

  clear(): void {
    this.mesh.visible = false;
  }
}
