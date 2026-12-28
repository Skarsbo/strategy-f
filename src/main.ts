import { Application } from 'pixi.js';
import { generateMap, type GeneratedMap } from './core/gen';
import { pixelToHex } from './core/hex';
import { clamp } from './core/math';
import { DEFAULT_PARAMS, MAX_TILES_ACROSS, MIN_TILES_ACROSS } from './core/params';
import { randomSeed } from './core/rng';
import { type SeasonSim, WEEKS_PER_YEAR } from './core/season';
import { World } from './core/world';
import type { FineTerrain } from './core/gen/fineTerrain';
import { buildFineMap } from './core/gen/fineWater';
import { LAND_VALUE_BY_ID, type LandValueId, LandValues } from './core/people/land';
import { GOOD_BY_ID } from './core/people/goods';
import { type Reach, Travel, TRAVEL_MODE_BY_ID, type TravelMode } from './core/people/travel';
import { RESOURCE_BY_ID, type ResourceId, Resources } from './core/resources';
import { SPECIES_BY_ID, type SpeciesId, Wildlife } from './core/wildlife';
import { Camera } from './render/camera';
import { attachNavigation, type ScreenPoint } from './render/input';
import { MAP_MODES, MapView, type MapMode } from './render/mapView';
import type { TradeView } from './render/roads';
import { Panel, type GeneratorSettings } from './ui/panel';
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

  // Travel mode: the first tile chosen is the start, the next one the goal.
  let travel: Travel | null = null;
  let travelMode: TravelMode = 'foot';
  let travelStart = -1;
  let reach: Reach | null = null;
  /** Work out how far one gets, after a change of start, means, week or map. */
  const updateTravel = (redraw = true, mode = view.currentMode) => {
    if (!travel || mode !== 'travel') return;
    travel.setSeason(season);
    travel.setRoads(world?.people.state.farming?.trade.road ?? null);
    reach = travelStart >= 0 ? travel.reach(travelMode, travelStart) : null;
    view.setTravel(travel, travelMode, reach, redraw);
  };
  const chooseTile = (idx: number) => {
    if (idx < 0) return;
    if (travelStart < 0) travelStart = pinned = idx;
    else if (idx === travelStart) travelStart = pinned = -1;
    else {
      pinned = idx === pinned ? travelStart : idx;
      updateHover();
      return;
    }
    if (current) setParam('from', travelStart < 0 ? null : tileParam(current.map, travelStart));
    updateTravel();
    updateHover();
  };

  const info = new TileInfo();
  const updateHover = () => {
    const idx = hoverScreen ? tileAt(hoverScreen) : pinned;
    hovered = idx;
    view.setScale(camera.scale);
    const showsWay = view.currentMode === 'travel' && reach !== null;
    const way = showsWay && idx >= 0 && idx !== reach!.from ? travel!.route(reach!, idx).map((s) => s.tile) : [];
    view.setWay(way.length ? way : showsWay ? [reach!.from] : []);
    view.setHighlight(idx, 1 / camera.scale);
    view.setPeople(world?.people ?? null);
    info.show({
      map: current?.map ?? null,
      tile: idx,
      riverMinFlow: current?.params.riverMinFlow ?? Infinity,
      season,
      wildlife,
      resources,
      land,
      travel: travel && { travel, mode: travelMode, choosing: view.currentMode === 'travel', reach: view.currentMode === 'travel' ? reach : null },
      people: world?.people ?? null,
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
    updateTravel(false, mode);
    view.setMode(mode);
    updateHover();
  };
  let resources: Resources | null = null;
  let land: LandValues | null = null;

  // Seasons and people: a weekly simulation, created when first needed.
  let world: World | null = null;
  let season: SeasonSim | null = null;
  let timer: number | undefined;
  const startSeasons = (): World => {
    if (!world && current) {
      world = new World(current.map, current.params, land!, wildlife!, travel!, resources!, { squareKm });
      season = world.season;
      view.setSeason(season);
    }
    return world!;
  };
  const endSeasons = () => {
    world?.end();
    world = null;
    season = null;
    view.setPeople(null);
  };
  const showSeason = () => {
    // When years go by without their weeks, the land shows a typical summer.
    const shown = world && !world.skipping ? world.season : null;
    if (shown !== season) {
      season = shown;
      view.setSeason(season);
    }
    view.setPeople(world?.people ?? null);
    if (world?.skipping) timeBar.show(world.year, SUMMER_WEEK, true);
    else if (season) timeBar.show(season.year, Math.max(0, season.shownWeek));
    else timeBar.show(null, SUMMER_WEEK);
    updateTravel(false);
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
    const sim = startSeasons();
    // The story begins in spring, just before the first ship.
    if (!sim.skipping && sim.season.shownWeek < 0) sim.goToWeek(FIRST_WEEK);
    showSeason();
    // One frame per week. Chained timeouts rather than an interval, so a slow
    // device skips nothing and never builds up a backlog of frames.
    const tick = () => {
      const t0 = performance.now();
      if (!timeBar.byYears) sim.step();
      else if (sim.people.settled) sim.advanceYears(1);
      else {
        // The first year has to be lived week by week.
        for (let k = 0; k < WEEKS_AT_ONCE && !sim.people.settled; k++) sim.step();
      }
      showSeason();
      const spent = performance.now() - t0;
      timer = window.setTimeout(tick, Math.max(timeBar.byYears ? BREATH_MS : 0, pace() - spent));
    };
    const pace = () => (!timeBar.byYears ? 1000 / timeBar.weeksPerSecond : sim.people.settled ? YEAR_MS : 0);
    timer = window.setTimeout(tick, pace());
  };
  const stepWeek = (delta: number) => {
    if (!current) return;
    play(false);
    const sim = startSeasons();
    sim.catchUp();
    const target = Math.max(-1, sim.season.shownWeek) + delta;
    if (target >= WEEKS_PER_YEAR) sim.step();
    else sim.goToWeek(Math.max(0, target));
    showSeason();
  };
  const seasonsOff = () => {
    play(false);
    endSeasons();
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

  const q = new URLSearchParams(location.search);
  const overrides = readOverrides(q);
  const square = numberParam(q, 'square');
  /** Width of the squares in which people wear trails (km); undefined: the game's own. */
  const squareKm = square === null ? undefined : clamp(square, 25, 1000) / 1000;

  const generate = (settings: GeneratorSettings) => {
    // An odd number across, so the map has a centre tile.
    const across = Math.round(clamp(settings.tilesAcross, MIN_TILES_ACROSS, MAX_TILES_ACROSS));
    const s: GeneratorSettings = { seed: settings.seed, tilesAcross: across - (across % 2 === 0 ? 1 : 0) };
    const params = { ...DEFAULT_PARAMS, ...overrides, ...s };
    play(false);
    endSeasons();
    current = generateMap(params);
    wildlife = new Wildlife(current.map, params);
    resources = new Resources(current.map, params);
    land = new LandValues(current.map, params, wildlife);
    travel = new Travel(current.map, params);
    travelStart = -1;
    reach = null;
    pinned = -1;
    timeBar.show(null, SUMMER_WEEK);
    view.setMap(current.map, params.tileSizeKm);
    fine = null;
    if (view.currentMode === 'fine') showMode('fine');
    view.setWildlife(wildlife);
    view.setResources(resources);
    view.setLand(land);
    view.setTravel(travel, travelMode, null);
    camera.setBounds(view.bounds(), params.tileSizeKm);
    camera.fit();
    panel.setInputs(s);
    panel.showStats(
      current.stats,
      s.tilesAcross,
      params.tileSizeKm,
      OVERRIDES.filter((o) => o.key in overrides).map((o) => `${o.param} ${overrides[o.key]}`),
    );
    updateHover();
    setParam('from', null);
    setParam('seed', s.seed);
    setParam('size', String(s.tilesAcross));
  };

  const panel = new Panel({
    onGenerate: generate,
    onRandomSeed: () => generate({ seed: randomSeed(), tilesAcross: current?.params.tilesAcross ?? DEFAULT_PARAMS.tilesAcross }),
    onModeChange: (mode) => {
      showMode(mode as MapMode);
      if (mode === 'travel') info.openBox('travel');
      // On a phone the box would hide half the map.
      if (mode === 'people' && window.innerWidth > 700) info.openBox('people');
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
    onLandValueChange: (id) => {
      view.setLandValue(id as LandValueId);
      setParam('land', id);
    },
    onTravelModeChange: (id) => {
      travelMode = id as TravelMode;
      updateTravel();
      updateHover();
      setParam('travel', id);
    },
    onTradeViewChange: (id) => {
      view.setTradeView(id as TradeView);
      setParam('goods', id === 'roads' ? null : id);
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
      if (view.currentMode === 'travel') {
        chooseTile(idx);
        return;
      }
      pinned = idx === pinned ? -1 : idx;
      updateHover();
    },
    onClick: (p) => {
      if (view.currentMode === 'travel') chooseTile(tileAt(p));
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
      case '6':
      case '7':
      case '8':
        info.toggle(INFO_BOXES[Number(e.key) - 1]!.id);
        break;
      case 'Home':
        camera.fit();
        updateHover();
        break;
    }
  });

  const from = q.get('from');
  const to = q.get('to');
  generate({ seed: q.get('seed') || randomSeed(), tilesAcross: numberParam(q, 'size') ?? DEFAULT_PARAMS.tilesAcross });
  const week = numberParam(q, 'week');
  const year = numberParam(q, 'year');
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
  const landValue = q.get('land');
  if (landValue && landValue in LAND_VALUE_BY_ID) {
    view.setLandValue(landValue as LandValueId);
    panel.setLandValue(landValue);
  }
  const means = q.get('travel');
  if (means && means in TRAVEL_MODE_BY_ID) {
    travelMode = means as TravelMode;
    panel.setTravelMode(means);
  }
  const goods = q.get('goods');
  if (goods && (goods === 'all' || goods in GOOD_BY_ID)) {
    view.setTradeView(goods as TradeView);
    panel.setTradeView(goods);
  }
  const mode = q.get('mode');
  if (mode && (MAP_MODES as readonly string[]).includes(mode)) {
    showMode(mode as MapMode);
    panel.setMode(mode);
  }
  if (view.currentMode === 'people') info.openBox('people');
  if (view.currentMode === 'travel' && current) {
    info.openBox('travel');
    chooseTile(readTile(current, from));
    if (travelStart >= 0) chooseTile(readTile(current, to));
  }
  if (q.get('ice') === '1') {
    view.setIceVisible(true);
    panel.setIceChecked(true);
  }

  if (week !== null || year !== null) {
    const sim = startSeasons();
    /** Whether somebody has asked for another map meanwhile. */
    const still = () => world === sim;
    const target = clamp(Math.floor(year ?? 1), 1, MAX_START_YEAR);
    // This takes minutes: show how far it has come now and then.
    for (let shown = performance.now(); sim.year < target && still(); ) {
      sim.advanceYears(1);
      if (performance.now() - shown < SHOW_EVERY_MS) continue;
      showSeason();
      await new Promise((done) => setTimeout(done, BREATH_MS));
      shown = performance.now();
    }
    if (still()) {
      if (week !== null) sim.goToWeek(week);
      showSeason();
    }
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
      get world() {
        return world;
      },
      /** Advance the seasons one week and redraw (for timing and tests). */
      seasonFrame() {
        startSeasons().step();
        showSeason();
      },
    },
  });
  document.body.dataset.ready = 'true';
}

type OverrideKey = 'iceSnowlinePerDoublingM' | 'iceAgeCoolingC' | 'iceAgeDurationKyr' | 'seaLevelTempC' | 'seasonalSwingC' | 'precipitationMm';

/**
 * Generator settings that are fixed in the game but can be changed in the
 * address for testing (`?temp=2&swing=12`): their names there and allowed ranges.
 */
const OVERRIDES: { key: OverrideKey; param: string; min: number; max: number }[] = [
  { key: 'iceAgeCoolingC', param: 'cool', min: 0, max: 15 },
  { key: 'iceAgeDurationKyr', param: 'kyr', min: 0, max: 1000 },
  { key: 'iceSnowlinePerDoublingM', param: 'snow', min: 0, max: 1000 },
  { key: 'seaLevelTempC', param: 'temp', min: -20, max: 25 },
  { key: 'seasonalSwingC', param: 'swing', min: 0, max: 25 },
  { key: 'precipitationMm', param: 'rain', min: 100, max: 5000 },
];

/** The overrides in the address that differ from the game's settings. */
function readOverrides(q: URLSearchParams): Partial<Record<OverrideKey, number>> {
  const out: Partial<Record<OverrideKey, number>> = {};
  for (const { key, param, min, max } of OVERRIDES) {
    const v = numberParam(q, param);
    if (v !== null && v !== DEFAULT_PARAMS[key]) out[key] = clamp(v, min, max);
  }
  return out;
}

/** A number in the address, or null if missing or not a number. */
function numberParam(q: URLSearchParams, key: string): number | null {
  const v = q.get(key);
  return v !== null && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
}

/** A tile in the address, as "q,r". */
function tileParam(map: GeneratedMap['map'], i: number): string {
  return `${map.q[i]},${map.r[i]}`;
}

/** The tile named in the address, or -1. */
function readTile(gen: GeneratedMap, value: string | null): number {
  const m = /^(-?\d+),(-?\d+)$/.exec(value ?? '');
  return m ? gen.map.indexOf(Number(m[1]), Number(m[2])) : -1;
}

/** The address can ask for a year up to this one (`?year=60`, `?year=3&week=20`). */
const MAX_START_YEAR = 500;

/** By years: time for each (ms), pause between two for touches and drawing, and weeks at once before there are farms. */
const YEAR_MS = 250;
const BREATH_MS = 20;
const SHOW_EVERY_MS = 1500;
const WEEKS_AT_ONCE = 3;

/** Playing starts here (late April of year 1): the first ship comes in May. */
const FIRST_WEEK = 16;

/** The typical-summer view corresponds to about this week (mid-July). */
const SUMMER_WEEK = 28;

/** Remember a setting in the address (null: forget it). */
function setParam(key: string, value: string | null): void {
  const url = new URL(location.href);
  if (value === null) url.searchParams.delete(key);
  else url.searchParams.set(key, value);
  history.replaceState(null, '', url);
}

void main();
