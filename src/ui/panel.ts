import type { MapStats } from '../core/gen';
import { DRY, OCEAN, type HexMap } from '../core/map';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface PanelCallbacks {
  onGenerate(seed: string, tilesAcross: number): void;
  onRandomSeed(): void;
  onGridToggle(visible: boolean): void;
  onFit(): void;
}

/** The HTML overlay: generator controls, map statistics and the hovered-tile readout. */
export class Panel {
  private seed = $<HTMLInputElement>('seed');
  private size = $<HTMLInputElement>('size');
  private grid = $<HTMLInputElement>('grid');
  private stats = $<HTMLDivElement>('stats');
  private tile = $<HTMLDivElement>('tile');

  constructor(cb: PanelCallbacks) {
    $<HTMLFormElement>('panel').addEventListener('submit', (e) => {
      e.preventDefault();
      cb.onGenerate(this.seed.value.trim() || 'strategy', Number(this.size.value) || 55);
    });
    $<HTMLButtonElement>('random').addEventListener('click', () => cb.onRandomSeed());
    this.grid.addEventListener('change', () => cb.onGridToggle(this.grid.checked));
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

  setInputs(seed: string, tilesAcross: number): void {
    this.seed.value = seed;
    this.size.value = String(tilesAcross);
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
    if (wb !== OCEAN) {
      const f = map.flow[i]!;
      const river = wb === DRY && f >= riverMinFlow ? ' · river' : '';
      lines.push(`Outflow ${f.toFixed(f < 100 ? 1 : 0)} m³/s${river}`);
    }
    this.tile.textContent = lines.join('\n');
    this.tile.hidden = false;
  }
}

function fmtM(m: number): string {
  return `${Math.round(m).toLocaleString()} m`;
}
