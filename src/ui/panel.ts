import type { MapStats } from '../core/gen';
import { DEFAULT_PARAMS } from '../core/params';
import { GOOD_BY_ID, GOODS, type GoodId } from '../core/people/goods';
import { LAND_VALUE_BY_ID, LAND_VALUE_GROUPS, LAND_VALUES, type LandValueId } from '../core/people/land';
import { TRAVEL_MODE_BY_ID, TRAVEL_MODES, type TravelMode } from '../core/people/travel';
import { RESOURCE_BY_ID, RESOURCE_GROUPS, RESOURCES, type ResourceId } from '../core/resources';
import { SPECIES, SPECIES_BY_ID, SPECIES_GROUPS, type SpeciesId } from '../core/wildlife';
import { cap, fmtM, plural } from './format';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The generator settings the panel edits. */
export interface GeneratorSettings {
  seed: string;
  tilesAcross: number;
}

export interface PanelCallbacks {
  onGenerate(settings: GeneratorSettings): void;
  onRandomSeed(): void;
  onModeChange(mode: string): void;
  onSpeciesChange(id: string): void;
  onResourceChange(id: string): void;
  onLandValueChange(id: string): void;
  onTravelModeChange(id: string): void;
  onTradeViewChange(id: string): void;
  onGridToggle(visible: boolean): void;
  onShadingToggle(visible: boolean): void;
  onIceToggle(visible: boolean): void;
  onFit(): void;
}

const PEOPLE_NOTE = 'Brown squares are farms (outlined or faint: empty ones), white ones meeting places; the biggest have grown into towns. Zoomed in, green squares are summer farms and blue ones fishing stations. Dashed black lines are trails: the longer the dashes, the more they are used. Light lines are boat routes, yellowish ones ships from abroad. Land nobody has seen is dark. Press ▶: the first ship comes in May of year 1. Choose “Years” to see the island fill up; that takes some minutes.';
const TRADE_NOTE = 'Green places sell it, orange ones buy; the wider the line, the more goes that way.';
const TRADE_ALL_NOTE = 'All goods between the meeting places: the wider the line, the more weight goes that way.';

/** The settings panel: generator controls, map modes and map statistics. */
export class Panel {
  private seed = $<HTMLInputElement>('seed');
  private size = $<HTMLInputElement>('size');
  private mode = $<HTMLSelectElement>('mode');
  private species = $<HTMLSelectElement>('species');
  private speciesLabel = $<HTMLLabelElement>('species-label');
  private speciesNote = $<HTMLDivElement>('species-note');
  private resource = $<HTMLSelectElement>('resource');
  private resourceLabel = $<HTMLLabelElement>('resource-label');
  private resourceNote = $<HTMLDivElement>('resource-note');
  private land = $<HTMLSelectElement>('land');
  private landLabel = $<HTMLLabelElement>('land-label');
  private landNote = $<HTMLDivElement>('land-note');
  private travel = $<HTMLSelectElement>('travel');
  private travelLabel = $<HTMLLabelElement>('travel-label');
  private travelNote = $<HTMLDivElement>('travel-note');
  private goods = $<HTMLSelectElement>('goods');
  private goodsLabel = $<HTMLLabelElement>('goods-label');
  private peopleNote = $<HTMLDivElement>('people-note');
  private grid = $<HTMLInputElement>('grid');
  private shading = $<HTMLInputElement>('shading');
  private ice = $<HTMLInputElement>('ice');
  private stats = $<HTMLDivElement>('stats');

  constructor(cb: PanelCallbacks) {
    $<HTMLFormElement>('panel').addEventListener('submit', (e) => {
      e.preventDefault();
      cb.onGenerate({
        seed: this.seed.value.trim() || 'strategy',
        tilesAcross: Number(this.size.value) || DEFAULT_PARAMS.tilesAcross,
      });
    });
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
    for (const [group, label] of Object.entries(LAND_VALUE_GROUPS)) {
      const g = document.createElement('optgroup');
      g.label = label;
      for (const v of LAND_VALUES) if (v.group === group) g.append(new Option(cap(v.name), v.id));
      this.land.append(g);
    }
    this.land.addEventListener('change', () => {
      this.showModeOptions();
      cb.onLandValueChange(this.land.value);
    });
    this.setLandValue('farm');
    for (const m of TRAVEL_MODES) this.travel.append(new Option(cap(m.name), m.id));
    this.travel.addEventListener('change', () => {
      this.showModeOptions();
      cb.onTravelModeChange(this.travel.value);
    });
    this.setTravelMode('foot');
    this.goods.append(new Option('Farms and roads', 'roads'), new Option('Trade: all goods', 'all'));
    for (const g of GOODS) this.goods.append(new Option(`Trade: ${g.name}`, g.id));
    this.goods.addEventListener('change', () => {
      this.showModeOptions();
      cb.onTradeViewChange(this.goods.value);
    });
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

  setLandValue(id: string): void {
    this.land.value = id;
    this.showModeOptions();
  }

  setTradeView(id: string): void {
    this.goods.value = id;
    this.showModeOptions();
  }

  setTravelMode(id: string): void {
    this.travel.value = id;
    this.showModeOptions();
  }

  /**
   * The menu that goes with the wildlife, resources, land use and travel modes, with a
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
    this.landLabel.hidden = mode !== 'land';
    const value = LAND_VALUE_BY_ID[this.land.value as LandValueId];
    this.landNote.hidden = mode !== 'land' || !value;
    if (value) this.landNote.textContent = value.note;
    this.goodsLabel.hidden = this.peopleNote.hidden = mode !== 'people';
    const good = GOOD_BY_ID[this.goods.value as GoodId];
    this.peopleNote.textContent = good ? `${good.note} ${TRADE_NOTE}` : this.goods.value === 'all' ? TRADE_ALL_NOTE : PEOPLE_NOTE;
    this.travelLabel.hidden = mode !== 'travel';
    const travel = TRAVEL_MODE_BY_ID[this.travel.value as TravelMode];
    this.travelNote.hidden = mode !== 'travel' || !travel;
    if (travel) this.travelNote.textContent = travel.note;
  }

  setGridChecked(on: boolean): void {
    this.grid.checked = on;
  }

  /** `overrides`: generator settings changed from the game's own by the address, if any. */
  showStats(s: MapStats, tilesAcross: number, tileSizeKm: number, overrides: string[]): void {
    const pct = (n: number) => `${Math.round((100 * n) / s.tiles)}%`;
    this.stats.textContent = [
      `${s.tiles.toLocaleString()} tiles · ${tilesAcross * tileSizeKm} km across`,
      `Land ${pct(s.landTiles)} · ${s.landmasses} landmasses`,
      `Lakes ${s.lakeCount} (${s.lakeTiles} tiles) · river tiles ${s.riverTiles}`,
      `Ice age: ${plural(s.glaciatedTiles, 'tile')} under ice · ${s.tidewaterGlaciers} reached the sea · ` +
        `${plural(s.fjordTiles, 'fjord tile')} · ${plural(s.waterfalls, 'waterfall')}`,
      `Highest ${fmtM(s.highestM)} · deepest ${fmtM(s.deepestM)}`,
      `Generated in ${s.generationMs.toFixed(0)} ms`,
      ...(overrides.length ? [`Test settings from the address: ${overrides.join(', ')}`] : []),
    ].join('\n');
  }
}
