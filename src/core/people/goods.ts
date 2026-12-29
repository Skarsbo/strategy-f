import { DRY, type HexMap } from '../map';
import { peltQuality, type Resources } from '../resources';
import { SPECIES_BY_ID, type SpeciesId } from '../wildlife';
import type { LandValues } from './land';

/**
 * What people need besides land: food of several kinds, and things made of what
 * only some places have. For each good, how much a person needs in a year, how
 * much work it takes to make, and where the land lets them make it.
 *
 * All amounts are in kg. The needs and days of work are my own estimates
 * (PLAN.md, step E).
 */

export type GoodId = 'grain' | 'meat' | 'fish' | 'cloth' | 'tools' | 'iron' | 'salt' | 'timber' | 'tar' | 'pots' | 'stones' | 'furs' | 'wares';

export interface GoodInfo {
  id: GoodId;
  name: string;
  /** Where it comes from. */
  note: string;
  /** Need of a person in a year (kg). For food: the share of the diet they want of it (Mcal per Mcal). */
  need: number;
  /** Days of work for a kg, at the best place for it. */
  days: number;
  /** The most work people give for a kg, carriage and all, before they do without. */
  most: number;
  /** Food value (Mcal/kg). */
  mcal?: number;
  /** Nice to have: going without costs them nothing. */
  luxury?: true;
}

export const GOODS: readonly GoodInfo[] = [
  { id: 'grain', name: 'grain', note: 'Barley, from places with good fields to those where it is too cold or steep.', need: 0.25, days: 0.06, most: 0.3, mcal: 3.3 },
  { id: 'meat', name: 'butter, cheese and meat', note: 'From places with much pasture and hay, and from the hunt.', need: 0.2, days: 0.09, most: 0.4, mcal: 4 },
  { id: 'fish', name: 'dried fish', note: 'From the coast and the big lakes to the farms inland.', need: 0.06, days: 0.09, most: 0.35, mcal: 3.2 },
  { id: 'cloth', name: 'wool cloth', note: 'Spun and woven on the farms where there are many sheep: open country, heath and coast.', need: 2, days: 3.5, most: 9 },
  { id: 'tools', name: 'iron tools', note: 'Axes, scythes, knives, nails and pots, from smiths where people are many and iron is cheap.', need: 0.6, days: 1.2, most: 25 },
  { id: 'iron', name: 'iron', note: 'Smelted by bogs and shallow lakes rich in ore, with charcoal from the woods.', need: 0, days: 2.5, most: 15 },
  { id: 'salt', name: 'salt', note: 'Boiled from seawater on open coasts with fuel at hand.', need: 2.5, days: 0.25, most: 2 },
  { id: 'timber', name: 'timber and fuel', note: 'Cut near home where there are woods, or peat; brought from elsewhere to open country.', need: 1500, days: 0.0015, most: 0.012 },
  { id: 'tar', name: 'tar', note: 'Burnt from pine roots, for boats and roofs.', need: 1, days: 0.4, most: 3 },
  { id: 'pots', name: 'pots', note: 'Carved from soapstone, or made of clay where there is none.', need: 0.8, days: 0.5, most: 4 },
  { id: 'stones', name: 'querns and whetstones', note: 'Cut from schist, which only some districts have.', need: 1.2, days: 0.25, most: 3 },
  { id: 'furs', name: 'furs', note: 'Marten, beaver, fox and squirrel from the great woods where winters are cold. Most go abroad.', need: 0.05, days: 4, most: 12, luxury: true },
  { id: 'wares', name: 'wares from abroad', note: 'Fine cloth, glass, wine, swords and silver, brought by ships to the best harbours.', need: 0.12, days: 4, most: 14, luxury: true },
];

export const GOOD_BY_ID = Object.fromEntries(GOODS.map((g) => [g.id, g])) as Record<GoodId, GoodInfo>;
/** Place of each good in the arrays that have a number for every good. */
export const GOOD_INDEX = Object.fromEntries(GOODS.map((g, k) => [g.id, k])) as Record<GoodId, number>;
export const FOODS: readonly GoodId[] = ['grain', 'meat', 'fish'];

/** Iron for a kg of tools: some is lost in the forge. */
export const IRON_PER_TOOL = 1.3;
/** Wool cloth from the sheep that one cow stands for (six), a year (kg). */
export const CLOTH_PER_COW = 6;
/** Share of the livestock that is sheep and goats: in dense forest, and what open land adds. */
export const SHEEP: [number, number] = [0.22, 0.55];

/** What a km² gives in a year at full richness (kg), without using it up. */
const YIELD_KM2: Partial<Record<GoodId, number>> = {
  iron: 1000,
  salt: 1500,
  tar: 400,
  pots: 3000,
  stones: 4000,
  furs: 5,
};
/** How much each fur animal counts, where it is as common as it gets. */
const FURS: Partial<Record<SpeciesId, number>> = { marten: 0.5, beaver: 0.35, fox: 0.2, squirrel: 0.35, otter: 0.2 };
const WOOD_KG_M3 = 600;
/** Share of the yearly growth of wood that gets used. */
const WOOD_USED = 0.5;
const PEAT_KG_KM2 = 60000;
/** Clay pots are heavier and break: worth this share of soapstone. */
const CLAY_POTS = 0.45;
/** Poorer spots than this aren't worked. */
const WORTH_WORKING = 0.15;

/** What each tile lets people make in a year: how much (kg), and how good it is for it (0–1). */
export class LandOffers {
  readonly kg: Partial<Record<GoodId, Float32Array>> = {};
  readonly quality: Partial<Record<GoodId, Float32Array>> = {};

  constructor(map: HexMap, land: LandValues, resources: Resources) {
    const n = map.count;
    const r = resources.richness;
    const set = (id: GoodId, i: number, quality: number, kgKm2 = YIELD_KM2[id]!) => {
      if (quality < WORTH_WORKING) return;
      (this.quality[id] ??= new Float32Array(n))[i] = quality;
      (this.kg[id] ??= new Float32Array(n))[i] = kgKm2 * quality * land.tileKm2;
    };
    for (let i = 0; i < n; i++) {
      // Charcoal: every smelt takes many times its iron in wood.
      if (map.waterBody[i] !== DRY) {
        set('iron', i, 0.7 * r.lakeIron[i]!);
        continue;
      }
      set('iron', i, r.bogIron[i]! * (0.3 + 0.7 * r.wood[i]!));
      set('salt', i, r.salt[i]!);
      set('tar', i, r.pine[i]!);
      set('pots', i, Math.max(r.soapstone[i]!, CLAY_POTS * r.clay[i]!));
      set('stones', i, r.whetstone[i]!);
      const cold = peltQuality(map.temperature[i]! - map.seasonality[i]!);
      let furs = 0;
      for (const [id, w] of Object.entries(FURS) as [SpeciesId, number][]) furs += (w * land.habitat[id][i]!) / SPECIES_BY_ID[id].maxDensity;
      set('furs', i, Math.min(1, cold * furs));
      const fuel = WOOD_USED * WOOD_KG_M3 * land.value.wood[i]! + PEAT_KG_KM2 * r.peat[i]!;
      if (fuel > 1000) set('timber', i, 1, fuel);
    }
  }
}

/** Days of work for a kg where the land is this good for it (0–1). */
export function effort(good: GoodInfo, quality: number): number {
  return good.days / (0.15 + 0.85 * quality);
}
