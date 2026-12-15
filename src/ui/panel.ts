import type { MapStats } from '../core/gen';
import { RESOURCE_BY_ID, RESOURCE_GROUPS, RESOURCES, type ResourceId } from '../core/resources';
import { SPECIES, SPECIES_BY_ID, SPECIES_GROUPS, type SpeciesId } from '../core/wildlife';
import { cap, fmtM, plural } from './format';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The generator settings the panel edits. */
export interface GeneratorSettings {
  seed: string;
  tilesAcross: number;
  tileSizeKm: number;
  iceAgeCoolingC: number;
  iceAgeDurationKyr: number;
  seaLevelTempC: number;
  seasonalSwingC: number;
  precipitationMm: number;
}

type Climate = Pick<GeneratorSettings, 'seaLevelTempC' | 'seasonalSwingC' | 'precipitationMm'>;

/** Climate presets: sea-level mean temperature, seasonal swing (±) and precipitation. */
export const CLIMATES: Record<string, Climate> = {
  warm: { seaLevelTempC: 14, seasonalSwingC: 7, precipitationMm: 800 },
  maritime: { seaLevelTempC: 8, seasonalSwingC: 7, precipitationMm: 1000 },
  cool: { seaLevelTempC: 5, seasonalSwingC: 9, precipitationMm: 800 },
  boreal: { seaLevelTempC: 2, seasonalSwingC: 12, precipitationMm: 650 },
  subarctic: { seaLevelTempC: -2, seasonalSwingC: 12, precipitationMm: 500 },
  arctic: { seaLevelTempC: -8, seasonalSwingC: 10, precipitationMm: 300 },
};

export interface PanelCallbacks {
  onGenerate(settings: GeneratorSettings): void;
  onRandomSeed(): void;
  onModeChange(mode: string): void;
  onSpeciesChange(id: string): void;
  onResourceChange(id: string): void;
  onGridToggle(visible: boolean): void;
  onShadingToggle(visible: boolean): void;
  onIceToggle(visible: boolean): void;
  onFit(): void;
}

/** The settings panel: generator controls, map modes and map statistics. */
export class Panel {
  private seed = $<HTMLInputElement>('seed');
  private size = $<HTMLInputElement>('size');
  private tileSize = $<HTMLInputElement>('tile-size');
  private iceCooling = $<HTMLInputElement>('ice-cooling');
  private iceDuration = $<HTMLInputElement>('ice-duration');
  private climate = $<HTMLSelectElement>('climate');
  private seaTemp = $<HTMLInputElement>('sea-temp');
  private swing = $<HTMLInputElement>('swing');
  private rain = $<HTMLInputElement>('rain');
  private mode = $<HTMLSelectElement>('mode');
  private species = $<HTMLSelectElement>('species');
  private speciesLabel = $<HTMLLabelElement>('species-label');
  private speciesNote = $<HTMLDivElement>('species-note');
  private resource = $<HTMLSelectElement>('resource');
  private resourceLabel = $<HTMLLabelElement>('resource-label');
  private resourceNote = $<HTMLDivElement>('resource-note');
  private grid = $<HTMLInputElement>('grid');
  private shading = $<HTMLInputElement>('shading');
  private ice = $<HTMLInputElement>('ice');
  private stats = $<HTMLDivElement>('stats');

  constructor(cb: PanelCallbacks) {
    $<HTMLFormElement>('panel').addEventListener('submit', (e) => {
      e.preventDefault();
      cb.onGenerate({
        seed: this.seed.value.trim() || 'strategy',
        tilesAcross: Number(this.size.value) || 55,
        tileSizeKm: Number(this.tileSize.value) || 10,
        iceAgeCoolingC: numberOr(this.iceCooling.value, 8),
        iceAgeDurationKyr: numberOr(this.iceDuration.value, 100),
        seaLevelTempC: numberOr(this.seaTemp.value, 8),
        seasonalSwingC: numberOr(this.swing.value, 7),
        precipitationMm: numberOr(this.rain.value, 1000),
      });
    });
    this.climate.addEventListener('change', () => {
      const c = CLIMATES[this.climate.value];
      if (c) this.setClimate(c);
    });
    for (const el of [this.seaTemp, this.swing, this.rain]) {
      el.addEventListener('input', () => (this.climate.value = presetName(this.readClimate())));
    }
    $<HTMLButtonElement>('random').addEventListener('click', () => cb.onRandomSeed());
    this.mode.addEventListener('change', () => {
      this.showModeOptions();
      cb.onModeChange(this.mode.value);
    });
    for (const [group, label] of Object.entries(SPECIES_GROUPS)) {
      const g = document.createElement('optgroup');
      g.label = label;
      for (const s of SPECIES) if (s.group === group) g.append(new Option(cap(s.name), s.id));
      this.species.append(g);
    }
    this.species.addEventListener('change', () => {
      this.showModeOptions();
      cb.onSpeciesChange(this.species.value);
    });
    this.setSpecies('deer');
    for (const [group, label] of Object.entries(RESOURCE_GROUPS)) {
      const g = document.createElement('optgroup');
      g.label = label;
      for (const r of RESOURCES) if (r.group === group) g.append(new Option(cap(r.name), r.id));
      this.resource.append(g);
    }
    this.resource.addEventListener('change', () => {
      this.showModeOptions();
      cb.onResourceChange(this.resource.value);
    });
    this.setResource('bogIron');
    this.grid.addEventListener('change', () => cb.onGridToggle(this.grid.checked));
    this.shading.addEventListener('change', () => cb.onShadingToggle(this.shading.checked));
    this.ice.addEventListener('change', () => cb.onIceToggle(this.ice.checked));
    $<HTMLButtonElement>('fit').addEventListener('click', () => cb.onFit());

    // Collapsible, and collapsed from the start on small screens.
    const panel = $<HTMLFormElement>('panel');
    const toggle = $<HTMLButtonElement>('panel-toggle');
    const setOpen = (open: boolean) => {
      panel.classList.toggle('collapsed', !open);
      toggle.setAttribute('aria-expanded', String(open));
    };
    setOpen(!window.matchMedia('(max-width: 700px)').matches);
    toggle.addEventListener('click', () => setOpen(panel.classList.contains('collapsed')));

    // Fullscreen button where the browser supports it (not iPhone Safari).
    const fs = $<HTMLButtonElement>('fullscreen');
    fs.hidden = !document.fullscreenEnabled;
    fs.addEventListener('click', () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    });
  }

  setInputs(s: GeneratorSettings): void {
    this.seed.value = s.seed;
    this.size.value = String(s.tilesAcross);
    this.tileSize.value = String(s.tileSizeKm);
    this.iceCooling.value = String(s.iceAgeCoolingC);
    this.iceDuration.value = String(s.iceAgeDurationKyr);
    this.setClimate(s);
  }

  private setClimate(c: Climate): void {
    this.seaTemp.value = String(c.seaLevelTempC);
    this.swing.value = String(c.seasonalSwingC);
    this.rain.value = String(c.precipitationMm);
    this.climate.value = presetName(c);
  }

  private readClimate(): Climate {
    return {
      seaLevelTempC: Number(this.seaTemp.value),
      seasonalSwingC: Number(this.swing.value),
      precipitationMm: Number(this.rain.value),
    };
  }

  setIceChecked(on: boolean): void {
    this.ice.checked = on;
  }

  setShadingChecked(on: boolean): void {
    this.shading.checked = on;
  }

  setMode(mode: string): void {
    this.mode.value = mode;
    this.showModeOptions();
  }

  setSpecies(id: string): void {
    this.species.value = id;
    this.showModeOptions();
  }

  setResource(id: string): void {
    this.resource.value = id;
    this.showModeOptions();
  }

  /**
   * The species or resource menu for the wildlife and resources modes, with a
   * note on what the shown one is to people (and where a species goes in the year).
   */
  private showModeOptions(): void {
    const mode = this.mode.value;
    this.speciesLabel.hidden = mode !== 'wildlife';
    this.resourceLabel.hidden = mode !== 'resources';
    const info = SPECIES_BY_ID[this.species.value as SpeciesId];
    this.speciesNote.hidden = mode !== 'wildlife' || !info;
    if (info) {
      const migration = info.migration ? ` ${cap(info.migration.note)}.` : '';
      this.speciesNote.textContent = `${cap(info.use)}.${migration}`;
    }
    const res = RESOURCE_BY_ID[this.resource.value as ResourceId];
    this.resourceNote.hidden = mode !== 'resources' || !res;
    if (res) this.resourceNote.textContent = res.note;
  }

  setGridChecked(on: boolean): void {
    this.grid.checked = on;
  }

  showStats(s: MapStats, tilesAcross: number, tileSizeKm: number): void {
    const pct = (n: number) => `${Math.round((100 * n) / s.tiles)}%`;
    this.stats.textContent = [
      `${s.tiles.toLocaleString()} tiles · ${tilesAcross * tileSizeKm} km across`,
      `Land ${pct(s.landTiles)} · ${s.landmasses} landmasses`,
      `Lakes ${s.lakeCount} (${s.lakeTiles} tiles) · river tiles ${s.riverTiles}`,
      `Ice age: ${plural(s.glaciatedTiles, 'tile')} under ice · ${s.tidewaterGlaciers} reached the sea · ` +
        `${plural(s.fjordTiles, 'fjord tile')} · ${plural(s.waterfalls, 'waterfall')}`,
      `Highest ${fmtM(s.highestM)} · deepest ${fmtM(s.deepestM)}`,
      `Generated in ${s.generationMs.toFixed(0)} ms`,
    ].join('\n');
  }
}










/** The preset with exactly these values, or 'custom'. */
function presetName(c: Climate): string {
  for (const [name, p] of Object.entries(CLIMATES)) {
    if (p.seaLevelTempC === c.seaLevelTempC && p.seasonalSwingC === c.seasonalSwingC && p.precipitationMm === c.precipitationMm) {
      return name;
    }
  }
  return 'custom';
}

/** The number in an input, or `fallback` if it is empty or not a number (0 is kept). */
function numberOr(value: string, fallback: number): number {
  const n = value.trim() === '' ? NaN : Number(value);
  return Number.isFinite(n) ? n : fallback;
}
