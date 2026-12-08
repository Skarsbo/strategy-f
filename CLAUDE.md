# Strategy game

A hex-map strategy game. Read PLAN.md for decisions, architecture and phase status, and keep it updated.

## Commands

- `npm run dev`: dev server with hot reload
- `npm test`: Vitest unit tests
- `npm run typecheck`: TypeScript strict check
- `npm run build`: typecheck + production build
- `npm run shot -- [--seed S] [--size N] [--zoom]`: headless screenshot(s) into `shots/` using system Chromium.
  Use this to check rendering changes visually. It exits non-zero on page errors.

## Conventions

- `src/core` is pure, deterministic logic with no rendering imports. All randomness comes from `createRng(seed).fork(label)`.
  Never use `Math.random` in core, except `randomSeed()`.
- Hex tiles are pointy-top with axial (q, r) coordinates; see `src/core/hex.ts`.
  World units in rendering are kilometres.
- Map data lives in flat typed arrays on `HexMap`, indexed by tile.
  Altitudes are in metres. `water` is NaN for dry land. `waterBody` is DRY, OCEAN or a lake id.
- After changing generation or rendering, run the tests and take a screenshot.
