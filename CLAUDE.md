# Strategy game

A hex-map strategy game. Read PLAN.md for decisions, architecture and phase status, and keep it updated.

## Commands

- `npm run dev`: dev server with hot reload
- `npm run dev:lan`: same, reachable from other devices on the local network (phone testing)
- `npm test`: Vitest unit tests
- `npm run typecheck`: TypeScript strict check
- `npm run build`: typecheck + production build
- `npm run shot -- [--seed S] [--size N] [--mode M] [--week W] [--year Y] [--species S] [--resource R] [--land L] [--travel M] [--from Q,R] [--to Q,R] [--params K=V&K=V] [--ice] [--zoom] [--view X,Y,SCALE] [--river|--fall] [--touch]`: headless screenshot(s)
  into `shots/` using system Chromium. `--ice` shows the ice-age overlay;
  `--mode` picks the map mode (natural, relief, fine, temperature, rain, soil, geology, sun, wildlife, resources, land, travel, people); `--week` shows that week (0–51) of year 1, or of year `--year` (up to 500; without `--week` the start of that year, drawn as a typical summer);
  `--species` the animal shown in
  the wildlife mode (hare, deer, moose, boar, reindeer, beaver, marten, fox, squirrel, otter, wolf, bear, grouse, ptarmigan, duck, goose, eider, seabird, lakeFish, salmon, seaFish, shellfish, seal); `--resource` the resource shown in the resources mode (bogIron, lakeIron, copper, clay,
  soapstone, whetstone, flint, oak, pine, wood, peat, salt); `--land` what the land use mode shows (farm, landing, grain, hay, grazing, wood, hunting, fishing); `--travel` the means of travel in the travel mode (foot, ski, horse, boat, ship), `--from`/`--to` a start and goal tile. `--params` appends further URL parameters (`temp`, `swing`, `rain`, `cool`, `kyr`, `snow` change the game's fixed climate and ice age, e.g. `temp=2&swing=12`; `goods=salt` or `goods=all` shows trade in the people mode; `square=100` wears trails in squares of 100 m instead of 50: year 100 in 2 minutes instead of 8, use it while developing). `--view` adds a shot centred on (X, Y) km at SCALE px/km; `--river`/`--fall` add a close-up of the
  biggest confluence or the highest waterfall.
  Use this to check rendering changes visually. It exits non-zero on page errors.
  `--touch` emulates a phone and runs pinch/drag/tap/double-tap, logging the camera state after each.

## Deployment

Repo: github.com/Skarsbo/strategy-f (public). Every push to `main` runs tests, builds and deploys to
https://skarsbo.github.io/strategy-f/ (`.github/workflows/pages.yml`).
Push to `main` whenever a change can be tried on the phone version (after tests and screenshots pass),
then check the workflow run succeeded. Docs-only or tooling-only changes can wait for the next such push.

## Conventions

- `src/core` is pure, deterministic logic with no rendering imports. All randomness comes from `createRng(seed).fork(label)`.
  Never use `Math.random` in core, except `randomSeed()`.
- Hex tiles are pointy-top with axial (q, r) coordinates; see `src/core/hex.ts`.
  World units in rendering are kilometres.
- Tiles are 1 km apart, centre to centre (`TILE_SIZE_KM`; 0.87 km² each), fixed for the game. The default map is
  275 tiles (km) across. Still express generator parameters in km, m, km² or m³/s, never in tiles: tests run
  on coarser tiles over the same world for speed (`tests/testParams.ts`), and that only works if the
  resolution doesn't change the world.
- Map data lives in flat typed arrays on `HexMap`, indexed by tile.
  Altitudes are in metres. `waterBody` is DRY, OCEAN or a lake id. `water` is the water surface for
  water tiles and the water table for land. Use `map.isWater(i)` / `map.surface(i)`; never test `water` for NaN.
  `downstream` and `flow` (m³/s) describe surface drainage.
- `World` (`src/core/world.ts`) steps seasons, people and wildlife together. What changes for the people is plain data in
  `Settling.state`, copied at New Year so the time bar can go back; keep anything that changes there, not in fields.
  Once people live on farms (`Farms`), they go through a year in four steps that must not depend on the weekly seasons, so that
  `World.advanceYears` can skip the weeks and still give the same history. Trade and trails (`Trade`, `Ways`) are part of the autumn step.
- Trails live on small squares of ground (`Ground`, 50 m; tests use 200 m through `squareKm`), not on tiles. `Ground` never changes; what is worn is
  `trade.trails` in the state, replaced and never edited in place (`Ways.sync` goes by identity).
- `farming.farms` holds all households: farms (`craft` −1) and craftsmen's (`craft` = place in `CRAFTS`), who have no land. Say which you mean when counting.
  Farms that have been left are in `farming.empty` until the house falls down; their land is free for others.
- There can be tens of thousands of people: `Person` holds only what every one of them needs. No names.
- After changing generation or rendering, run the tests and take a screenshot.
- Input must keep working for both mouse and touch; check UI changes with `--touch` as well.
