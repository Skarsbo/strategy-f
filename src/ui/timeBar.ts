import { weekLabel } from '../core/season';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface TimeBarCallbacks {
  /** Play or pause. */
  onPlay(playing: boolean): void;
  /** The user moved the week slider. */
  onWeek(week: number): void;
  /** Another speed was chosen. */
  onSpeed(): void;
  /** Back to the typical-summer view. */
  onOff(): void;
}

/** Play/pause, week slider, date and speed for the season cycle. */
export class TimeBar {
  private play = $<HTMLButtonElement>('time-play');
  private week = $<HTMLInputElement>('time-week');
  private label = $<HTMLSpanElement>('time-label');
  private speed = $<HTMLSelectElement>('time-speed');
  private off = $<HTMLButtonElement>('time-off');
  private playing = false;

  constructor(cb: TimeBarCallbacks) {
    this.play.addEventListener('click', () => {
      this.setPlaying(!this.playing);
      cb.onPlay(this.playing);
    });
    this.week.addEventListener('input', () => cb.onWeek(Number(this.week.value)));
    this.speed.addEventListener('change', () => cb.onSpeed());
    this.off.addEventListener('click', () => cb.onOff());
    // Don't keep focus on the buttons, so Space goes to the map's shortcut, not a second click.
    for (const el of [this.play, this.off]) el.addEventListener('click', () => el.blur());
  }

  get weeksPerSecond(): number {
    return Number(this.speed.value);
  }

  /** Whether to go by whole years rather than weeks. */
  get byYears(): boolean {
    return this.speed.value === 'year';
  }

  /** The week on the slider. */
  get selectedWeek(): number {
    return Number(this.week.value);
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  setPlaying(on: boolean): void {
    this.playing = on;
    this.play.textContent = on ? '❚❚' : '▶';
    this.play.setAttribute('aria-label', on ? 'Pause' : 'Play');
  }

  /** Show a simulated week, or null for the typical-summer view; with `whole`, a year without its weeks. */
  show(year: number | null, week: number, whole = false): void {
    this.week.value = String(week);
    this.label.textContent = year === null ? 'Typical summer' : whole ? `Year ${year}` : `Year ${year} · ${weekLabel(week)}`;
    // Keeps its room, so that nothing in the bar moves.
    this.off.style.visibility = year === null ? 'hidden' : 'visible';
  }
}
