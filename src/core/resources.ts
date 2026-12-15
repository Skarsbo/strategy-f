import { Rock, type RockType } from './gen/geology';
import { Soil } from './gen/soil';
import { DRY, OCEAN, type HexMap } from './map';
import { forEachWithin } from './neighbourhood';
import { makeFbm } from './noise';
import { hexToPixel, sizeForWidth } from './hex';
import { createRng } from './rng';

/**
 * Natural resources an iron-age society would value, other than game and fish
 * (see wildlife.ts) and farmland. Each is a richness per tile, 0–1, worked out
 * from the layers beneath: bedrock, what the soil was made from, water,
 * vegetation and coast. Static for now; working them comes with settlements.
 */

export type ResourceId =
  | 'bogIron'
  | 'lakeIron'
  | 'copper'
  | 'clay'
  | 'soapstone'
  | 'whetstone'
  | 'flint'
  | 'oak'
  | 'pine'
  | 'wood'
  | 'peat'
  | 'salt';

export type ResourceGroup = 'ore' | 'stone' | 'wood' | 'coast';

export const RESOURCE_GROUPS: Record<ResourceGroup, string> = {
  ore: 'Ores',
  stone: 'Stone and clay',
  wood: 'Timber and fuel',
  coast: 'Coast',
};

export interface ResourceInfo {
  id: ResourceId;
  group: ResourceGroup;
  name: string;
  /** What it is good for, and where it is found. */
  note: string;
}

export const RESOURCES: readonly ResourceInfo[] = [
  { id: 'bogIron', group: 'ore', name: 'bog iron', note: 'The iron of the age. Forms where iron-rich groundwater seeps out in bogs and wet hollows; grows back over decades.' },
  { id: 'lakeIron', group: 'ore', name: 'lake ore', note: 'Iron nodules raked from the beds of shallow lakes.' },
  { id: 'copper', group: 'ore', name: 'copper ore', note: 'In old lavas (greenstone). For bronze, with tin from far away.' },
  { id: 'clay', group: 'stone', name: 'clay', note: 'Pottery, loom weights, daub. In old lake and sea beds and river flats.' },
  { id: 'soapstone', group: 'stone', name: 'soapstone', note: 'Soft stone for cooking pots, casting moulds and weights.' },
  { id: 'whetstone', group: 'stone', name: 'whetstone and quern', note: 'Schist for whetstones and hand mills; traded far.' },
  { id: 'flint', group: 'stone', name: 'flint', note: 'Strike-a-lights and tools. From chalk, and the till ice made of it.' },
  { id: 'oak', group: 'wood', name: 'oak', note: 'Ships, halls, bridges.' },
  { id: 'pine', group: 'wood', name: 'pine', note: 'Tar for ships, masts, planks.' },
  { id: 'wood', group: 'wood', name: 'firewood and charcoal', note: 'Every smelt needs many times its iron in charcoal.' },
  { id: 'peat', group: 'wood', name: 'peat', note: 'Fuel where trees are few.' },
  { id: 'salt', group: 'coast', name: 'salt', note: 'Boiled from seawater with wood or peat; best on open coasts with fuel at hand.' },
];

export const RESOURCE_BY_ID = Object.fromEntries(RESOURCES.map((r) => [r.id, r])) as Record<ResourceId, ResourceInfo>;

/** Richness in words. */
export function richnessLabel(r: number): string {
  if (r >= 0.5) return 'rich';
  if (r >= 0.2) return 'fair';
  if (r >= 0.05) return 'poor';
  return 'none';
}

/** Winter pelts: thicker the colder the winter (coldest month, °C). 0–1. */
export function peltQuality(winterC: number): number {
  return smoothstep(2, -12, winterC);
}

export function peltLabel(q: number): string {
  return q >= 0.7 ? 'prime' : q >= 0.35 ? 'good' : 'thin, mild winters';
}

/** Iron in the groundwater from soils made of each rock (0–1). Lime-rich rock holds it back. */
const IRON: Record<RockType, number> = {
  [Rock.GNEISS]: 0.5,
  [Rock.GRANITE]: 0.35,
  [Rock.SCHIST]: 0.6,
  [Rock.GREENSTONE]: 1,
  [Rock.SOAPSTONE]: 0.6,
  [Rock.SANDSTONE]: 0.7,
  [Rock.SHALE]: 0.8,
  [Rock.LIMESTONE]: 0.2,
  [Rock.CHALK]: 0.1,
  [Rock.BASALT]: 1,
};

/** How well each soil passes iron-rich groundwater to where it seeps out (0–1). */
const IRON_SOIL: Partial<Record<number, number>> = {
  [Soil.PEAT]: 1,
  [Soil.OUTWASH]: 1,
  [Soil.TILL]: 0.8,
  [Soil.MORAINE]: 0.8,
  [Soil.BEACH]: 0.8,
  [Soil.ALLUVIUM]: 0.6,
  [Soil.RESIDUAL]: 0.6,
  [Soil.MARINE_CLAY]: 0.3,
  [Soil.LAKE_CLAY]: 0.3,
  [Soil.ROCK]: 0.2,
};

/** Potter's clay by soil. */
const CLAY_SOIL: Partial<Record<number, number>> = {
  [Soil.LAKE_CLAY]: 1,
  [Soil.MARINE_CLAY]: 1,
  [Soil.ALLUVIUM]: 0.6,
};

/** Copper and whetstone rock is patchy: ore bodies and fine-grained beds. Noise scale (km). */
const PATCH_KM = 12;
/** Width (km) of the wet valley floor along a river, where bog iron can form. */
const RIVER_SEEP_KM = 2;
/** Salt: the share of open sea within this distance (km) of a coast. */
const SALT_OPEN_KM = 12;
/** Rivers bigger than this (m³/s) freshen the sea at their mouths. */
const SALT_RIVER_FLOW = 50;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export interface ResourceParams {
  seed: string;
  tileSizeKm: number;
  riverMinFlow: number;
}

/** Richness of every resource on every tile. */
export class Resources {
  readonly richness: Record<ResourceId, Float32Array>;

  constructor(map: HexMap, p: ResourceParams) {
    const n = map.count;
    const r = {} as Record<ResourceId, Float32Array>;
    for (const res of RESOURCES) r[res.id] = new Float32Array(n);
    this.richness = r;

    const rng = createRng(p.seed).fork('resources');
    const copperPatch = makeFbm(rng.fork('copper'), { octaves: 3 });
    const whetPatch = makeFbm(rng.fork('whetstone'), { octaves: 3 });
    const size = sizeForWidth(p.tileSizeKm);
    const iron = (i: number) => IRON[map.parentRock[i] as RockType];
    // Lime holds iron back in the soil.
    const acid = (i: number) => 1 - 0.6 * smoothstep(0.5, 1, map.soilBase[i]!);
    const openRings = Math.max(1, Math.round(SALT_OPEN_KM / p.tileSizeKm));

    for (let i = 0; i < n; i++) {
      const wb = map.waterBody[i]!;
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
      // Rock near the surface: thin soil.
      const exposed = 1 - smoothstep(2, 15, map.soilDepth[i]!);

      if (wb === DRY) {
        const soil = map.soil[i]!;
        const waterTable = map.ground[i]! - map.water[i]!;
        // Groundwater seeps out where the water table meets the surface. Along a
        // river that is a strip of valley floor, a small part of a big tile.
        const river = map.flow[i]! >= p.riverMinFlow;
        const seep = (1 - smoothstep(0.3, 2, waterTable)) * (river ? Math.min(1, RIVER_SEEP_KM / p.tileSizeKm) : 1);
        const humid = smoothstep(100, 400, map.runoff[i]!);
        r.bogIron[i] = Math.min(1, 1.3 * seep * (IRON_SOIL[soil] ?? 0) * iron(i) * acid(i) * humid);

        const rock = map.bedrock[i]!;
        if (rock === Rock.GREENSTONE) r.copper[i] = 0.9 * exposed * smoothstep(0, 0.3, copperPatch(x / PATCH_KM, y / PATCH_KM));
        if (rock === Rock.SOAPSTONE) r.soapstone[i] = 0.3 + 0.7 * exposed;
        if (rock === Rock.SCHIST) r.whetstone[i] = 0.7 * exposed * smoothstep(0.15, 0.4, whetPatch(x / PATCH_KM, y / PATCH_KM));
        const parentShale = map.parentRock[i] === Rock.SHALE ? 0.5 : 0;
        r.clay[i] = Math.max(CLAY_SOIL[soil] ?? 0, soil === Soil.TILL || soil === Soil.RESIDUAL ? parentShale : 0);
        r.flint[i] = rock === Rock.CHALK ? 0.6 + 0.4 * exposed : map.parentRock[i] === Rock.CHALK ? 0.5 : 0;

        const cover = map.treeCover[i]!;
        r.oak[i] = cover * map.broadleaf[i]!;
        r.pine[i] = cover * map.conifer[i]!;
        r.wood[i] = cover;
        r.peat[i] = soil === Soil.PEAT ? 1 : 0;

        // Salt: on the coast, from the open sea, boiled with what fuel there is; summer sun helps.
        let coast = false;
        for (let d = 0; d < 6; d++) if (map.neighbors[i * 6 + d]! >= 0 && map.waterBody[map.neighbors[i * 6 + d]!] === OCEAN) coast = true;
        if (coast) {
          let sea = 0;
          let all = 0;
          forEachWithin(map, i, openRings, (j) => {
            all++;
            if (map.waterBody[j] === OCEAN) sea++;
          });
          const open = smoothstep(0.2, 0.6, sea / all);
          const fresh = 1 - 0.6 * smoothstep(SALT_RIVER_FLOW, 4 * SALT_RIVER_FLOW, map.flow[i]!);
          const fuel = Math.max(cover, r.peat[i]!);
          const summer = map.temperature[i]! + map.seasonality[i]!;
          r.salt[i] = open * fresh * (0.4 + 0.6 * fuel) * (0.7 + 0.3 * smoothstep(12, 18, summer));
        }
      } else if (wb !== OCEAN) {
        // Lake ore: shallow lakes with iron-rich, acid shores.
        let ironShore = 0;
        let acidShore = 0;
        let shore = 0;
        for (let d = 0; d < 6; d++) {
          const j = map.neighbors[i * 6 + d]!;
          if (j < 0 || map.waterBody[j] !== DRY) continue;
          ironShore += iron(j);
          acidShore += acid(j);
          shore++;
        }
        const shallow = 1 - smoothstep(3, 15, map.depth(i));
        // Lakes far from the shore still get iron through their inflows: half as much.
        const ironHere = shore > 0 ? ironShore / shore : 0.5 * IRON[map.bedrock[i] as RockType];
        const acidHere = shore > 0 ? acidShore / shore : 1;
        r.lakeIron[i] = 0.9 * shallow * ironHere * acidHere;
      }
    }
  }
}
