import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { BucketQueue, TypedMinHeap } from '../src/core/heap';
import { Ground } from '../src/core/people/ground';
import { simplified, trailLines } from '../src/core/people/trailLines';
import { noTrails, stepOf, type Trails, Ways } from '../src/core/people/trails';
import { Travel } from '../src/core/people/travel';
import { createRng } from '../src/core/rng';
import { TEST_PARAMS } from './testParams';

// The game's world on 5 km tiles, with squares of 500 m.
const { map } = generateMap(TEST_PARAMS);
const ground = new Ground(map, TEST_PARAMS, new Travel(map, TEST_PARAMS), 0.5);
const ways = new Ways(ground);
const land = Array.from({ length: ground.squares }, (_, i) => i).filter((i) => ground.going[i]! > 0);

/** A square on the biggest island, and others some way off that one can walk to from it. */
function start(): { from: number; others: number[] } {
  for (let k = Math.floor(land.length / 2); ; k++) {
    ways.sync(noTrails());
    ways.spread('time', [land[k]!], { boats: false });
    const others = land.filter((i) => ways.cost(i) > 4 && ways.cost(i) < 6);
    if (others.length > 500) return { from: land[k]!, others };
  }
}
const { from, others } = start();

/** People go along these ways year after year. */
function wornBy(journeys: () => Map<number, number>, times: number): Trails {
  let trails = noTrails();
  for (let k = 0; k < times; k++) {
    ways.sync(trails);
    trails = Ways.wear(trails, Ways.counted(journeys()));
  }
  ways.sync(trails);
  return trails;
}

describe('the bucket queue', () => {
  it('finds the same distances as a heap', () => {
    const rng = createRng('queue');
    const n = 2000;
    const edges = Array.from({ length: n }, () => Array.from({ length: 5 }, () => [Math.floor(n * rng.next()), 0.1 + (rng.next() < 0.02 ? 900 : 3) * rng.next()] as const));
    const distances = (pop: () => number, push: (i: number, d: number) => void, early: (d: number) => boolean) => {
      const dist = new Float64Array(n).fill(Infinity);
      dist[0] = 0;
      push(0, 0);
      const done = new Uint8Array(n);
      for (let i = pop(); i >= 0; i = pop()) {
        if (done[i]) continue;
        if (early(dist[i]!)) {
          push(i, dist[i]!);
          continue;
        }
        done[i] = 1;
        for (const [j, d] of edges[i]!) {
          if (dist[i]! + d >= dist[j]!) continue;
          dist[j] = dist[i]! + d;
          push(j, dist[j]!);
        }
      }
      return dist;
    };
    const heap = new TypedMinHeap(16);
    const queue = new BucketQueue();
    queue.reset(0.1);
    const a = distances(() => heap.pop(), (i, d) => heap.push(i, d), () => false);
    const b = distances(() => queue.pop(), (i, d) => queue.push(i, d), (d) => queue.early(d));
    expect(b).toEqual(a);
  });
});

describe('ways over the ground', () => {
  it('cost what the steps along them cost, the same there and back', () => {
    ways.sync(noTrails());
    const far = others.filter((_, k) => k % Math.ceil(others.length / 25) === 0);
    ways.spread('time', [from]);
    const there = far.map((i) => ways.cost(i));
    far.forEach((i, k) => {
      const way = ways.wayTo(i);
      expect(way[0]).toBe(from);
      expect(way.at(-1)).toBe(i);
      expect(ways.hours(way)).toBeCloseTo(there[k]!, 3);
    });
    far.forEach((i, k) => {
      ways.spread('time', [i], { goals: [from] });
      expect(ways.cost(from)).toBeCloseTo(there[k]!, 3);
    });
  });

  it('keep to dry land without a boat, and go by water with one', () => {
    ways.spread('time', [from], { boats: false });
    const walk = Float64Array.from(others, (i) => ways.cost(i));
    for (const i of others.slice(0, 50)) for (const k of ways.wayTo(i)) expect(k < ground.squares && ground.going[k]! > 0).toBe(true);
    ways.spread('time', [from]);
    others.forEach((i, k) => expect(ways.cost(i)).toBeLessThanOrEqual(walk[k]! + 1e-4));
    expect(land.filter((i) => ways.cost(i) < Infinity).length).toBeGreaterThan(0.95 * land.length);
  });
});

describe('trails', () => {
  const { width } = ground.grid;
  const apart = (i: number, j: number) => Math.hypot((ground.gridAt[i]! % width) - (ground.gridAt[j]! % width), Math.floor(ground.gridAt[i]! / width) - Math.floor(ground.gridAt[j]! / width));
  /** Share of the way to `i` that is also the way to `j`. */
  const together = (i: number, j: number) => {
    ways.spread('time', [from], { boats: false });
    const other = new Set(ways.wayTo(j));
    const way = ways.wayTo(i);
    return way.filter((k) => other.has(k)).length / way.length;
  };
  /** Two farms 2–3 km from each other, on the same side of the mountains: the way to both is mostly the same from the start. */
  const [a, b] = (() => {
    ways.sync(noTrails());
    for (const i of others) {
      const j = others.find((k) => Math.abs(apart(i, k) - 5) < 1);
      if (j !== undefined && together(i, j) > 0.5) return [i, j];
    }
    throw new Error('no neighbours');
  })();
  const homes = [a, b].map((node) => ({ node, journeys: 50 }));
  const journeys = () => {
    const traffic = new Map<number, number>();
    ways.spread('time', [from], { boats: false });
    ways.send(homes, traffic);
    return traffic;
  };

  it('make the way quicker little by little, and neighbours share it', () => {
    const shared = () => together(a, b);
    ways.sync(noTrails());
    const wild = shared();
    let before = ways.cost(a);
    let trails = noTrails();
    for (let k = 0; k < 6; k++) {
      trails = Ways.wear(trails, Ways.counted(journeys()));
      ways.sync(trails);
      ways.spread('time', [from], { boats: false });
      expect(ways.cost(a)).toBeLessThan(before);
      before = ways.cost(a);
    }
    expect(shared()).toBeGreaterThanOrEqual(wild);
    expect(shared()).toBeGreaterThan(0.6);
  });

  it('come little by little, however many people start using them at once', () => {
    let trails = noTrails();
    const traffic = Ways.counted(new Map([[8 * ground.gridAt[a]!, 500]]));
    const seen = Array.from({ length: 30 }, () => (trails = Ways.wear(trails, traffic)).use[0]!);
    seen.forEach((use, k) => k > 0 && expect(use).toBeGreaterThan(seen[k - 1]!));
    expect(seen[0]!).toBeLessThan(3);
    expect(seen[2]!).toBeLessThan(10);
    expect(seen[29]!).toBeGreaterThan(400);
  });

  it('grow over when nobody uses them', () => {
    let trails = wornBy(journeys, 25);
    expect(Math.max(...trails.use)).toBeGreaterThan(85);
    const all = trails.steps.length;
    for (let k = 0; k < 60; k++) trails = Ways.wear(trails, noTrails());
    expect(all).toBeGreaterThan(10);
    expect(trails.steps.length).toBe(0);
  });

  it('are drawn as lines from fork to fork, through the farms', () => {
    const trails = wornBy(journeys, 25);
    const { grid } = ground;
    const fixed = [from, a, b].map((i) => ground.gridAt[i]!);
    const lines = trailLines(trails, grid, fixed);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.length).toBeLessThan(trails.steps.length / 3);
    const ends = lines.flatMap((l) => [[l.points[0]!, l.points[1]!], [l.points.at(-2)!, l.points.at(-1)!]]);
    for (const c of fixed) {
      const [x, y] = [grid.x0 + (c % grid.width) * grid.cellKm, grid.y0 + Math.floor(c / grid.width) * grid.cellKm];
      expect(Math.min(...ends.map(([ex, ey]) => Math.hypot(ex! - x, ey! - y)))).toBeLessThan(1e-3);
    }
    for (const l of lines) {
      const fewer = simplified(l.points, 0.05);
      expect(fewer.length).toBeLessThanOrEqual(l.points.length);
      expect(fewer.slice(0, 2)).toEqual([...l.points.slice(0, 2)]);
      expect(fewer.slice(-2)).toEqual([...l.points.slice(-2)]);
    }
    expect(stepOf(grid, trails.steps[0]!).kind).toBe('land');
  });
});
