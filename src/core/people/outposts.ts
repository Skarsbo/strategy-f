/**
 * Places people live at for only part of the year: summer farms (setre) up in
 * the hills, where the women take the animals to fresh pasture while the grass
 * at home is saved for hay, and fishing stations by the best fishing grounds,
 * where men from farms all around row out in late winter. Farms go to the
 * one they have the shortest way to, if there is room. New ones turn up where enough farms
 * would like one; those nobody goes to any more fall into ruin.
 *
 * Figures are my own estimates (PLAN.md, step F).
 */

export type OutpostKind = 'summer' | 'fishing';

export interface OutpostInfo {
  id: OutpostKind;
  name: string;
  /** People don't go further than this (hours). */
  mostH: number;
  /** Journeys a farm makes there and back in a year. */
  journeys: number;
  /** So many farms without one within reach get themselves one; and how far around they look (km). */
  founders: number;
  lookKm: number;
  /** Room for so many farms. */
  room: number;
  /** As far from the next as this (km). */
  apartKm: number;
  /** New ones at each survey, at most, and one more for so many farms that want one. */
  atOnce: number;
  oneMoreFor: number;
}

export const OUTPOSTS: readonly OutpostInfo[] = [
  { id: 'summer', name: 'summer farm', mostH: 3.5, journeys: 14, founders: 4, lookKm: 9, room: 9, apartKm: 1.6, atOnce: 6, oneMoreFor: 30 },
  { id: 'fishing', name: 'fishing station', mostH: 9, journeys: 6, founders: 12, lookKm: 25, room: 120, apartKm: 5, atOnce: 3, oneMoreFor: 150 },
];
export const SUMMER = 0;
export const FISHING = 1;

export interface Outpost {
  id: number;
  /** Place in OUTPOSTS. */
  kind: number;
  tile: number;
  /** Where in the tile: number on the ground's grid. */
  at: number;
  founded: number;
  /** Farms that use it, and since when it has had none (surveys). */
  farms: number;
  empty: number;
}

/** What a farm would like to have: a summer farm, a fishing station. */
export type Wishes = readonly [boolean, boolean];

/** How good a tile is for each kind, 0–1, as things stand now (0: no use). */
export type Suits = (kind: number, tile: number) => number;

interface Asker {
  tile: number;
  /** Where the farm can go already, in hours; Infinity: nowhere. */
  hours: number;
}

/** Sites for new outposts of a kind: in the middle of those who have none, on the best ground for it within reach. */
export function newSites(kind: number, askers: readonly Asker[], taken: readonly number[], candidates: readonly number[], suits: Suits, pos: { xs: ArrayLike<number>; ys: ArrayLike<number> }): number[] {
  const info = OUTPOSTS[kind]!;
  const { xs, ys } = pos;
  const without = new Set(askers.filter((a) => a.hours === Infinity).map((a) => a.tile));
  const count = new Map<number, number>();
  for (const a of askers) if (a.hours === Infinity) count.set(a.tile, (count.get(a.tile) ?? 0) + 1);
  let left = askers.reduce((n, a) => n + (a.hours === Infinity ? 1 : 0), 0);
  const out: number[] = [];
  if (left < info.founders) return out;
  const most = info.atOnce + Math.floor(left / info.oneMoreFor);

  // Farms by squares as wide as they look, to find those around a tile.
  const cell = (x: number, y: number) => Math.floor(x / info.lookKm) * 4096 + Math.floor(y / info.lookKm);
  const cells = new Map<number, number[]>();
  for (const t of without) {
    const c = cell(xs[t]!, ys[t]!);
    const list = cells.get(c);
    if (list) list.push(t);
    else cells.set(c, [t]);
  }
  /** Farms that would use a tile, the nearer the likelier. */
  const users = (i: number) => {
    let n = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const t of cells.get(cell(xs[i]! + dx * info.lookKm, ys[i]! + dy * info.lookKm)) ?? []) {
          const km = Math.hypot(xs[t]! - xs[i]!, ys[t]! - ys[i]!);
          if (km < info.lookKm) n += count.get(t)! * (1 - km / info.lookKm);
        }
      }
    }
    return n;
  };
  const worth = new Map<number, number>();
  for (const i of candidates) {
    const good = suits(kind, i);
    if (good <= 0) continue;
    const n = users(i);
    // With distance counted, half of the founders' weight is enough.
    if (n >= info.founders / 2) worth.set(i, good * Math.min(n, 3 * info.founders));
  }
  const near = [...taken];
  while (out.length < most) {
    let best = -1;
    let top = 0;
    for (const [i, w] of worth) if (w > top) [best, top] = [i, w];
    if (best < 0) break;
    worth.delete(best);
    if (near.some((t) => Math.hypot(xs[t]! - xs[best]!, ys[t]! - ys[best]!) < info.apartKm)) continue;
    near.push(best);
    out.push(best);
    // Those around are served; the next one goes somewhere else.
    for (const i of [...worth.keys()]) if (Math.hypot(xs[i]! - xs[best]!, ys[i]! - ys[best]!) < 0.5 * info.lookKm) worth.delete(i);
    left -= info.founders;
    if (left < info.founders) break;
  }
  return out;
}
