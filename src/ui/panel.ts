import type { MapStats } from '../core/gen';
import { DRY, OCEAN, type HexMap } from '../core/map';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface PanelCallbacks {
  onGenerate(seed: string, tilesAcross: number, tileSizeKm: number): void;
  onRandomSeed(): void;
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
  private grid = $<HTMLInputElement>('grid');
  private shading = $<HTMLInputElement>('shading');
  private ice = $<HTMLInputElement>('ice');
  private stats = $<HTMLDivElement>('stats');
  private tile = $<HTMLDivElement>('tile');

  constructor(cb: PanelCallbacks) {
    $<HTMLFormElement>('panel').addEventListener('submit', (e) => {
      e.preventDefault();
      cb.onGenerate(
        this.seed.value.trim() || 'strategy',
        Number(this.size.value) || 55,
        Number(this.tileSize.value) || 10,
      );
    });
    $<HTMLButtonElement>('random').addEventListener('click', () => cb.onRandomSeed());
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

  setInputs(seed: string, tilesAcross: number, tileSizeKm: number): void {
    this.seed.value = seed;
    this.size.value = String(tilesAcross);
    this.tileSize.value = String(tileSizeKm);
  }

  setIceChecked(on: boolean): void {
    this.ice.checked = on;
  }

  setShadingChecked(on: boolean): void {
    this.shading.checked = on;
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

  showTile(map: HexMap | null, i: number, riverMinFlow: number): void {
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
      const river = wb === DRY && f >= riverMinFlow ? ' · river' : '';
      lines.push(`Outflow ${f.toFixed(f < 100 ? 1 : 0)} m³/s${river}`);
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

function fmtM(m: number): string {
  return `${Math.round(m).toLocaleString()} m`;
}
