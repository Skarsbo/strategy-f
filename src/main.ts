import { Application } from 'pixi.js';
import { generateMap, type GeneratedMap } from './core/gen';
import { pixelToHex } from './core/hex';
import { clamp } from './core/math';
import {
  DEFAULT_PARAMS,
  MAX_TILE_SIZE_KM,
  MAX_TILES_ACROSS,
  MIN_TILE_SIZE_KM,
  MIN_TILES_ACROSS,
} from './core/params';
import { randomSeed } from './core/rng';
import { SeasonSim, WEEKS_PER_YEAR } from './core/season';
import type { FineTerrain } from './core/gen/fineTerrain';
import { buildFineMap } from './core/gen/fineWater';
import { RESOURCE_BY_ID, type ResourceId, Resources } from './core/resources';
import { SPECIES_BY_ID, type SpeciesId, Wildlife } from './core/wildlife';
import { Camera } from './render/camera';
import { attachNavigation, type ScreenPoint } from './render/input';
import { MAP_MODES, MapView, type MapMode } from './render/mapView';
import { CLIMATES, Panel, type GeneratorSettings } from './ui/panel';
import { INFO_BOXES, TileInfo } from './ui/tileInfo';
import { TimeBar } from './ui/timeBar';

async function main() {
  const host = document.getElementById('app')!;
  const app = new Application();
  await app.init({
    width: window.innerWidth,
    height: window.innerHeight,
    background: '#0d1420',
    antialias: true,
    autoDensity: true,
    // Phones report 3+; 2 looks the same and costs far less fill rate.
    resolution: Math.min(2, window.devicePixelRatio || 1),
  });
  host.appendChild(app.canvas);

  const view = new MapView();
  app.stage.addChild(view.root);
  const camera = new Camera(view.root);
  camera.resize(window.innerWidth, window.innerHeight);

  let current: GeneratedMap | null = null;
  /** Mouse position, while the mouse is over the map. */
  let hoverScreen: ScreenPoint | null = null;
  /** Tile picked by tapping (touch has no hover); stays until tapped again. */
  let pinned = -1;
  let hovered = -1;

  const tileAt = (p: ScreenPoint): number => {
    if (!current) return -1;
    const w = camera.screenToWorld(p.x, p.y);
    const h = pixelToHex(w.x, w.y, view.hexSize);
    return current.map.indexOf(h.q, h.r);
  };

  const info = new TileInfo();
  const updateHover = () => {
    const idx = hoverScreen ? tileAt(hoverScreen) : pinned;
    hovered = idx;
    view.setScale(camera.scale);
    view.setHighlight(idx, 1 / camera.scale);
    info.show({
      map: current?.map ?? null,
      tile: idx,
      riverMinFlow: current?.params.riverMinFlow ?? Infinity,
      season,
      wildlife,
      resources,
      fine,
    });
  };

  let wildlife: Wildlife | null = null;
  /** The fine heightmap of the current map, built when first shown. */
  let fine: FineTerrain | null = null;
  const showMode = (mode: MapMode) => {
    if (mode === 'fine' && current && !fine) {
      const t = performance.now();
      const built = buildFineMap(current.map, current.params);
      fine = built.fine;
      console.log(
        `fine terrain: ${fine.width}×${fine.height} cells of ${fine.cellKm * 1000} m in ${Math.round(performance.now() - t)} ms`,
        built.stats,
      );
      view.setFineTerrain(fine);
      updateHover();
    }
    view.setMode(mode);
  };
  let resources: Resources | null = null;

  // Seasons: a weekly simulation, created when first needed.
  let season: SeasonSim | null = null;
  let timer: number | undefined;
  const startSeasons = (): SeasonSim => {
    if (!season && current) {
      season = new SeasonSim(current.map, current.params);
      view.setSeason(season);
    }
    return season!;
  };
  const showSeason = () => {
    if (season) timeBar.show(season.year, Math.max(0, season.shownWeek));
    else timeBar.show(null, SUMMER_WEEK);
    view.seasonChanged();
    updateHover();
  };
  const stopTimer = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  const play = (on: boolean) => {
    stopTimer();
    timeBar.setPlaying(on);
    if (!on || !current) return;
    const fresh = !season;
    const sim = startSeasons();
    // Start from the week on the slider.
    if (fresh || sim.shownWeek < 0) sim.goToWeek(timeBar.selectedWeek);
    showSeason();
    // One frame per week. Chained timeouts rather than an interval, so a slow
    // device skips nothing and never builds up a backlog of frames.
    const tick = () => {
      const t0 = performance.now();
      sim.step();
      showSeason();
      const spent = performance.now() - t0;
      timer = window.setTimeout(tick, Math.max(0, 1000 / timeBar.weeksPerSecond - spent));
    };
    timer = window.setTimeout(tick, 1000 / timeBar.weeksPerSecond);
  };
  const stepWeek = (delta: number) => {
    if (!current) return;
    play(false);
    const sim = startSeasons();
    const target = sim.shownWeek + delta;
    if (target >= WEEKS_PER_YEAR) sim.step();
    else sim.goToWeek(Math.max(0, target));
    showSeason();
  };
  const seasonsOff = () => {
    play(false);
    season = null;
    view.setSeason(null);
    showSeason();
  };
  const timeBar = new TimeBar({
    onPlay: play,
    onWeek: (week) => {
      if (!current) return;
      play(false);
      startSeasons().goToWeek(week);
      showSeason();
    },
    onSpeed: () => {
      if (timeBar.isPlaying) play(true);
    },
    onOff: seasonsOff,
  });

  const generate = (settings: GeneratorSettings) => {
    const s: GeneratorSettings = { ...settings };
    for (const { key, min, max } of NUMERIC_SETTINGS) s[key] = clamp(settings[key], min, max);
    // An odd number across, so the map has a centre tile.
    s.tilesAcross = Math.round(s.tilesAcross);
    if (s.tilesAcross % 2 === 0) s.tilesAcross -= 1;
    const params = { ...DEFAULT_PARAMS, ...s };
    current = generateMap(params);
    wildlife = new Wildlife(current.map, params);
    resources = new Resources(current.map, params);
    pinned = -1;
    play(false);
    season = null;
    timeBar.show(null, SUMMER_WEEK);
    view.setMap(current.map, params.tileSizeKm);
    fine = null;
    if (view.currentMode === 'fine') showMode('fine');
    view.setWildlife(wildlife);
    view.setResources(resources);
    camera.setBounds(view.bounds(), params.tileSizeKm);
    camera.fit();
    panel.setInputs(s);
    panel.showStats(current.stats, s.tilesAcross, s.tileSizeKm);
    updateHover();
    setParam('seed', s.seed);
    for (const { key, param } of NUMERIC_SETTINGS) setParam(param, String(s[key]));
  };

  /** The current settings, with a new seed. */
  const settings = (seed: string): GeneratorSettings => {
    const p = current?.params ?? DEFAULT_PARAMS;
    const s = { seed } as GeneratorSettings;
    for (const { key } of NUMERIC_SETTINGS) s[key] = p[key];
    return s;
  };

  const panel = new Panel({
    onGenerate: generate,
    onRandomSeed: () => generate(settings(randomSeed())),
    onModeChange: (mode) => {
      showMode(mode as MapMode);
      setParam('mode', mode);
    },
    onSpeciesChange: (id) => {
      view.setSpecies(id as SpeciesId);
      setParam('species', id);
    },
    onResourceChange: (id) => {
      view.setResource(id as ResourceId);
      setParam('resource', id);
    },
    onGridToggle: (on) => view.setGridVisible(on),
    onShadingToggle: (on) => view.setShadingVisible(on),
    onIceToggle: (on) => view.setIceVisible(on),
    onFit: () => {
      camera.fit();
      updateHover();
    },
  });

  attachNavigation(app.canvas, camera, {
    onHover: (p) => {
      hoverScreen = p;
      updateHover();
    },
    onTap: (p) => {
      const idx = tileAt(p);
      pinned = idx === pinned ? -1 : idx;
      updateHover();
    },
    onViewChange: updateHover,
  });

  window.addEventListener('resize', () => {
    app.renderer.resize(window.innerWidth, window.innerHeight);
    camera.resize(window.innerWidth, window.innerHeight);
    updateHover();
  });

  window.addEventListener('keydown', (e) => {
    const t = e.target;
    if ((t instanceof HTMLInputElement && t.type !== 'range') || t instanceof HTMLSelectElement) return;
    switch (e.key.length === 1 ? e.key.toLowerCase() : e.key) {
      case 'g':
        view.setGridVisible(!view.gridVisible);
        panel.setGridChecked(view.gridVisible);
        break;
      case ' ':
        e.preventDefault();
        play(!timeBar.isPlaying);
        break;
      case ',':
        stepWeek(-1);
        break;
      case '.':
        stepWeek(1);
        break;
      case 'm': {
        const next = MAP_MODES[(MAP_MODES.indexOf(view.currentMode) + 1) % MAP_MODES.length]!;
        showMode(next);
        panel.setMode(next);
        setParam('mode', next);
        break;
      }
      case 'h':
        view.setShadingVisible(!view.shadingVisible);
        panel.setShadingChecked(view.shadingVisible);
        break;
      case 'r':
        view.setRiversVisible(!view.riversVisible);
        break;
      case 'i':
        view.setIceVisible(!view.iceVisible);
        panel.setIceChecked(view.iceVisible);
        break;
      case 'f':
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
        break;
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
        info.toggle(INFO_BOXES[Number(e.key) - 1]!.id);
        break;
      case 'Home':
        camera.fit();
        updateHover();
        break;
    }
  });

  const q = new URLSearchParams(location.search);
  const num = (key: string, fallback: number) => {
    const v = q.get(key);
    return v !== null && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback;
  };
  // A climate preset (`climate=boreal`) sets the defaults that single values (`temp`, `swing`, `rain`) override.
  const defaults = { ...DEFAULT_PARAMS, ...CLIMATES[q.get('climate') ?? ''] };
  const initial = { seed: q.get('seed') || randomSeed() } as GeneratorSettings;
  for (const { key, param } of NUMERIC_SETTINGS) initial[key] = num(param, defaults[key]);
  generate(initial);
  const week = q.get('week');
  if (week !== null && Number.isFinite(Number(week))) {
    startSeasons().goToWeek(Number(week));
    showSeason();
  }
  const species = q.get('species');
  if (species && species in SPECIES_BY_ID) {
    view.setSpecies(species as SpeciesId);
    panel.setSpecies(species);
  }
  const resource = q.get('resource');
  if (resource && resource in RESOURCE_BY_ID) {
    view.setResource(resource as ResourceId);
    panel.setResource(resource);
  }
  const mode = q.get('mode');
  if (mode && (MAP_MODES as readonly string[]).includes(mode)) {
    showMode(mode as MapMode);
    panel.setMode(mode);
  }
  if (q.get('ice') === '1') {
    view.setIceVisible(true);
    panel.setIceChecked(true);
  }

  // Debug/test hooks: the screenshot script waits for `ready` and can drive the camera.
  Object.assign(window, {
    strategy: {
      camera,
      get map() {
        return current;
      },
      get hovered() {
        return hovered;
      },
      view,
      /** Advance the seasons one week and redraw (for timing and tests). */
      seasonFrame() {
        startSeasons().step();
        showSeason();
      },
    },
  });
  document.body.dataset.ready = 'true';
}

/** Each numeric generator setting: its name in the address and its allowed range. */
const NUMERIC_SETTINGS: { key: Exclude<keyof GeneratorSettings, 'seed'>; param: string; min: number; max: number }[] = [
  { key: 'tilesAcross', param: 'size', min: MIN_TILES_ACROSS, max: MAX_TILES_ACROSS },
  { key: 'tileSizeKm', param: 'tile', min: MIN_TILE_SIZE_KM, max: MAX_TILE_SIZE_KM },
  { key: 'iceAgeCoolingC', param: 'cool', min: 0, max: 15 },
  { key: 'iceAgeDurationKyr', param: 'kyr', min: 0, max: 1000 },
  { key: 'seaLevelTempC', param: 'temp', min: -20, max: 25 },
  { key: 'seasonalSwingC', param: 'swing', min: 0, max: 25 },
  { key: 'precipitationMm', param: 'rain', min: 100, max: 5000 },
];

/** The typical-summer view corresponds to about this week (mid-July). */
const SUMMER_WEEK = 28;

/** Remember a setting in the address. */
function setParam(key: string, value: string): void {
  const url = new URL(location.href);
  url.searchParams.set(key, value);
  history.replaceState(null, '', url);
}

void main();
