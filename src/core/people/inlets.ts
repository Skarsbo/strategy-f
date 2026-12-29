import { hexToPixel, pixelToHex, sizeForWidth } from '../hex';
import { OCEAN, type HexMap } from '../map';
import { forEachWithin } from '../neighbourhood';

/**
 * The narrow waters of the coast, for names: fjords (one mouth, long and
 * narrow) and sounds (open at both ends, with land close on either side).
 */

export interface Inlet {
  kind: 'fjord' | 'sound';
  /** Sea tiles, and those down the middle, from the mouth inwards. */
  tiles: number[];
  line: number[];
  km: number;
}

/** Narrow water has land within this distance (km) in at least this share of the directions. */
const NEAR_KM = 6;
const ENCLOSED = 0.66;
const DIRECTIONS = 12;
/** Shorter fjords are only bays, and shorter sounds nothing to speak of (km). */
const FJORD_KM = 8;
const SOUND_KM = 3;
/** The waters this near the way in (km) belong to it. */
const ARM_KM = 3;
/** Openings narrower than this many tiles don't count as mouths. */
const SMALLEST_MOUTH = 2;

export function findInlets(map: HexMap, tileKm: number): Inlet[] {
  const size = sizeForWidth(tileKm);
  const narrow = new Uint8Array(map.count);
  for (let i = 0; i < map.count; i++) {
    if (map.waterBody[i] !== OCEAN) continue;
    const p = hexToPixel(map.q[i]!, map.r[i]!, size);
    let hit = 0;
    for (let k = 0; k < DIRECTIONS; k++) {
      const a = (2 * Math.PI * (k + 0.5)) / DIRECTIONS;
      for (let km = tileKm; km <= Math.max(NEAR_KM, tileKm); km += tileKm) {
        const h = pixelToHex(p.x + km * Math.cos(a), p.y + km * Math.sin(a), size);
        const j = map.indexOf(h.q, h.r);
        if (j < 0) break;
        if (map.waterBody[j] !== OCEAN) {
          hit++;
          break;
        }
      }
    }
    if (hit >= ENCLOSED * DIRECTIONS) narrow[i] = 1;
  }

  const found: Inlet[] = [];
  const seen = new Uint8Array(map.count);
  for (let s = 0; s < map.count; s++) {
    if (!narrow[s] || seen[s]) continue;
    const tiles = flood(map, s, (j) => narrow[j] === 1 && !seen[j]);
    for (const i of tiles) seen[i] = 1;
    const inside = new Set(tiles);
    // Where it opens to wider water: the tiles just outside, in pieces.
    const outside = new Set<number>();
    for (const i of tiles) forNeighbours(map, i, (j) => map.waterBody[j] === OCEAN && !inside.has(j) && outside.add(j));
    const mouths: number[][] = [];
    const left = new Set(outside);
    for (const o of outside) {
      if (!left.has(o)) continue;
      const mouth = flood(map, o, (j) => left.has(j));
      for (const j of mouth) left.delete(j);
      if (mouth.length >= SMALLEST_MOUTH || tileKm > 2) mouths.push(mouth);
    }
    if (!mouths.length) continue;
    mouths.sort((a, b) => b.length - a.length);
    const at = (mouth: readonly number[]) => tiles.filter((i) => mouth.some((m) => beside(map, i, m)));
    let free = tiles;
    const take = (kind: Inlet['kind'], line: number[]) => {
      const near = new Set(line);
      for (let k = 0; k < Math.max(1, Math.round(ARM_KM / tileKm)); k++) for (const i of [...near]) forNeighbours(map, i, (j) => inside.has(j) && near.add(j));
      found.push({ kind, tiles: free.filter((i) => near.has(i)), line, km: line.length * tileKm });
      free = free.filter((i) => !near.has(i));
    };
    const through = mouths.length > 1 ? wayIn(map, inside, at(mouths[0]!), new Set(at(mouths[1]!))) : [];
    const passing = new Set(through);
    // The far end of a fjord is a long way from any open water; the middle of a long sound is that too, but on the way through.
    const inwards = wayIn(map, inside, mouths.flatMap(at), null);
    if (inwards.length * tileKm >= FJORD_KM && !within(map, inwards.at(-1)!, passing, Math.round(ARM_KM / tileKm))) take('fjord', inwards);
    if (through.length * tileKm >= SOUND_KM && through.filter((i) => free.includes(i)).length > through.length / 2) take('sound', through);
  }
  return found.sort((a, b) => b.km - a.km);
}

function forNeighbours(map: HexMap, i: number, fn: (j: number) => void): void {
  for (let d = 0; d < 6; d++) {
    const j = map.neighbors[i * 6 + d]!;
    if (j >= 0) fn(j);
  }
}

function beside(map: HexMap, i: number, j: number): boolean {
  for (let d = 0; d < 6; d++) if (map.neighbors[i * 6 + d] === j) return true;
  return false;
}

/** Whether one of `tiles` lies within this many steps. */
function within(map: HexMap, i: number, tiles: ReadonlySet<number>, steps: number): boolean {
  let hit = false;
  if (tiles.size) forEachWithin(map, i, steps, (j) => (hit ||= tiles.has(j)));
  return hit;
}

function flood(map: HexMap, from: number, ok: (j: number) => boolean): number[] {
  const out = [from];
  const seen = new Set(out);
  for (let k = 0; k < out.length; k++) {
    forNeighbours(map, out[k]!, (j) => {
      if (seen.has(j) || !ok(j)) return;
      seen.add(j);
      out.push(j);
    });
  }
  return out;
}

/** The shortest way from some tiles to the innermost one, or to the first of `goals`. */
function wayIn(map: HexMap, inside: ReadonlySet<number>, from: readonly number[], goals: ReadonlySet<number> | null): number[] {
  const prev = new Map<number, number>(from.map((i) => [i, -1]));
  const queue = [...from];
  let end = queue[0]!;
  for (let k = 0; k < queue.length; k++) {
    end = queue[k]!;
    if (goals?.has(end)) break;
    forNeighbours(map, end, (j) => {
      if (!inside.has(j) || prev.has(j)) return;
      prev.set(j, end);
      queue.push(j);
    });
  }
  const line: number[] = [];
  for (let i = end; i >= 0; i = prev.get(i)!) line.push(i);
  return line.reverse();
}
