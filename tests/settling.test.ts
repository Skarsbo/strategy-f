import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { DRY, OCEAN } from '../src/core/map';
import type { MapParams } from '../src/core/params';
import { LandValues } from '../src/core/people/land';
import { ADULT_AGE, ageOf, needKcal, shipload } from '../src/core/people/person';
import type { SettlingOptions, SettlingState } from '../src/core/people/settling';
import { Travel } from '../src/core/people/travel';
import { createRng } from '../src/core/rng';
import { WEEKS_PER_YEAR } from '../src/core/season';
import { Wildlife } from '../src/core/wildlife';
import { World } from '../src/core/world';
import { GAME_PARAMS, TEST_PARAMS } from './testParams';

function island(params: MapParams) {
  const { map } = generateMap(params);
  const wildlife = new Wildlife(map, params);
  const land = new LandValues(map, params, wildlife);
  const travel = new Travel(map, params);
  return { map, wildlife, land, world: (o: SettlingOptions = {}) => new World(map, params, land, wildlife, travel, o) };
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
  it('brings families and single people, named and fit for work', () => {
    for (let k = 0; k < 20; k++) {
      const people = shipload(createRng(`ship ${k}`), 70, 0);
      expect(people.length).toBeGreaterThanOrEqual(27);
      expect(people.length).toBeLessThanOrEqual(33);
      expect(new Set(people.map((p) => p.name)).size).toBe(people.length);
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
  const spring: SettlingState[] = [];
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

  it('gets most of the people through two winters on what they catch, housed and fed', () => {
    const start = w.people.state.people.length + w.people.state.dead.length;
    live(w, 2 * WEEKS_PER_YEAR, (s) => {
      const camp = s.camp!;
      for (const v of [...Object.values(camp.stores), camp.wood, camp.huts, camp.boats]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(v)).toBe(true);
      }
      for (const p of s.people) {
        expect(p.reserve).toBeGreaterThan(0);
        expect(p.reserve).toBeLessThanOrEqual(1);
        // Out at sea to fish, or somewhere on land.
        expect(map.waterBody[p.tile] === DRY || p.task !== 'camp').toBe(true);
      }
      expect(s.people.length + s.dead.length).toBe(start);
      eaten += Object.values(camp.caught).reduce((a, b) => a + b, 0);
      if (w.season.shownWeek === 20) spring.push(structuredClone(s));
    });
    const { people, camp, known } = w.people.state;
    expect(people.length).toBeGreaterThan(0.75 * start);
    expect(camp!.huts).toBeGreaterThanOrEqual(people.length);
    expect(w.people.foodDays()).toBeGreaterThan(30);
    // The ship's food would have lasted 80 days: they live off the land.
    expect(eaten).toBeGreaterThan(1.5 * 365 * w.people.dailyNeed());
    expect(known.reduce((a, b) => a + b, 0)).toBeGreaterThan(spring[0]!.known.reduce((a, b) => a + b, 0) - 1);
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
    // Three groups each, on different shores: cold tents, hunger and illness in the first half year.
    const hardship = (o: SettlingOptions) => {
      let lean = 0;
      let deaths = 0;
      for (const seed of ['strategy', 'b', 'c']) {
        const w = island({ ...GAME_PARAMS, seed }).world(o);
        live(w, WEEKS_PER_YEAR + 15, (s) => {
          if (s.camp && s.people.length) lean += s.people.reduce((a, p) => a + 1 - p.reserve, 0) / s.people.length;
        });
        deaths += w.people.state.dead.length;
      }
      return { lean, deaths };
    };
    const may = hardship({});
    const november = hardship({ arrivalWeek: 44, provisionDays: 10 });
    expect(november.deaths).toBeGreaterThan(may.deaths);
    expect(november.lean).toBeGreaterThan(may.lean);
  }, 60000);
});

describe('odd worlds', () => {
  it('copes with a tiny map', () => {
    const w = island({ ...GAME_PARAMS, tilesAcross: 11 }).world();
    live(w, 60, () => {});
    expect(w.season.year).toBe(2);
  });
});
