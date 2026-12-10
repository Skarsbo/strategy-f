import { Application } from 'pixi.js';
import { generateMap, type GeneratedMap } from './core/gen';
import { pixelToHex } from './core/hex';
import {
  DEFAULT_PARAMS,
  MAX_TILE_SIZE_KM,
  MAX_TILES_ACROSS,
  MIN_TILE_SIZE_KM,
  MIN_TILES_ACROSS,
} from './core/params';
import { randomSeed } from './core/rng';
import { Camera } from './render/camera';
import { attachNavigation, type ScreenPoint } from './render/input';
import { MapView } from './render/mapView';
import { Panel } from './ui/panel';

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

  const updateHover = () => {
    const idx = hoverScreen ? tileAt(hoverScreen) : pinned;
    hovered = idx;
    view.setScale(camera.scale);
    view.setHighlight(idx, 1 / camera.scale);
    panel.showTile(current?.map ?? null, idx, current?.params.riverMinFlow ?? Infinity);
  };

  const generate = (seed: string, tilesAcross: number, tileSizeKm: number) => {
    const across = clampOdd(tilesAcross);
    const tileKm = Math.min(MAX_TILE_SIZE_KM, Math.max(MIN_TILE_SIZE_KM, tileSizeKm));
    const params = { ...DEFAULT_PARAMS, seed, tilesAcross: across, tileSizeKm: tileKm };
    current = generateMap(params);
    pinned = -1;
    view.setMap(current.map, params.tileSizeKm, params.riverMinFlow);
    camera.setBounds(view.bounds(), params.tileSizeKm);
    camera.fit();
    panel.setInputs(seed, across, tileKm);
    panel.showStats(current.stats, across, params.tileSizeKm);
    updateHover();
    const url = new URL(location.href);
    url.searchParams.set('seed', seed);
    url.searchParams.set('size', String(across));
    url.searchParams.set('tile', String(tileKm));
    history.replaceState(null, '', url);
  };

  const panel = new Panel({
    onGenerate: generate,
    onRandomSeed: () =>
      generate(
        randomSeed(),
        current?.params.tilesAcross ?? DEFAULT_PARAMS.tilesAcross,
        current?.params.tileSizeKm ?? DEFAULT_PARAMS.tileSizeKm,
      ),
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
    if (e.target instanceof HTMLInputElement) return;
    switch (e.key) {
      case 'g':
      case 'G':
        view.setGridVisible(!view.gridVisible);
        panel.setGridChecked(view.gridVisible);
        break;
      case 'h':
      case 'H':
        view.setShadingVisible(!view.shadingVisible);
        panel.setShadingChecked(view.shadingVisible);
        break;
      case 'r':
      case 'R':
        view.setRiversVisible(!view.riversVisible);
        break;
      case 'i':
      case 'I':
        view.setIceVisible(!view.iceVisible);
        panel.setIceChecked(view.iceVisible);
        break;
      case 'f':
      case 'F':
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
        break;
      case 'Home':
        camera.fit();
        updateHover();
        break;
    }
  });

  const q = new URLSearchParams(location.search);
  generate(
    q.get('seed') || randomSeed(),
    Number(q.get('size')) || DEFAULT_PARAMS.tilesAcross,
    Number(q.get('tile')) || DEFAULT_PARAMS.tileSizeKm,
  );
  if (q.get('ice') === '1') {
    view.setIceVisible(true);
    panel.setIceChecked(true);
  }

  // Debug/test hooks: the screenshot script waits for `ready` and can drive the camera.
  Object.assign(window, { strategy: { camera, get map() { return current; }, get hovered() { return hovered; } } });
  document.body.dataset.ready = 'true';
}

function clampOdd(n: number): number {
  const c = Math.min(MAX_TILES_ACROSS, Math.max(MIN_TILES_ACROSS, Math.round(n)));
  return c % 2 === 0 ? c - 1 : c;
}

void main();
