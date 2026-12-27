import type { Rng } from '../rng';
import { WEEKS_PER_YEAR } from '../season';

/**
 * The people themselves: who comes with the first ship, what each needs to eat
 * and can do, and what they die of besides hunger and accidents.
 */

export type Skill = 'fish' | 'hunt' | 'craft' | 'farm';

export type Task = 'sail' | 'fish' | 'shore' | 'hunt' | 'gather' | 'wood' | 'build' | 'craft' | 'scout' | 'hay' | 'farm' | 'care' | 'camp' | 'sick' | 'child';

/** What people are doing, as in "5 fishing". */
export const TASK_NAMES: Record<Task, string> = {
  sail: 'sailing',
  fish: 'fishing',
  shore: 'gathering on the shore',
  hunt: 'hunting',
  gather: 'gathering eggs, berries and nuts',
  wood: 'cutting firewood',
  build: 'building huts',
  craft: 'building boats',
  scout: 'exploring',
  hay: 'making hay',
  farm: 'working on the farm',
  care: 'minding the small children',
  camp: 'busy in camp',
  sick: 'ill',
  child: 'too young to work',
};

export interface Person {
  id: number;
  name: string;
  sex: 'm' | 'f';
  /** Week of birth, counted from the start of year 0 (negative: before that). */
  born: number;
  /** Ids; -1 if unknown or none. */
  mother: number;
  father: number;
  partner: number;
  /** Those they came with on the ship; later, the farm they live on (-1: none). */
  household: number;
  /** How well they do each kind of work, around 1. */
  skill: Record<Skill, number>;
  /** 0–1: how much they dare, and how well they like to be alone. */
  bold: number;
  solitary: number;
  /** Body reserves: 1 well fed, 0 starved to death. */
  reserve: number;
  /** Weeks of illness left. */
  sick: number;
  /** Week a woman's youngest child was born (NEVER: none). */
  lastBirth: number;
  /** Where they spent the week, and what they mostly did. */
  tile: number;
  task: Task;
}

/** Long ago. */
export const NEVER = -1e6;

export function ageOf(p: Person, absWeek: number): number {
  return (absWeek - p.born) / WEEKS_PER_YEAR;
}

/** Old enough for real work, and for the light work of children. */
export const ADULT_AGE = 16;
export const HELPER_AGE = 7;
/** Children younger than this need minding. */
export const SMALL_CHILD_AGE = 5;

/**
 * Food a person needs (kcal a day). Adults at hard work outdoors: about 2.1 ×
 * the basal rate (FAO/WHO/UNU 2001 has 1.76 for active and 2.25 for vigorous
 * lives; Gambian farmers in the busy season reached 2.4).
 */
export function needKcal(sex: 'm' | 'f', age: number): number {
  if (age < 1) return 300; // the rest is mother's milk
  if (age < ADULT_AGE) return 1000 + (age - 1) * (sex === 'm' ? 130 : 105);
  const adult = sex === 'm' ? 3400 : 2700;
  return age < 55 ? adult : adult * 0.85;
}

/** Work done in a day against a grown person's. */
export function workShare(age: number): number {
  if (age < HELPER_AGE) return 0;
  if (age < 12) return 0.35;
  if (age < ADULT_AGE) return 0.7;
  return age < 55 ? 1 : age < 65 ? 0.75 : 0.45;
}

/**
 * Chance of dying within a year from illness and age, for well-fed, housed
 * people; rough, from the shape of pre-industrial life tables (about a third
 * dead before adulthood). Hunger, cold and accidents come on top.
 */
export function yearlyDeathRisk(age: number): number {
  if (age < 1) return 0.17;
  if (age < 5) return 0.03;
  if (age < 15) return 0.006;
  if (age < 50) return 0.009;
  if (age < 65) return 0.025;
  return 0.07;
}

/** Time between a birth and the earliest next one (years): nursing, and carrying the next. */
const CHILD_SPACING = 1.2;
/** Dying in childbirth, per birth. */
export const CHILDBIRTH_DEATH = 0.01;

/**
 * Births per year for a married woman who isn't nursing, by age: with the
 * spacing, a child every 2½ years or so in her twenties, seven or eight in a
 * marriage that lasts from 20 to 45 (as where nobody limits births).
 */
export function yearlyBirths(mother: Person, absWeek: number): number {
  if (mother.sex !== 'f' || mother.partner < 0 || absWeek - mother.lastBirth < CHILD_SPACING * WEEKS_PER_YEAR) return 0;
  const age = ageOf(mother, absWeek);
  if (age < 17 || age >= 46) return 0;
  return age < 20 ? 0.5 : age < 30 ? 0.8 : age < 35 ? 0.65 : age < 40 ? 0.45 : 0.18;
}

/** A newborn child of this mother. */
export function newborn(mother: Person, id: number, absWeek: number, rng: Rng): Person {
  const sex = rng.next() < 0.512 ? 'm' : 'f';
  const names = sex === 'm' ? MEN : WOMEN;
  mother.lastBirth = absWeek;
  return {
    id,
    name: names[rng.int(0, names.length - 1)]!,
    sex,
    born: absWeek,
    mother: mother.id,
    father: mother.partner,
    partner: -1,
    household: mother.household,
    skill: randomSkills(rng),
    bold: rng.next(),
    solitary: rng.next(),
    reserve: 1,
    sick: 0,
    lastBirth: NEVER,
    tile: mother.tile,
    task: 'child',
  };
}

function randomSkills(rng: Rng): Record<Skill, number> {
  const skill = () => 0.7 + 0.6 * ((rng.next() + rng.next()) / 2);
  return { fish: skill(), hunt: skill(), craft: skill(), farm: skill() };
}

const MEN = ['Arne', 'Asgeir', 'Bjarne', 'Bjørn', 'Brand', 'Dag', 'Egil', 'Einar', 'Eirik', 'Erling', 'Finn', 'Frode', 'Geir', 'Gorm', 'Grim', 'Gunnar', 'Halvard', 'Harald', 'Helge', 'Håkon', 'Ivar', 'Kåre', 'Ketil', 'Leif', 'Odd', 'Olav', 'Orm', 'Ragnar', 'Roald', 'Rolf', 'Sigurd', 'Skjalg', 'Snorre', 'Stein', 'Svein', 'Tore', 'Torgeir', 'Trygve', 'Ulf', 'Vidar'];
const WOMEN = ['Alfhild', 'Alva', 'Astrid', 'Aud', 'Bergljot', 'Bergtora', 'Borghild', 'Dagny', 'Eir', 'Embla', 'Frida', 'Gerd', 'Gjertrud', 'Gro', 'Gudrun', 'Gunnhild', 'Gyda', 'Halldis', 'Helga', 'Hild', 'Idunn', 'Inga', 'Ingrid', 'Jorunn', 'Liv', 'Ragna', 'Ragnhild', 'Randi', 'Runa', 'Signe', 'Sigrid', 'Siv', 'Solveig', 'Svanhild', 'Tora', 'Tordis', 'Torunn', 'Tyra', 'Unn', 'Yngvild'];

/** The people of one ship: families, and young people on their own, more men than women. Ids count up from `firstId`. */
export function shipload(rng: Rng, absWeek: number, tile: number, firstId = 0): Person[] {
  const men = shuffled(MEN, rng);
  const women = shuffled(WOMEN, rng);
  const people: Person[] = [];
  let household = 0;
  const add = (sex: 'm' | 'f', age: number, more: Partial<Person> = {}): Person => {
    const p: Person = {
      id: firstId + people.length,
      name: (sex === 'm' ? men : women).pop()!,
      sex,
      born: Math.floor(absWeek - age * WEEKS_PER_YEAR),
      mother: -1,
      father: -1,
      partner: -1,
      household,
      skill: randomSkills(rng),
      bold: rng.next(),
      solitary: rng.next(),
      reserve: rng.range(0.85, 1),
      sick: 0,
      lastBirth: NEVER,
      tile,
      task: 'sail',
      ...more,
    };
    people.push(p);
    return p;
  };
  const size = rng.int(27, 33);
  while (people.length < size) {
    const roll = rng.next();
    if (people.length === 0 || (roll < 0.5 && size - people.length >= 2)) {
      // A couple; the first one leads the group.
      const wife = add('f', people.length === 0 ? rng.range(28, 38) : rng.range(18, 40));
      const herAge = ageOf(wife, absWeek);
      const husband = add('m', herAge + rng.range(0, 8), { partner: wife.id });
      wife.partner = husband.id;
      let next = rng.range(0, 3);
      while (next < Math.min(14, herAge - 18) && people.length < size) {
        // Some have died, some stayed behind.
        if (rng.next() < 0.6) {
          const child = add(rng.next() < 0.51 ? 'm' : 'f', next, { mother: wife.id, father: husband.id });
          wife.lastBirth = Math.max(wife.lastBirth, child.born);
        }
        next += rng.range(1.8, 3.5);
      }
    } else {
      // On their own: farmhands, servants, younger sons and daughters.
      add(rng.next() < 0.68 ? 'm' : 'f', rng.range(16, 42));
    }
    household++;
  }
  return people;
}

function shuffled(names: readonly string[], rng: Rng): string[] {
  const a = [...names];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
