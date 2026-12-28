import type { HexMap } from './map';
import type { LandValues } from './people/land';
import { Settling, type SettlingOptions, type SettlingParams, type SettlingState } from './people/settling';
import type { Travel } from './people/travel';
import type { Resources } from './resources';
import { type SeasonParams, SeasonSim, WEEKS_PER_YEAR } from './season';
import type { Wildlife, WildlifeState } from './wildlife';

/**
 * The island through time: seasons, people and wildlife together, a week at a
 * time. Like the seasons it can go back within the year, but not further.
 */
export class World {
  readonly season: SeasonSim;
  readonly people: Settling;
  private readonly wildlife: Wildlife;
  private readonly untouched: WildlifeState;
  /** The year the people have come to, when the seasons are left behind. */
  private ahead: number | null = null;
  private yearStart: { people: SettlingState; wildlife: WildlifeState };

  constructor(map: HexMap, params: SeasonParams & SettlingParams, land: LandValues, wildlife: Wildlife, travel: Travel, resources: Resources, options: SettlingOptions = {}) {
    this.wildlife = wildlife;
    this.season = new SeasonSim(map, params);
    this.people = new Settling(map, params, land, wildlife, travel, this.season, resources, options);
    this.untouched = wildlife.save();
    this.yearStart = { people: structuredClone(this.people.state), wildlife: this.untouched };
  }

  /** The year the people have come to. */
  get year(): number {
    return this.ahead ?? this.season.year;
  }

  /** Whether the seasons are left behind: the people are at the start of `year`. */
  get skipping(): boolean {
    return this.ahead !== null;
  }

  /**
   * On to the start of a later year. Once people live on farms this skips the
   * weeks, and leaves the seasons behind until `catchUp` (or any other step).
   */
  advanceYears(years: number): void {
    const target = this.year + years;
    while (this.year < target) {
      if (this.ahead === null && !this.people.settled) {
        this.step();
        continue;
      }
      this.people.restOfYear(this.year, this.ahead === null ? this.season.shownWeek : -1);
      this.ahead = this.year + 1;
    }
  }

  /** Bring the seasons to where the people are. */
  catchUp(): void {
    if (this.ahead === null) return;
    this.season.jumpToYear(this.ahead);
    this.ahead = null;
    this.yearStart = { people: structuredClone(this.people.state), wildlife: this.wildlife.save() };
  }

  step(): void {
    this.catchUp();
    if (this.season.shownWeek === WEEKS_PER_YEAR - 1) {
      // The new year: animals breed and spread.
      if (this.people.state.people.length) this.wildlife.step();
      this.yearStart = { people: structuredClone(this.people.state), wildlife: this.wildlife.save() };
    }
    this.season.step();
    this.people.step();
  }

  /** Show the given week of the current year, going back to its start if need be. */
  goToWeek(week: number): void {
    this.catchUp();
    const target = Math.max(0, Math.min(WEEKS_PER_YEAR - 1, Math.floor(week)));
    if (target === this.season.shownWeek) return;
    if (target < this.season.shownWeek) {
      this.season.restartYear();
      this.people.restore(structuredClone(this.yearStart.people));
      this.wildlife.restore(this.yearStart.wildlife);
    }
    while (this.season.shownWeek < target) this.step();
  }

  /** Leave the island as it was before anybody came. */
  end(): void {
    this.wildlife.restore(this.untouched);
  }
}
