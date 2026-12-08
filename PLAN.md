# Strategy game — development plan

## Decisions

- **Platform:** fullscreen desktop app for Linux first; Windows and phones later.
- **Stack:** TypeScript (strict) + PixiJS v8 for map rendering, HTML/CSS for UI, Vite for building.
  Vitest for unit tests, Playwright (system Chromium) for headless screenshots.
  The desktop wrapper (Electron or Tauri) and the mobile wrapper (Tauri 2 mobile or Capacitor) are chosen later.
  Measure WebGL performance in Tauri's WebKitGTK on Linux before picking a wrapper.
- **Map:** pointy-top hex tiles in one big flat-top hexagon. Tiles across is a setting (default 55). Tiles are 10 km wide.
- **Altitude:** metres relative to sea level. Every tile has a ground altitude (the seabed or lakebed under water).
  Water tiles also have a water-surface altitude: 0 m for the ocean, the spill level for lakes.
- **View:** 2D top-down. Hold the middle mouse button and drag to pan; scroll the wheel to zoom toward the cursor.
- **Determinism:** the same seed and parameters always give the same map.

## Architecture

```
src/core/      pure TypeScript, no rendering: hex math, map data, seeded random numbers, noise, generators
src/render/    PixiJS: map drawing, camera, mouse input
src/ui/        HTML overlay
tests/         Vitest
scripts/       tooling (headless screenshots)
```

`core` must never import from `render` or `ui`.

## Phases

| # | Phase | Status |
|---|---|---|
| 0 | Project skeleton (Vite, TypeScript, PixiJS, fullscreen canvas, git, tests) | done |
| 1 | Hex math + tests | done |
| 2 | Map data model, seeded random numbers, noise | done |
| 3 | Terrain: central island, scattered islands, mountain ranges, continental shelf | done (first pass) |
| 4 | Water: ocean flood-fill, lakes via priority-flood, sediment-filled basins | done |
| 5 | Renderer: colour by altitude and water depth, hill shading, grid, hover readout | done |
| 6 | Camera: middle-drag pan, wheel zoom, clamped to the map | done |
| 7 | Dev panel: seed + size controls (done); generator sliders, save/load (todo) | partial |
| 8 | Desktop packaging (Electron or Tauri) | todo |

## Ideas / open items

- Tile art with coastlines inside the tiles (see `tiles.svg`), instead of flat-coloured tiles.
- Rivers (along tile edges or through tiles), erosion, climate and biomes.
- Touch input (pinch zoom, two-finger pan) for phones.
- Run generation in a Web Worker for very large maps.
