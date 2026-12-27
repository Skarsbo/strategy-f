import { DRY, type HexMap, OCEAN } from '../map';
import { smoothstep } from '../math';
import type { Rng } from '../rng';

/** Old Norse-looking names for places, from what lies around them. */

const FIRST = ['Sand', 'Stor', 'Lang', 'Lis', 'Sel', 'Orre', 'Ulv', 'Ask', 'Lin', 'Ein', 'Hegg', 'Stein', 'Grøn', 'Kvit', 'Svart', 'Høg', 'Djup', 'Brei', 'Hest', 'Geit', 'Korn', 'Varg', 'Ørne', 'Rein', 'Elg', 'Tors', 'Frøy', 'Balders', 'Oks', 'Lamb', 'Gås', 'Laks', 'Aure', 'Rogn', 'Selje', 'Ospe', 'Furu', 'Gran', 'Eike', 'Alm', 'Torv', 'Leir', 'Gull', 'Raud', 'Blå', 'Kalv', 'Trane', 'Svane', 'Havre', 'Bygg', 'Vest', 'Aust', 'Nord', 'Sør', 'Mid', 'Over', 'Ny', 'Skarv', 'Terne', 'Mose', 'Lyng', 'Hassel', 'Bjør', 'Mår', 'Ravn', 'Falk', 'Hauk', 'Kråke', 'Skjer', 'Tang'];

/** A name for a place in this tile that isn't taken yet. */
export function placeName(map: HexMap, tile: number, taken: ReadonlySet<string>, rng: Rng): string {
  let sea = 0;
  let lake = 0;
  let river = map.flow[tile]!;
  let relief = 0;
  for (let d = 0; d < 6; d++) {
    const j = map.neighbors[tile * 6 + d]!;
    if (j < 0) continue;
    if (map.waterBody[j] === OCEAN) sea++;
    else if (map.waterBody[j] !== DRY) lake++;
    else {
      river = Math.max(river, map.flow[j]!);
      relief = Math.max(relief, Math.abs(map.ground[j]! - map.ground[tile]!));
    }
  }
  const trees = map.treeCover[tile]!;
  const ends: string[] = [];
  if (sea >= 4) ends.push('nes', 'øy', 'nes');
  else if (sea) ends.push('vik', 'våg', 'hamn', 'fjord', 'sund', ...(river > 5 ? ['os', 'os', 'os'] : []));
  if (lake) ends.push('vatn', 'sjø', 'vatn');
  if (!sea && river > 3) ends.push('foss', 'å', 'elv');
  if (!sea && relief > 60) ends.push('dal', 'li', 'berg', 'dal');
  if (!sea && !lake) ends.push(...(smoothstep(0.3, 0.7, trees) > rng.next() ? ['holt', 'skog', 'lund', 'rud'] : ['voll', 'mo', 'vang']), 'heim', 'stad', 'by', 'tveit');
  for (let k = 0; ; k++) {
    const first = FIRST[rng.int(0, FIRST.length - 1)]!;
    const end = ends[rng.int(0, ends.length - 1)]!;
    // Two of the same letter where the parts meet are enough.
    const name = first.at(-1) === end[0] && first.at(-2) === end[0] ? first + end.slice(1) : first + end;
    if (!taken.has(name)) return name;
    if (k > 200) return `${name} ${taken.size}`;
  }
}
