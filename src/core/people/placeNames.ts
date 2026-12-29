import { hexToPixel, sizeForWidth } from '../hex';
import { DRY, type HexMap, OCEAN } from '../map';
import { clamp01, smoothstep } from '../math';
import { forEachWithin } from '../neighbourhood';
import { Rock } from '../gen/geology';
import { Soil } from '../gen/soil';
import type { Resources, ResourceId } from '../resources';
import type { Rng } from '../rng';
import { SPECIES_BY_ID, type SpeciesId } from '../wildlife';
import { findInlets, type Inlet } from './inlets';
import type { LandValues } from './land';

/**
 * Old Norse-looking names, from what lies around: oaks in Eike-, a salmon
 * river in Laks-, a sound in -sund. Each part is drawn by lot among those that
 * fit, the more fitting the likelier.
 */

/** What there is around a tile; shares and strengths 0–1. */
interface Surroundings {
  soil(...of: number[]): number;
  rock(...of: number[]): number;
  animal(id: SpeciesId): number;
  richness(id: ResourceId): number;
  /** 1 by the sea. */
  sea: number;
  trees: number;
  broadleaf: number;
  conifer: number;
  birch: number;
  grain: number;
  /** Highest ground nearby above the tile, and the tile's own altitude (m). */
  hills: number;
  altitude: number;
  shelter: number;
  waterfall: number;
  river: number;
  /** Where on the island: −1 to 1, west to east and north to south. */
  east: number;
  south: number;
}

/** What names are made of within this distance (km). */
const AROUND_KM = 3;
/** Names that fit anywhere; kept few and light, so that most names say something. */
const PLAIN = 0.12;

const FIRST: Record<string, (s: Surroundings) => number> = {
  // Trees.
  Eike: (s) => 2 * s.richness('oak'),
  Alm: (s) => 0.6 * s.broadleaf * s.trees,
  Ask: (s) => 0.8 * s.broadleaf * s.trees,
  Lind: (s) => 0.6 * s.broadleaf * s.trees,
  Hassel: (s) => 0.7 * s.broadleaf * s.trees,
  Furu: (s) => 1.5 * s.richness('pine'),
  Bar: (s) => 0.5 * s.conifer * s.trees,
  Bjørke: (s) => s.birch * s.trees,
  Older: (s) => 0.4 * Math.min(1, s.river / 3) * s.trees,
  Lyng: (s) => 0.8 * (1 - s.trees) * s.soil(Soil.ROCK, Soil.PEAT, Soil.BEACH, Soil.OUTWASH),
  // Ground and rock.
  Sand: (s) => 1.5 * s.soil(Soil.BEACH, Soil.OUTWASH),
  Grus: (s) => 0.6 * s.soil(Soil.MORAINE, Soil.OUTWASH),
  Leir: (s) => 1.2 * s.soil(Soil.MARINE_CLAY, Soil.LAKE_CLAY),
  Stein: (s) => 0.8 * s.soil(Soil.ROCK, Soil.MORAINE),
  Torv: (s) => 1.5 * s.richness('peat'),
  Myr: (s) => 1.2 * s.soil(Soil.PEAT),
  Kleber: (s) => 1.5 * s.richness('soapstone'),
  Bryne: (s) => s.richness('whetstone'),
  Jarn: (s) => 1.2 * s.richness('bogIron'),
  Kalk: (s) => 0.7 * s.rock(Rock.LIMESTONE, Rock.CHALK),
  Kvit: (s) => 0.7 * s.rock(Rock.LIMESTONE, Rock.CHALK) + 0.4 * s.waterfall,
  Svart: (s) => 0.6 * s.rock(Rock.BASALT, Rock.GREENSTONE, Rock.SHALE),
  Raud: (s) => 0.6 * s.rock(Rock.SANDSTONE),
  Salt: (s) => s.sea && 1.2 * s.richness('salt'),
  // Animals.
  Laks: (s) => 2 * s.animal('salmon'),
  Aure: (s) => 0.7 * s.animal('lakeFish'),
  Torsk: (s) => s.sea && 0.4 * s.animal('seaFish'),
  Sild: (s) => s.sea && 0.4 * s.animal('seaFish'),
  Skjel: (s) => s.sea && 0.6 * s.animal('shellfish'),
  Sel: (s) => s.sea && s.animal('seal'),
  Ærfugl: (s) => s.sea && 0.5 * s.animal('eider'),
  Skarv: (s) => s.sea && 0.8 * s.animal('seabird'),
  Måse: (s) => s.sea && 0.6 * s.animal('seabird'),
  Gås: (s) => 0.6 * s.animal('goose'),
  And: (s) => 0.4 * s.animal('duck'),
  Orre: (s) => 0.5 * s.animal('grouse'),
  Rype: (s) => 0.8 * s.animal('ptarmigan'),
  Elg: (s) => 0.7 * s.animal('moose'),
  Hjorte: (s) => 0.6 * s.animal('deer'),
  Rein: (s) => s.animal('reindeer'),
  Bjør: (s) => 0.7 * s.animal('beaver'),
  Bjørne: (s) => 0.5 * s.animal('bear'),
  Ulv: (s) => 0.4 * s.animal('wolf'),
  Rev: (s) => 0.3 * s.animal('fox'),
  Mår: (s) => 0.4 * s.animal('marten'),
  Oter: (s) => 0.4 * s.animal('otter'),
  // Crops and the lie of the land.
  Bygg: (s) => 0.8 * s.grain,
  Korn: (s) => 0.8 * s.grain,
  Høg: (s) => 0.8 * smoothstep(120, 400, s.altitude),
  Fjell: (s) => 0.8 * smoothstep(200, 600, s.hills),
  Skugge: (s) => 0.3 * smoothstep(300, 800, s.hills),
  Lun: (s) => s.sea && 0.4 * s.shelter,
  Vind: (s) => s.sea && 0.5 * (1 - s.shelter),
  Nord: (s) => 0.7 * smoothstep(0.55, 0.9, -s.south),
  Sør: (s) => 0.7 * smoothstep(0.55, 0.9, s.south),
  Vest: (s) => 0.7 * smoothstep(0.55, 0.9, -s.east),
  Aust: (s) => 0.7 * smoothstep(0.55, 0.9, s.east),
  // Gods, people and looks.
  Tors: () => PLAIN,
  Frøys: () => PLAIN,
  Njards: (s) => (s.sea ? PLAIN : 0),
  Balders: () => PLAIN,
  Ting: () => PLAIN,
  Grøn: () => PLAIN,
  Brei: () => PLAIN,
  Lang: () => PLAIN,
  Stor: () => PLAIN,

  Ny: () => PLAIN,
  Hest: () => PLAIN,
  Lamb: () => PLAIN,
  Kalv: () => PLAIN,
  Ravn: () => PLAIN,
  Hauk: () => PLAIN,
};

/** Waters are named as places are, or for their own shape: `km` long and `wide` km across. */
const WATER_FIRST: Record<string, (km: number, wide: number) => number> = {
  Lang: (km) => 1.5 * smoothstep(14, 28, km),
  Stor: (km, wide) => 1.2 * smoothstep(14, 28, km) * smoothstep(2, 4, wide),
  Brei: (_, wide) => smoothstep(2.5, 4.5, wide),
  Smal: (_, wide) => 1 - smoothstep(1.2, 2.2, wide),
  Djup: () => 0.4,
  Kval: () => 0.3,
  Straum: () => 0.2,
};
/** Things of the land that nobody would name a fjord for. */
const NOT_FOR_WATER = new Set(['Høg', 'Bygg', 'Korn', 'Ting', 'Ny', 'Rype', 'Myr', 'Kalv']);

/** Share of the places by a named fjord or sound that take their name from it. */
const LIKE_THE_WATER = 0.4;

export interface NamedWater extends Inlet {
  name: string;
  /** The first part of the name, for places on its shores. */
  first: string;
}

export class Names {
  /** Significant fjords and sounds, the longest first. */
  readonly waters: NamedWater[] = [];
  private readonly waterOf = new Map<number, NamedWater>();
  private readonly middle = { x: 0, y: 0, reach: 1 };

  constructor(
    private readonly map: HexMap,
    private readonly tileKm: number,
    private readonly land: LandValues,
    private readonly resources: Resources,
    rng: Rng,
  ) {
    let n = 0;
    const at = (i: number) => hexToPixel(map.q[i]!, map.r[i]!, sizeForWidth(tileKm));
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] === OCEAN) continue;
      const p = at(i);
      this.middle.x += p.x;
      this.middle.y += p.y;
      n++;
    }
    this.middle.x /= Math.max(1, n);
    this.middle.y /= Math.max(1, n);
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] === OCEAN) continue;
      const p = at(i);
      this.middle.reach = Math.max(this.middle.reach, Math.hypot(p.x - this.middle.x, p.y - this.middle.y));
    }

    const taken = new Set<string>();
    findInlets(map, tileKm).forEach((w, k) => {
      const lot = rng.fork(`water ${k}`);
      const weights = new Map<string, number>();
      // What is on the shores, at the mouth, half way in and at the head.
      for (const share of [0.15, 0.5, 0.95]) {
        const s = this.around(w.line[Math.floor(share * (w.line.length - 1))]!);
        for (const [first, fits] of Object.entries(FIRST)) if (!NOT_FOR_WATER.has(first)) weights.set(first, (weights.get(first) ?? 0) + fits(s) / 3);
      }
      const wide = (w.tiles.length * tileKm) / w.line.length;
      for (const [first, fits] of Object.entries(WATER_FIRST)) weights.set(first, fits(w.km, wide));
      for (const t of taken) weights.delete(t);
      const first = draw([...weights], lot);
      taken.add(first);
      const water = { ...w, first, name: join(first, w.kind === 'fjord' ? 'fjorden' : 'sundet') };
      this.waters.push(water);
      for (const i of w.tiles) this.waterOf.set(i, water);
    });
  }

  /** A name for a place in this tile that isn't taken yet. */
  place(tile: number, taken: ReadonlySet<string>, rng: Rng): string {
    const s = this.around(tile);
    const firsts = Object.entries(FIRST).map(([first, fits]): [string, number] => [first, fits(s)]);
    const water = this.waterBy(tile);
    const ends = this.ends(tile, s, water);
    for (let k = 0; ; k++) {
      const first = water && k < 5 && rng.next() < LIKE_THE_WATER ? water.first : draw(firsts, rng);
      const name = join(first, draw(ends, rng));
      if (!taken.has(name)) return name;
      if (k > 200) return `${name} ${taken.size}`;
    }
  }

  private waterBy(tile: number): NamedWater | null {
    for (let d = 0; d < 6; d++) {
      const w = this.waterOf.get(this.map.neighbors[tile * 6 + d]!);
      if (w) return w;
    }
    return null;
  }

  private ends(tile: number, s: Surroundings, water: NamedWater | null): [string, number][] {
    const { map } = this;
    let sea = 0;
    let lake = 0;
    let river = map.flow[tile]!;
    for (let d = 0; d < 6; d++) {
      const j = map.neighbors[tile * 6 + d]!;
      if (j < 0) continue;
      if (map.waterBody[j] === OCEAN) sea++;
      else if (map.waterBody[j] !== DRY) lake++;
      else river = Math.max(river, map.flow[j]!);
    }
    const ends: [string, number][] = [['heim', 0.5], ['stad', 0.5], ['by', 0.3]];
    if (sea) {
      // Land on most sides: a bay. Sea on most sides: a headland, or an island if there is no way out.
      ends.push(['vik', sea <= 3 ? 1.5 : 0], ['våg', sea <= 2 ? 1 : 0], ['hamn', 1.5 * s.shelter], ['nes', sea >= 3 ? 1.5 : 0.2], ['strand', 0.8 * (1 - s.shelter)], ['øy', sea === 6 ? 6 : 0]);
      ends.push(['os', 2 * smoothstep(3, 12, river)], ['eid', this.isthmus(tile) ? 2 : 0]);
      if (water?.kind === 'sound') ends.push(['sund', 4]);
      if (water?.kind === 'fjord' && water.line.indexOf(this.nearestOf(tile, water.line)) > 0.85 * water.line.length) ends.push(['botn', 3]);
      return ends;
    }
    ends.push(['vatn', lake ? 2 : 0], ['foss', s.waterfall > 0 ? 2 : 0], ['å', smoothstep(1, 3, river)], ['elv', smoothstep(5, 15, river)]);
    ends.push(['dal', 2 * smoothstep(60, 200, s.hills)], ['li', smoothstep(60, 200, s.hills)], ['berg', 0.8 * smoothstep(60, 200, s.hills)]);
    ends.push(['holt', 0.8 * s.trees], ['skog', 0.5 * s.trees], ['lund', 0.8 * s.trees * s.broadleaf], ['tveit', 0.8 * s.trees]);
    const flat = 1 - smoothstep(40, 150, s.hills);
    ends.push(['voll', flat * (1.2 - s.trees)], ['mo', flat * s.soil(Soil.OUTWASH, Soil.BEACH)], ['vang', flat * s.grain]);
    return ends;
  }

  /** Whether the sea lies on two sides of the tile with land between. */
  private isthmus(tile: number): boolean {
    let changes = 0;
    const sea = (d: number) => this.map.waterBody[this.map.neighbors[tile * 6 + (d % 6)]!] === OCEAN;
    for (let d = 0; d < 6; d++) if (sea(d) !== sea(d + 1)) changes++;
    return changes >= 4;
  }

  private nearestOf(tile: number, line: readonly number[]): number {
    const { q, r } = this.map;
    let best = line[0]!;
    let least = Infinity;
    for (const i of line) {
      const [dq, dr] = [q[i]! - q[tile]!, r[i]! - r[tile]!];
      const d = dq * dq + dr * dr + dq * dr;
      if (d < least) [best, least] = [i, d];
    }
    return best;
  }

  private around(tile: number): Surroundings {
    const { map, land, resources, tileKm } = this;
    const tiles: number[] = [];
    forEachWithin(map, tile, Math.max(1, Math.round(AROUND_KM / tileKm)), (i, dist) => dist * tileKm <= Math.max(AROUND_KM, tileKm) && tiles.push(i));
    const dry = tiles.filter((i) => map.waterBody[i] === DRY);
    const mean = (of: ArrayLike<number>) => dry.reduce((a, i) => a + of[i]!, 0) / Math.max(1, dry.length);
    const share = (layer: ArrayLike<number>, of: readonly number[]) => dry.filter((i) => of.includes(layer[i]!)).length / Math.max(1, dry.length);
    // The best of what is near, for things that are found in spots.
    const top = (of: ArrayLike<number>) => tiles.reduce((a, i) => Math.max(a, of[i]!), 0);
    const p = hexToPixel(map.q[tile]!, map.r[tile]!, sizeForWidth(tileKm));
    const trees = mean(map.treeCover);
    const base = map.surface(tile);
    return {
      soil: (...of) => share(map.soil, of),
      rock: (...of) => share(map.bedrock, of),
      animal: (id) => clamp01(top(land.habitat[id]) / SPECIES_BY_ID[id].maxDensity),
      richness: (id) => clamp01(0.5 * mean(resources.richness[id]) + 0.5 * top(resources.richness[id])),
      sea: map.waterBody[tile] === OCEAN || map.hasNeighbour(tile, (j) => map.waterBody[j] === OCEAN) ? 1 : 0,
      trees,
      broadleaf: mean(map.broadleaf),
      conifer: mean(map.conifer),
      birch: mean(map.birch),
      grain: clamp01(mean(land.value.grain) / 0.6),
      hills: Math.max(0, ...dry.map((i) => map.ground[i]! - base)),
      altitude: base,
      shelter: land.shelter[tile]!,
      waterfall: smoothstep(5, 40, top(map.waterfall)),
      river: top(map.flow),
      east: (p.x - this.middle.x) / this.middle.reach,
      south: (p.y - this.middle.y) / this.middle.reach,
    };
  }
}

function draw(from: readonly (readonly [string, number])[], rng: Rng): string {
  let left = rng.next() * from.reduce((a, [, w]) => a + Math.max(0, w), 0);
  let last = from[0]![0];
  for (const [what, w] of from) {
    if (w <= 0) continue;
    last = what;
    left -= w;
    if (left < 0) break;
  }
  return last;
}

/** Of three equal letters where the parts meet, two are enough. */
function join(first: string, end: string): string {
  return first.at(-1) === end[0] && first.at(-2) === end[0] ? first + end.slice(1) : first + end;
}
