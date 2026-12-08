import { Application } from 'pixi.js';
import { generateMap, type GeneratedMap } from './core/gen';
import { pixelToHex } from './core/hex';
import { DEFAULT_PARAMS, MAX_TILES_ACROSS, MIN_TILES_ACROSS } from './core/params';
import { randomSeed } from './core/rng';
import { Camera } from './render/camera';
import { attachMouseNavigation } from './render/input';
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
    resolution: window.devicePixelRatio || 1,
  });
  host.appendChild(app.canvas);

  const view = new MapView();
  app.stage.addChild(view.root);
  const camera = new Camera(view.root);
  camera.resize(window.innerWidth, window.innerHeight);

  let current: GeneratedMap | null = null;
  let hoverScreen: { x: number; y: number } | null = null;
  let hovered = -1;

  const updateHover = () => {
    let idx = -1;
    if (current && hoverScreen) {
      const w = camera.screenToWorld(hoverScreen.x, hoverScreen.y);
      const h = pixelToHex(w.x, w.y, view.hexSize);
      idx = current.map.indexOf(h.q, h.r);
    }
    hovered = idx;
    view.setHighlight(idx, 1 / camera.scale);
    panel.showTile(current?.map ?? null, idx, current?.params.riverMinFlow ?? Infinity);
  };

  const generate = (seed: string, tilesAcross: number) => {
    const across = clampOdd(tilesAcross);
    const params = { ...DEFAULT_PARAMS, seed, tilesAcross: across };
    current = generateMap(params);
    view.setMap(current.map, params.tileSizeKm, params.riverMinFlow);
    camera.setBounds(view.bounds(), params.tileSizeKm);
    camera.fit();
    panel.setInputs(seed, across);
    panel.showStats(current.stats, across, params.tileSizeKm);
    updateHover();
    const url = new URL(location.href);
    url.searchParams.set('seed', seed);
    url.searchParams.set('size', String(across));
    history.replaceState(null, '', url);
  };

  const panel = new Panel({
    onGenerate: generate,
    onRandomSeed: () => generate(randomSeed(), current?.params.tilesAcross ?? DEFAULT_PARAMS.tilesAcross),
    onGridToggle: (on) => view.setGridVisible(on),
  });

  attachMouseNavigation(app.canvas, camera, {
    onHover: (p) => {
      hoverScreen = p;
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
      case 'r':
      case 'R':
        view.setRiversVisible(!view.riversVisible);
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
  generate(q.get('seed') || randomSeed(), Number(q.get('size')) || DEFAULT_PARAMS.tilesAcross);

  // Debug/test hooks: the screenshot script waits for `ready` and can drive the camera.
  Object.assign(window, { strategy: { camera, get map() { return current; }, get hovered() { return hovered; } } });
  document.body.dataset.ready = 'true';
}

function clampOdd(n: number): number {
  const c = Math.min(MAX_TILES_ACROSS, Math.max(MIN_TILES_ACROSS, Math.round(n)));
  return c % 2 === 0 ? c - 1 : c;
}

void main();
