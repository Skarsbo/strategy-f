import type { MapStats } from '../core/gen';
import { BIOME_NAMES } from '../core/gen/biome';
import { SOIL_INFO } from '../core/gen/soil';
import { DRY, OCEAN, type HexMap } from '../core/map';
import { snowDepthM, type SeasonSim } from '../core/season';
import { abundanceLabel, SPECIES, SPECIES_BY_ID, SPECIES_GROUPS, type SpeciesId, type Wildlife } from '../core/wildlife';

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
  onGridToggle(visible: boolean): void;
  onShadingToggle(visible: boolean): void;
  onIceToggle(visible: boolean): void;
  onFit(): void;
}

/** The HTML overlay: generator controls, map statistics and the hovered-tile readout. */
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
  private grid = $<HTMLInputElement>('grid');
  private shading = $<HTMLInputElement>('shading');
  private ice = $<HTMLInputElement>('ice');
  private stats = $<HTMLDivElement>('stats');
  private tile = $<HTMLDivElement>('tile');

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
      this.speciesLabel.hidden = this.mode.value !== 'wildlife';
      this.showSpeciesNote();
      cb.onModeChange(this.mode.value);
    });
    for (const [group, label] of Object.entries(SPECIES_GROUPS)) {
      const g = document.createElement('optgroup');
      g.label = label;
      for (const s of SPECIES) if (s.group === group) g.append(new Option(cap(s.name), s.id));
      this.species.append(g);
    }
    this.species.addEventListener('change', () => {
      this.showSpeciesNote();
      cb.onSpeciesChange(this.species.value);
    });
    this.setSpecies('deer');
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
    this.speciesLabel.hidden = mode !== 'wildlife';
    this.showSpeciesNote();
  }

  setSpecies(id: string): void {
    this.species.value = id;
    this.showSpeciesNote();
  }

  /** What the shown species is to people, and where it goes in the year. */
  private showSpeciesNote(): void {
    const info = SPECIES_BY_ID[this.species.value as SpeciesId];
    this.speciesNote.hidden = this.mode.value !== 'wildlife' || !info;
    if (!info) return;
    const migration = info.migration ? ` ${cap(info.migration.note)}.` : '';
    this.speciesNote.textContent = `${cap(info.use)}.${migration}`;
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

  showTile(
    map: HexMap | null,
    i: number,
    riverMinFlow: number,
    season: SeasonSim | null = null,
    wildlife: Wildlife | null = null,
  ): void {
    if (!map || i < 0) {
      this.tile.hidden = true;
      return;
    }
    const wb = map.waterBody[i]!;
    const kind = wb === DRY ? 'Land' : wb === OCEAN ? 'Ocean' : `Lake #${wb - 1}`;
    const lines = [`${kind}  (q ${map.q[i]}, r ${map.r[i]})`];
    if (wb === DRY) {
      const g = map.ground[i]!;
      lines.push(`Altitude ${fmtM(g)}`);
      lines.push(`Water table ${fmtM(map.water[i]!)} (${fmtM(g - map.water[i]!)} down)`);
    } else {
      lines.push(`Water surface ${fmtM(map.water[i]!)}`);
      lines.push(`${wb === OCEAN ? 'Seabed' : 'Lakebed'} ${fmtM(map.ground[i]!)}`);
      lines.push(`Depth ${fmtM(map.depth(i))}`);
    }
    const t = map.temperature[i]!;
    const swing = map.seasonality[i]!;
    lines.push(`Climate ${fmtC(t)} mean (${fmtC(t - swing)} to ${fmtC(t + swing)}), ${fmtMm(map.precipitation[i]!)}`);
    if (season) {
      const parts = [fmtC(season.temperature[i]!)];
      if (wb !== OCEAN) parts.push(`${Math.round(season.precipitation[i]!)} mm`);
      const snow = season.snow[i]!;
      if (snow >= 1) parts.push(`snow ${fmtSnow(snowDepthM(snow))}`);
      if (wb !== DRY && wb !== OCEAN && season.lakeIce[i]! > 0.5) parts.push('ice');
      if (wb === OCEAN && season.seaIce[i]! > 0.5) parts.push('sea ice');
      if (wb !== OCEAN && season.flow[i]! >= riverMinFlow) parts.push(`river ${season.flow[i]!.toFixed(0)} m³/s`);
      if (wb === DRY && Math.abs(season.sunlight[i]! - 1) >= 0.05) parts.push(`sun ${fmtPct(season.sunlight[i]!)}`);
      lines.push(`This week: ${parts.join(', ')}`);
    }
    if (wb === DRY && Math.abs(map.insolation[i]! - 1) >= 0.01) {
      lines.push(`Summer sunlight ${fmtPct(map.insolation[i]!)} of level ground`);
    }
    if (wb === DRY) {
      lines.push(`${cap(BIOME_NAMES[map.biome[i] as 0])} · ${SOIL_INFO[map.soil[i] as 0].name}, ${fmtSoil(map.soilDepth[i]!)}`);
    }
    const ice = map.iceFlux[i]!;
    const carved = map.glacialErosion[i]!;
    if (ice > 0) {
      const h = map.iceThickness[i]!;
      lines.push(`Ice age: glacier ${fmtM(h)} thick, surface ${fmtM(map.iceSurface[i]!)}`);
      lines.push(`Ice flow ${fmtIce(ice)}`);
    }
    if (map.waterfall[i]! > 0) lines.push(`Waterfall ${fmtM(map.waterfall[i]!)} (hanging valley)`);
    if (carved >= 1) lines.push(`Carved ${fmtM(carved)} deeper by ice`);
    else if (carved <= -1) lines.push(`End moraine ${fmtM(-carved)}`);
    if (wb !== OCEAN) {
      const f = map.flow[i]!;
      const river = wb !== DRY ? '' : f >= riverMinFlow ? ' · river' : f >= 0.2 ? ' · stream' : '';
      lines.push(`Outflow ${f.toFixed(f < 100 ? 1 : 0)} m³/s${river}`);
    }
    if (wildlife) {
      const week = season?.shownWeek ?? -1;
      const found = SPECIES.map((s) => ({ s, rel: wildlife.relative(s.id, i, week) }))
        .filter((x) => x.rel >= 0.05)
        .sort((a, b) => b.rel - a.rel)
        .map((x) => `${x.s.name} ${abundanceLabel(x.rel)}${x.s.dangerous ? ' (!)' : ''}`);
      if (found.length) lines.push(`Wildlife: ${found.join(', ')}`);
    }
    this.tile.textContent = lines.join('\n');
    this.tile.hidden = false;
  }
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
}

function fmtIce(m3PerYear: number): string {
  const km3 = m3PerYear / 1e9;
  return `${km3 >= 1 ? km3.toFixed(1) : km3.toFixed(2)} km³ ice/yr`;
}

function fmtPct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function fmtM(m: number): string {
  return `${Math.round(m).toLocaleString()} m`;
}

function fmtC(c: number): string {
  return `${c < 0 ? '−' : ''}${Math.abs(c).toFixed(0)} °C`;
}

function fmtMm(mm: number): string {
  return `${(Math.round(mm / 10) * 10).toLocaleString()} mm/yr`;
}

function fmtSnow(m: number): string {
  return m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(1)} m`;
}

function fmtSoil(m: number): string {
  return m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(0)} m`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The number in an input, or `fallback` if it is empty or not a number (0 is kept). */
/** The preset with exactly these values, or 'custom'. */
function presetName(c: Climate): string {
  for (const [name, p] of Object.entries(CLIMATES)) {
    if (p.seaLevelTempC === c.seaLevelTempC && p.seasonalSwingC === c.seasonalSwingC && p.precipitationMm === c.precipitationMm) {
      return name;
    }
  }
  return 'custom';
}

function numberOr(value: string, fallback: number): number {
  const n = value.trim() === '' ? NaN : Number(value);
  return Number.isFinite(n) ? n : fallback;
}
