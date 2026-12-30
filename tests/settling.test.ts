import { beforeAll, describe, expect, it } from 'vitest';
import { beyondShore, shoreEdges } from '../src/core/coastGeometry';
import { generateMap } from '../src/core/gen';
import { hexDistance, pixelToHex } from '../src/core/hex';
import { DRY, OCEAN } from '../src/core/map';
import { GOOD_INDEX, type GoodId, GOODS } from '../src/core/people/goods';
import type { MapParams } from '../src/core/params';
import { type Farm, RUIN_YEARS } from '../src/core/people/farms';
import { LandValues } from '../src/core/people/land';
import { ADULT_AGE, ageOf, needKcal, shipload } from '../src/core/people/person';
import type { SettlingOptions, SettlingState } from '../src/core/people/settling';
import { forEachWithin } from '../src/core/neighbourhood';
import { Resources } from '../src/core/resources';
import { CRAFTS } from '../src/core/people/crafts';
import { FISHING, OUTPOSTS, SUMMER } from '../src/core/people/outposts';
import { rankOf, type TradeState } from '../src/core/people/trade';
import { levelOf, stepOf } from '../src/core/people/trails';
import { Travel } from '../src/core/people/travel';
import { createRng } from '../src/core/rng';
import { WEEKS_PER_YEAR } from '../src/core/season';
import { Wildlife } from '../src/core/wildlife';
import { World } from '../src/core/world';
import { GAME_PARAMS, TEST_PARAMS } from './testParams';

/** Trails in coarser squares than the game's, for speed. */
const SQUARE_KM = 0.2;

function island(params: MapParams) {
  const { map } = generateMap(params);
  const wildlife = new Wildlife(map, params);
  const land = new LandValues(map, params, wildlife);
  const travel = new Travel(map, params);
  const resources = new Resources(map, params);
  return { map, wildlife, land, resources, travel, world: (o: SettlingOptions = {}) => new World(map, params, land, wildlife, travel, resources, { squareKm: SQUARE_KM, ...o }) };
}

const real = island(GAME_PARAMS);
const { map } = real;

/** What matters of a state, to compare two of them. */
const digest = (s: SettlingState) => ({ people: s.people, dead: s.dead, camp: s.camp, log: s.log, parties: s.parties, known: s.known.reduce((a, b) => a + b, 0) });

/** Two years from the first ship, looked at every week. */
function live(w: World, weeks: number, look: (s: SettlingState) => void) {
  for (let k = 0; k < weeks; k++) {
    w.step();
    look(w.people.state);
  }
}

describe('the first ship', () => {
  it('brings families and single people fit for work', () => {
    for (let k = 0; k < 20; k++) {
      const people = shipload(createRng(`ship ${k}`), 70, 0);
      expect(people.length).toBeGreaterThanOrEqual(27);
      expect(people.length).toBeLessThanOrEqual(33);
      const grown = people.filter((p) => ageOf(p, 70) >= ADULT_AGE);
      expect(grown.length).toBeGreaterThan(people.length / 2.5);
      for (const p of people) {
        expect(people[p.id]).toBe(p);
        if (p.partner >= 0) expect(people[p.partner]!.partner).toBe(p.id);
        if (p.mother >= 0) expect(ageOf(people[p.mother]!, 70) - ageOf(p, 70)).toBeGreaterThan(17);
      }
    }
    expect(needKcal('m', 30)).toBeGreaterThan(needKcal('f', 30));
    expect(needKcal('f', 30)).toBeGreaterThan(needKcal('f', 8));
  });

  const w = real.world();
  const autumn: SettlingState[] = [];
  let eaten = 0;

  it('comes in May and finds a good landing place within a few weeks', () => {
    w.goToWeek(16);
    expect(w.people.state.people.length).toBe(0);
    w.goToWeek(18 + 3 + 4);
    const { ship, camp, people } = w.people.state;
    expect(ship!.ashore).toBe(true);
    expect(people.length).toBeGreaterThan(20);
    const tile = camp!.tile;
    expect(map.waterBody[tile]).toBe(DRY);
    expect(map.hasNeighbour(tile, (j) => map.waterBody[j] === OCEAN)).toBe(true);
    // Good, though not the best there is: they know only the coast they have seen.
    const better = w.people.site.filter((v) => v > w.people.site[tile]!).length;
    expect(better).toBeLessThan(w.people.site.filter((v) => v > 0).length / 3);
    expect(w.people.state.known[tile]).toBe(1);
    expect(w.people.state.known.reduce((a, b) => a + b, 0)).toBeLessThan(map.count / 4);
  });

  it('gives the same story when one goes back within the year', () => {
    w.goToWeek(40);
    const before = structuredClone(digest(w.people.state));
    const fish = Float32Array.from(real.wildlife.density.shellfish);
    w.goToWeek(5);
    expect(w.people.state.people.length).toBe(0);
    w.goToWeek(40);
    expect(digest(w.people.state)).toEqual(before);
    expect(real.wildlife.density.shellfish).toEqual(fish);
  });

  it('gets most of the people through the first winter on what they catch, housed and fed', () => {
    const start = w.people.state.people.length + w.people.state.dead.length - w.people.state.births;
    // From October until the camp breaks up in spring.
    live(w, WEEKS_PER_YEAR - 40 + 16, (s) => {
      const camp = s.camp!;
      for (const v of [...Object.values(camp.stores), camp.wood, camp.huts, camp.boats, camp.herd, camp.hay]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(v)).toBe(true);
      }
      for (const p of w.people.settlers) {
        expect(p.reserve).toBeGreaterThan(0);
        expect(p.reserve).toBeLessThanOrEqual(1);
        // Out at sea to fish, or somewhere on land.
        expect(map.waterBody[p.tile] === DRY || p.task !== 'camp').toBe(true);
      }
      expect(s.people.length + s.dead.length - s.births).toBe(start);
      eaten += Object.values(camp.caught).reduce((a, b) => a + b, 0);
      if (w.season.shownWeek === 48) autumn.push(structuredClone(s));
    });
    const { people, camp, known } = w.people.state;
    expect(people.length).toBeGreaterThan(0.75 * start);
    expect(camp!.huts).toBeGreaterThanOrEqual(people.length);
    expect(w.people.foodDays()).toBeGreaterThan(30);
    // They live off the land by now, not off what the ship brought.
    expect(eaten).toBeGreaterThan(0.6 * 7 * (WEEKS_PER_YEAR - 24) * w.people.dailyNeed());
    expect(known.reduce((a, b) => a + b, 0)).toBeGreaterThan(autumn[0]!.known.reduce((a, b) => a + b, 0) - 1);
  });

  it('leaves the wildlife as it was when the story ends', () => {
    const w2 = island(TEST_PARAMS);
    const before = Float32Array.from(w2.wildlife.density.deer);
    const world = w2.world();
    live(world, 90, () => {});
    expect(world.people.state.people.length).toBeGreaterThan(0);
    world.end();
    expect(w2.wildlife.density.deer).toEqual(before);
  });
});

describe('a late ship with little food', () => {
  it('has a much harder winter than one that comes in May', () => {
    // Five groups each, on different shores: cold tents, hunger and illness in the first half year.
    const islands = ['strategy', 'b', 'c', 'd', 'e'].map((seed) => island({ ...GAME_PARAMS, seed }));
    const hardship = (o: SettlingOptions) => {
      let lean = 0;
      let deaths = 0;
      for (const { world } of islands) {
        const w = world(o);
        live(w, WEEKS_PER_YEAR + 15, (s) => {
          if (s.camp && s.people.length) lean += w.people.settlers.reduce((a, p) => a + 1 - p.reserve, 0) / s.people.length;
        });
        deaths += w.people.state.dead.length;
        w.end();
      }
      return { lean, deaths };
    };
    const may = hardship({});
    const november = hardship({ arrivalWeek: 44, provisionDays: 10 });
    expect(november.deaths).toBeGreaterThan(may.deaths);
    expect(november.lean).toBeGreaterThan(may.lean);
  }, 240000);
});

describe('the farms', () => {
  const w = real.world();
  const farming = () => w.people.state.farming!;

  it('are founded in the spring after the landing, on good land that is known', () => {
    w.advanceYears(2);
    expect(w.year).toBe(3);
    const { farms } = farming();
    expect(w.people.state.camp).toBeNull();
    expect(farms.length).toBeGreaterThan(2);
    for (const f of farms) {
      expect(map.waterBody[f.tile]).toBe(DRY);
      expect(w.people.state.known[f.tile]).toBe(1);
      expect(real.land.value.farm[f.tile]!).toBeGreaterThan(0.15);
      expect(f.at).toBeGreaterThanOrEqual(0);
    }
  });

  it('give the same history week by week as by whole years', () => {
    const slow = real.world();
    slow.goToWeek(0);
    while (slow.year < 5) slow.step();
    // The worlds share the animals: give them back as they were.
    slow.end();
    const fast = real.world();
    fast.advanceYears(4);
    expect(fast.year).toBe(5);
    fast.goToWeek(slow.season.shownWeek);
    expect(fast.people.state).toEqual(slow.people.state);
    // And going back within a year of farms changes nothing.
    slow.goToWeek(45);
    const before = structuredClone(slow.people.state);
    slow.goToWeek(10);
    slow.goToWeek(45);
    expect(slow.people.state).toEqual(before);
  }, 120000);

  it('spread, first along the coast, with births, deaths and new ships', () => {
    w.advanceYears(57);
    const { farms, years, ships } = farming();
    const { people } = w.people.state;
    expect(people.length).toBeGreaterThan(2000);
    expect(people.length).toBeLessThan(20000);
    expect(ships).toBeGreaterThan(20);
    const size = people.length / farms.length;
    expect(size).toBeGreaterThan(4);
    expect(size).toBeLessThan(8);
    const last = years.slice(-10);
    const rate = (k: 'born' | 'died') => last.reduce((a, y) => a + y[k], 0) / last.reduce((a, y) => a + y.people, 0);
    expect(rate('born')).toBeGreaterThan(0.035);
    expect(rate('born')).toBeLessThan(0.065);
    expect(rate('died')).toBeGreaterThan(0.015);
    expect(rate('died')).toBeLessThan(0.045);
    const coastal = farms.filter((f) => {
      let near = false;
      forEachWithin(map, f.tile, 3, (j) => (near ||= map.waterBody[j] === OCEAN));
      return near;
    });
    expect(coastal.length / farms.length).toBeGreaterThan(0.6);
  }, 120000);

  it('keep the books: people, homes and land add up', () => {
    const f = farming();
    const { people } = w.people.state;
    const byId = new Map(people.map((p) => [p.id, p]));
    expect(byId.size).toBe(people.length);
    const farms = new Map(f.farms.map((x) => [x.id, x]));
    const lived = new Set<number>();
    for (const p of people) {
      expect(farms.get(p.household)?.tile).toBe(p.tile);
      lived.add(p.household);
      if (p.partner >= 0) expect(byId.get(p.partner)?.partner).toBe(p.id);
    }
    expect(lived.size).toBe(f.farms.length);
    const field = new Float64Array(map.count);
    const used = new Float64Array(map.count);
    const homes = new Uint8Array(map.count);
    for (const x of f.farms) {
      expect(byId.get(x.head)?.household).toBe(x.id);
      expect(x.herd).toBeGreaterThanOrEqual(0);
      expect(x.stores).toBeGreaterThanOrEqual(0);
      if (x.craft < 0) homes[x.tile]!++;
      else expect(x.plots).toHaveLength(0);
      for (const p of x.plots) {
        field[p.tile]! += p.field;
        used[p.tile]! += p.field + p.meadow;
      }
    }
    expect(homes).toEqual(f.homes);
    for (let i = 0; i < map.count; i++) {
      expect(Math.abs(field[i]! - f.ploughed[i]!)).toBeLessThan(0.01);
      expect(Math.abs(used[i]! + f.idle[i]! - f.cleared[i]!)).toBeLessThan(0.01);
      expect(f.hayFree[i]!).toBeGreaterThan(-0.01);
      expect(f.cleared[i]!).toBeLessThan(90);
    }
    // Whoever comes to a tile with an empty house moves in, so there are never more houses than room for farms.
    const houses = Uint8Array.from(f.homes);
    for (const e of f.empty) {
      houses[e.tile]!++;
      expect(f.nextFarm).toBeGreaterThan(e.id);
      expect(farms.has(e.id)).toBe(false);
      expect(f.years.at(-1)!.year - e.left).toBeLessThan(RUIN_YEARS);
      expect(f.farms.some((x) => x.at === e.at && x.tile === e.tile)).toBe(false);
    }
    expect(Math.max(...houses)).toBeLessThanOrEqual(3);
  });
});

describe('trade and roads', () => {
  // Seventy years on, the coasts are full of farms.
  let trade: TradeState;
  let farms: readonly Farm[];
  beforeAll(() => {
    const w = real.world();
    w.advanceYears(69);
    ({ trade, farms } = w.people.state.farming!);
    w.end();
  }, 240000);

  it('have meeting places within reach of the farms, some way apart', () => {
    expect(trade.places.length).toBeGreaterThan(30);
    expect(trade.places.length).toBeLessThan(farms.length / 12);
    expect(new Set(trade.places.map((p) => p.name)).size).toBe(trade.places.length);
    for (const p of trade.places) expect(map.waterBody[p.tile]).toBe(DRY);
    for (const a of trade.places) for (const b of trade.places) if (a !== b) expect(hexDistance({ q: map.q[a.tile]!, r: map.r[a.tile]! }, { q: map.q[b.tile]!, r: map.r[b.tile]! })).toBeGreaterThan(2);
    const placeById = new Map(trade.places.map((p) => [p.id, p]));
    const away = farms.map((f) => {
      const p = placeById.get(trade.placeOf[f.tile]!)!;
      return hexDistance({ q: map.q[f.tile]!, r: map.r[f.tile]! }, { q: map.q[p.tile]!, r: map.r[p.tile]! });
    }).sort((a, b) => a - b);
    expect(away[Math.floor(away.length / 2)]!).toBeLessThan(7);
    expect(away[Math.floor(0.95 * away.length)]!).toBeLessThan(18);
  });

  it('move goods without losing any, from those who have them to those who lack them', () => {
    GOODS.forEach((good, g) => {
      const net = new Map(trade.places.map((p) => [p.id, 0]));
      for (const l of trade.links) {
        const kg = l.there[g]! - l.back[g]!;
        expect(l.there[g]!).toBeGreaterThanOrEqual(0);
        expect(l.back[g]!).toBeGreaterThanOrEqual(0);
        net.set(l.a, net.get(l.a)! - kg);
        net.set(l.b, net.get(l.b)! + kg);
      }
      for (const p of trade.places) {
        expect(Math.abs(net.get(p.id)! - (p.bought[g]! + p.abroad[g]! - p.sold[g]!))).toBeLessThan(1);
        // What the land doesn't have can't be sold.
        if (['iron', 'salt', 'tar', 'pots', 'stones', 'timber'].includes(good.id)) expect(p.sold[g]!).toBeLessThanOrEqual(p.offer[g]! + 1);
      }
    });
    const traded = (id: GoodId) => trade.places.reduce((a, p) => a + p.bought[GOOD_INDEX[id]]!, 0);
    for (const id of ['grain', 'cloth', 'tools', 'iron', 'salt', 'stones'] as const) expect(traded(id), id).toBeGreaterThan(100);
    // Needs are met by a reasonable amount of work: clothes, tools and all.
    for (const p of trade.places) {
      expect(p.upkeep).toBeGreaterThan(8);
      expect(p.upkeep).toBeLessThan(40);
    }
  });

  it('let some places grow into towns that live by crafts, the biggest by a harbour', () => {
    const { places } = trade;
    const byTile = new Map(places.map((p) => [p.tile, p]));
    const houses = farms.filter((f) => f.craft >= 0);
    // Trappers live by themselves in the woods.
    for (const h of houses) if (!CRAFTS[h.craft]!.away) expect(byTile.get(h.tile)?.id).toBe(h.place);
    const crafts = places.reduce((a, p) => a + p.crafts.reduce((x, y) => x + y, 0), 0);
    expect(Math.abs(houses.length - crafts)).toBeLessThan(0.1 * crafts);
    const town = places.reduce((a, p) => a + p.town, 0);
    const people = places.reduce((a, p) => a + p.people, 0);
    expect(town / people).toBeGreaterThan(0.01);
    expect(town / people).toBeLessThan(0.1);
    const bySize = [...places].sort((a, b) => b.town - a.town);
    expect(rankOf(bySize[0]!)).toBe(2);
    expect(bySize[0]!.ships).toBeGreaterThan(1);
    // Most places stay without; the few big ones have most of the craftsmen.
    expect(places.filter((p) => rankOf(p) > 0).length).toBeLessThan(places.length / 3);
    for (const p of places) {
      if (!p.ships) continue;
      expect(real.land.value.landing[p.tile]!).toBeGreaterThan(0.2);
      expect(p.lane.length).toBeGreaterThan(3);
      for (const i of p.lane) expect(map.waterBody[i]).toBe(OCEAN);
      for (let k = 1; k < p.lane.length; k++) expect(map.hasNeighbour(p.lane[k]!, (j) => j === p.lane[k - 1])).toBe(true);
    }
    // They have as much to eat as the farmers.
    const hungry = (of: readonly Farm[]) => of.filter((f) => f.hunger > 0.05).length / of.length;
    expect(hungry(houses)).toBeLessThan(0.1);
  });

  it('have summer farms up in the hills and fishing stations by the sea, shared by farms around', () => {
    const { outposts } = trade;
    const byId = new Map(outposts.map((o) => [o.id, o]));
    const users = new Map<number, number>();
    for (const f of farms) {
      f.out.forEach((id, kind) => {
        if (id < 0) return;
        users.set(id, (users.get(id) ?? 0) + 1);
        expect(f.craft).toBe(-1);
        const o = byId.get(id);
        if (o) expect(o.kind).toBe(kind);
      });
    }
    for (const [kind, least] of [[SUMMER, 30], [FISHING, 3]] as const) {
      const mine = outposts.filter((o) => o.kind === kind && o.farms > 0);
      expect(mine.length).toBeGreaterThan(least);
      for (const o of mine) {
        expect(map.waterBody[o.tile]).toBe(DRY);
        expect(o.farms).toBeLessThanOrEqual(OUTPOSTS[kind]!.room);
        expect(users.get(o.id) ?? 0).toBeLessThanOrEqual(o.farms);
        if (kind === FISHING) expect(map.hasNeighbour(o.tile, (j) => map.waterBody[j] === OCEAN)).toBe(true);
        else expect(map.ground[o.tile]!).toBeGreaterThan(100);
      }
    }
  });

  it('wear trails on dry land, joined up, from every farm', () => {
    const grid = trade.grid!;
    const size = 1 / Math.sqrt(3);
    const near = new Map<number, number>();
    let land = 0;
    const wet = new Set<number>();
    beyondShore(shoreEdges(map, size, 1), grid.x0, grid.y0, grid.cellKm, (x, y) => wet.add(y * grid.width + x));
    trade.trails.steps.forEach((key, k) => {
      expect(trade.trails.use[k]!).toBeGreaterThan(0);
      if (k > 0) expect(key).toBeGreaterThan(trade.trails.steps[k - 1]!);
      const step = stepOf(grid, key);
      if (step.kind === 'dock') near.set(step.a, 2);
      if (step.kind !== 'land') return;
      land++;
      for (const c of [step.a, step.b]) {
        near.set(c, (near.get(c) ?? 0) + 1);
        const h = pixelToHex(grid.x0 + (c % grid.width) * grid.cellKm, grid.y0 + Math.floor(c / grid.width) * grid.cellKm, size);
        expect(map.waterBody[map.indexOf(h.q, h.r)]).toBe(DRY);
        expect(wet.has(c)).toBe(false);
      }
    });
    // Farms and places stand on the drawn land too.
    expect([...farms, ...trade.places].filter((p) => wet.has(p.at))).toEqual([]);
    expect(land).toBeGreaterThan(5000);
    const homes = new Set([...farms.map((f) => f.at), ...trade.places.map((p) => p.at), ...trade.outposts.map((o) => o.at)]);
    // Trails don't end in the middle of nowhere, unless a farm there has been left.
    const ends = [...near].filter(([c, n]) => n === 1 && !homes.has(c)).length;
    expect(ends / near.size).toBeLessThan(0.03);
    const joined = farms.filter((f) => near.has(f.at)).length;
    expect(joined / farms.length).toBeGreaterThan(0.95);
    // Most farms lie along a way that goes on to others, not each at the end of its own.
    expect(farms.filter((f) => (near.get(f.at) ?? 0) > 1).length / farms.length).toBeGreaterThan(0.6);
    const [paths, bridleways, roads] = trade.km;
    expect(bridleways + roads).toBeGreaterThan(80);
    expect(bridleways + roads).toBeLessThan(paths);
    // The tiles know of them.
    const best = trade.trails.use.reduce((a, u, k) => (stepOf(grid, trade.trails.steps[k]!).kind === 'land' ? Math.max(a, u) : a), 0);
    const road = trade.road.reduce((a, l) => Math.max(a, l), 0);
    expect(road).toBeGreaterThan(0);
    expect(road).toBeLessThanOrEqual(levelOf(best));
  });

  it('change little by little from one year to the next', () => {
    const w = real.world();
    w.advanceYears(44);
    const uses = () => {
      const { steps, use } = w.people.state.farming!.trade.trails;
      return new Map(Array.from(steps, (key, k) => [key, use[k]!]));
    };
    let before = uses();
    for (let year = 0; year < 4; year++) {
      w.advanceYears(1);
      const now = uses();
      for (const [key, use] of now) expect(use).toBeLessThan(1.41 * (before.get(key) ?? 0) + 1.51);
      for (const [key, use] of before) if (use > 1) expect(now.get(key) ?? 0).toBeGreaterThan(0.85 * use);
      before = now;
    }
    w.end();
  }, 120000);

  it('make travelling quicker', () => {
    const { travel } = real;
    travel.setSeason(null);
    const from = [...trade.places].sort((a, b) => b.people - a.people)[0]!.tile;
    const wild = travel.reach('foot', from, 2).days;
    travel.setRoads(trade.road);
    const roads = travel.reach('foot', from, 2).days;
    travel.setRoads(null);
    let quicker = 0;
    for (let i = 0; i < map.count; i++) {
      expect(roads[i]!).toBeLessThanOrEqual(wild[i]! + 1e-6);
      if (roads[i]! < 0.95 * wild[i]!) quicker++;
    }
    expect(quicker).toBeGreaterThan(20);
  });
});

describe('odd worlds', () => {
  it('copes with a tiny map', () => {
    const w = island({ ...GAME_PARAMS, tilesAcross: 11 }).world();
    live(w, 60, () => {});
    expect(w.season.year).toBe(2);
    w.advanceYears(30);
    expect(w.year).toBe(32);
  });
});
