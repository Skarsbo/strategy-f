import type { HexMap } from './map';
import type { LandValues } from './people/land';
import { Settling, type SettlingOptions, type SettlingState } from './people/settling';
import type { Travel } from './people/travel';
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
  private yearStart: { people: SettlingState; wildlife: WildlifeState };

  constructor(map: HexMap, params: SeasonParams, land: LandValues, wildlife: Wildlife, travel: Travel, options: SettlingOptions = {}) {
    this.wildlife = wildlife;
    this.season = new SeasonSim(map, params);
    this.people = new Settling(map, params, land, wildlife, travel, this.season, options);
    this.untouched = wildlife.save();
    this.yearStart = { people: structuredClone(this.people.state), wildlife: this.untouched };
  }

  step(): void {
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
