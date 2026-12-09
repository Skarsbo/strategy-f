# Strategy game — development plan

## Decisions

- **Platform:** fullscreen desktop app for Linux first; Windows and phones later.
- **Stack:** TypeScript (strict) + PixiJS v8 for map rendering, HTML/CSS for UI, Vite for building.
  Vitest for unit tests, Playwright (system Chromium) for headless screenshots.
  The desktop wrapper (Electron or Tauri) and the mobile wrapper (Tauri 2 mobile or Capacitor) are chosen later.
  Measure WebGL performance in Tauri's WebKitGTK on Linux before picking a wrapper.
- **Map:** pointy-top hex tiles in one big flat-top hexagon. Tiles across is a setting (default 55). Tiles are 10 km wide.
- **Altitude:** metres relative to sea level. Every tile has a ground altitude (the seabed or lakebed under water)
  and a water level. For the ocean the water level is the sea surface (0 m); for lakes it is the spill level.
  For land it is the water table.
- **Water:** each land tile drains to its lowest neighbour. On flats and in lakes, water follows the priority-flood path to the outlet.
  A fixed precipitation per tile (800 mm/yr) all becomes runoff and accumulates downstream.
  Flow of at least 15 m³/s (about 7 tiles upstream) is drawn as a river.
  The water table is at the surface along rivers. Elsewhere its depth is
  `factor × (drop to the downstream tile + that tile's water-table depth)`, a smoothed copy of the terrain.
- **View:** 2D top-down. Hold the middle mouse button and drag to pan; scroll the wheel to zoom toward the cursor.
  Touch: one finger drags to pan, two fingers pinch to zoom, tap inspects a tile, double-tap zooms in.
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
| 4b | Drainage, runoff accumulation, rivers, water table | done (first pass) |
| 5 | Renderer: colour by altitude and water depth, hill shading, grid, hover readout | done |
| 6 | Camera: middle-drag pan, wheel zoom, clamped to the map | done |
| 7 | Dev panel: seed + size controls (done); generator sliders, save/load (todo) | partial |
| 7b | Touch input (drag, pinch, tap to inspect, double-tap zoom) and phone layout | done |
| 8 | Web deployment: GitHub Pages via Actions on every push to main (https://skarsbo.github.io/strategy-f/) | done |
| 9 | Desktop packaging (Electron or Tauri) | todo |

## Ideas / open items

- Tile art with coastlines inside the tiles (see `tiles.svg`), instead of flat-coloured tiles.
- Precipitation varying with climate and altitude (rain shadow); evaporation; infiltration feeding the water table.
- River erosion carving valleys; deltas; erosion in general, climate and biomes.
- Run generation in a Web Worker for very large maps.
