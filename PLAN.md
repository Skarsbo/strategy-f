# Strategy game — development plan

## Decisions

- **Platform:** fullscreen desktop app for Linux first; Windows and phones later.
- **Stack:** TypeScript (strict) + PixiJS v8 for map rendering, HTML/CSS for UI, Vite for building.
  Vitest for unit tests, Playwright (system Chromium) for headless screenshots.
  The desktop wrapper (Electron or Tauri) and the mobile wrapper (Tauri 2 mobile or Capacitor) are chosen later.
  Measure WebGL performance in Tauri's WebKitGTK on Linux before picking a wrapper.
- **Map:** pointy-top hex tiles in one big flat-top hexagon. **Tiles are 1 km apart, centre to centre**
  (`TILE_SIZE_KM`; 0.87 km² each), fixed for the game, so path lengths in tiles are km. Chosen over 2 km tiles for
  detail (fjords, valleys and small lakes are several tiles wide), accepting a smaller world: 275 tiles across by
  default (275 km, ~49,000 km², ~13,000 km² of land; settings allow 11–301). Expected consequences, to tune for
  later: room for a handful of chiefdoms rather than a kingdom (~10–40k people as Iron Age farmers), one weather
  for the whole map, no really big rivers, fewer rock provinces (some maps lack basalt), small ice caps and so a
  low old shoreline (~30 m after a cold ice age; little marine clay), and parallel stream lines on even slopes.
  Generation is still written in km and m, not tiles, so tests run the same world on 5 km tiles
  (`tests/testParams.ts`).
- **Altitude:** metres relative to sea level. Every tile has a ground altitude (the seabed or lakebed under water)
  and a water level. For the ocean the water level is the sea surface (0 m); for lakes it is the spill level.
  For land it is the water table.
- **Water:** each land tile drains to its lowest neighbour. On flats and in lakes, water follows the priority-flood path to the outlet.
  Runoff (precipitation minus evaporation, from the climate model) accumulates downstream.
  Flow of at least 5 m³/s counts as a river (`riverMinFlow`: an obstacle, floodplains, water table).
  Smaller streams are drawn too, down to a catchment of 8 km² (so even zoomed in only some tiles have one), but only once the zoom makes them legible: a
  stretch comes in when its catchment's area over the length of its longest stream (≈ how far apart streams like
  it lie) is 12 screen pixels, so the network keeps a similar density on screen at every zoom, and long narrow
  catchments (parallel brooks down an even slope) don't hatch the map. Lines have the colour of shallow sea, darker
  than most land and without a seam where they run into water, with a width set by flow
  alone (3.4 px at 15 m³/s, ∝ √flow, up to 6 px; the biggest river on a map carries 14–35 m³/s); lines under 1 px are drawn 1 px wide and fainter, but at least
  50 % opaque at mean flow (less as they dry up or freeze), and streams fade in near the zoom threshold.
  The fine layer's streams still fade in by flow (catchment ~18 px across at 0.02 m³/s per km²).
- **Mountain ranges:** ridged noise at 160 km (4 octaves) with crests rounded (`round` 0.25) so ranges are broad
  high ground, not one knife-edge; their height × massifs (fBm at 60 km: gaps and saddles down to 30 % of full
  height) × peaks (ridged noise at 25 km, ±40 %), so ranges break into massifs with passes, side spurs and cross
  valleys. The unrounded noise stays in `TerrainFields.ridge` for the geology. Heights scale with the 99th
  percentile of land shape (→ 80 % of `maxElevationM`), the few tiles above eased towards the maximum, so one
  lucky peak doesn't lower everything else. Default map: median land ~480 m, ~27 % above 1000 m
  (after the ice age).
- **Small hills:** land gets fBm relief of 10, 5 and 2.5 km wavelength, ±(25 m + 15 % of altitude), fading out
  over the lowest 40 m so coastlines stay put; only octaves at least two tiles long are used. Without it slopes were
  planes at 1 km tiles and drained in parallel lines. Lines widen only where the physical channel (≈ 4.5 m × √flow) is wider on screen. Waterfalls are
  a short bar across the stream in its own line (width, colour, opacity), as on topographic maps (USGS "falls, small"; two bars would be rapids),
  halfway between junction and tile edge, once tiles are ≥ 17 px wide. The grid lies on top of everything else.
  Dark ground: the darkest land is brightened (luminance < 95 of 255, `liftDark`; natural and relief modes), and
  rivers on ground darker than ~110 are drawn darker and thin streams more opaque, following the tile's colour
  as now shown (season, map mode). ~10k stretches at 2 km cost ~20 ms per restroke; culling off-screen ones or a
  mesh would help if it shows on phones.
  The water table is at the surface along rivers. Elsewhere its depth is
  `factor × (drop to the downstream tile + that tile's water-table depth)`, a smoothed copy of the terrain.
- **Shores and rivers are drawn in a flat vector style** (`core/coastGeometry.ts`, `render/coast.ts`): a tile is
  land or water, but the water's edge is a straightened version of the zig-zag hex boundary: each boundary corner
  moves 40 % of the way towards the midpoint of its two neighbours along the coast, then 11 % ± 4 % of the hex size
  inland. So the shore mostly lies just inside the land tiles (a boat pulled up on the shore is on a land tile) but
  cuts a little into the water tile at the coast's inward corners. The ground between tile edge and shore is
  patches of the terrain mesh in the water or land tile's colour (seasons and map modes follow). Shores are
  straight segments with 0–2 jagged points per edge by ruggedness (soil: rock and moraine rough, clay and sand
  smooth; and the rise from the water). Every boundary corner is shared by exactly two shore edges, so the line
  runs on unbroken. Detail follows the zoom (`render/coast.ts`): while a tile is < 24 px wide on screen the shore is
  the tile edge; by 64 px it is fully straightened, and the jagged points come in one at a time as tiles grow from
  ~50 to ~120 px. The patches are moved (and collapsed when not needed) by rewriting their vertices; rivers are cut
  again at the shore as drawn.
- **River courses** (`RiverCourse` in `core/riverGeometry.ts`, `render/rivers.ts`): water leaves a tile in one of
  six directions, so drawn centre to centre rivers would follow the grid in long straight lines. Each tile's
  junction instead wanders off the centre (smooth noise, ~4 hex sizes) and is then smoothed along the main stem
  (4 rounds), staying within 0.6 hex sizes of the centre (0.28 on shore tiles, whose shoreline cuts in), so a river
  still passes through exactly its own tiles. Rivers cross edges on the line between junctions and are drawn as
  smooth curves (cubic Hermite) that carry on into each other; tributaries bend downstream as they join. The
  direction swings one way at the edges and the other way at the junctions: up to ~1 radian where the river falls
  < 5 m/km, hardly at all above 60 m/km, so rivers wind on valley floors and run straight down slopes. Rivers into water run on past the tile edge and end
  in the nearest bay of the shore in full detail (a shore vertex deeper inland than its neighbours, within 0.6 hex
  sizes), never on a point. That mouth is fixed at every zoom; while the shore is drawn further out, a short stub
  runs straight out to it.
- **Land colours:** hypsometric tint by altitude (`palette.ts`), with Lambertian hill shading (`shading.ts`, toggle: H).
  The slope is a least-squares plane through all six neighbours in metres per metre, so a hillside shades the same at
  any tile size; sun from the north-west at 45°, ×3 vertical exaggeration. Relief reads well at 2 km tiles; at 10 km
  the averaged slopes are gentle and the shading is subtle.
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

Shared helpers: `core/math.ts` (clamp, smoothstep), `core/neighbourhood.ts` (blurs, gradients, step distances),
`core/squareGrid.ts` (a square node grid over the tiles with bilinear reads and separable blurs: wide smoothing,
weather noise, animal ranges), `priorityFlood` in `gen/hydrology.ts` (also used for glacier routing), and on
`HexMap` the tile tests `isWater`, `isLake`, `hasNeighbour`, `directionTo`.

**HUD layout:** settings panel top left (collapsible); time bar top right (along the bottom on phones); below it
(top right on phones) toggle buttons Terrain / Water / Climate / Wildlife / Resources / Land use / Travel / People, keys 1–8, each opening a small box about
the hovered or tapped tile (`ui/tileInfo.ts`). One box at a time: opening one closes the other; pressing the open one
closes it. The open box is kept in localStorage; Terrain by default.
Map help bottom right.

## Phases

| # | Phase | Status |
|---|---|---|
| 0 | Project skeleton (Vite, TypeScript, PixiJS, fullscreen canvas, git, tests) | done |
| 1 | Hex math + tests | done |
| 2 | Map data model, seeded random numbers, noise | done |
| 3 | Terrain: central island, scattered islands, mountain ranges, continental shelf | done (first pass) |
| 4 | Water: ocean flood-fill, lakes via priority-flood, sediment-filled basins | done |
| 4b | Drainage, runoff accumulation, rivers, water table | done (first pass) |
| 4c | Ice age: glaciers, U-shaped valleys, overdeepened lakes, fjords, end moraines, hanging-valley waterfalls | done (first pass) |
| 4d | Climate (temperature, seasonal swing, rain shadow, evaporation), soil, biomes; map modes | done (first pass) |
| 4e | Seasons: weekly weather, snow, lake ice, river flow, vegetation; animated time bar | done (first pass) |
| 4f | Climate presets, sea ice, streams, slope sunlight, wildlife habitat and populations | done (first pass) |
| 4g | Wildlife: game birds, predators that follow prey one way, seasonal migration | done (first pass) |
| 4h | Bedrock geology; till and river sediments made of the rock they came from; soil fertility | done (first pass) |
| 4i | Old shorelines after the ice age: marine clay and old beaches (small on default worlds) | done (first pass) |
| 4j | Continuous vegetation: tree cover and broadleaf / conifer / birch shares; birch forest; blended colours | done (first pass) |
| 4k | Natural resources: bog and lake iron, copper, clay, stone, flint, timber, peat, salt; fur animals; Resources box and map mode | done (first pass) |
| 4l | Fine heightmap under the tiles (250 m cells): smooth interpolation, shores halfway between tiles, sub-tile noise; "Fine relief (test)" map mode | steps 1–2 (heightmap, water) |
| 5 | Renderer: colour by altitude and water depth, hill shading, grid, hover readout | done |
| 5b | Flat vector style: shores inside the land tiles, smoothly curved rivers ending at the shore | done (first pass) |
| 6 | Camera: middle-drag pan, wheel zoom, clamped to the map | done |
| 7 | Dev panel: seed + size controls (done); generator sliders, save/load (todo) | partial |
| 7b | Touch input (drag, pinch, tap to inspect, double-tap zoom) and phone layout | done |
| 8 | Web deployment: GitHub Pages via Actions on every push to main (https://skarsbo.github.io/strategy-f/) | done |
| 9 | Desktop packaging (Electron or Tauri) | todo |
| 10 | Settling simulation: people arrive by sea and settle the empty island, fully automatic (steps A–G below) | steps A–D done |

## Glaciation model (`src/core/gen/glaciation.ts`)

The pipeline is terrain → hydrology → glaciation → hydrology again. The first hydrology pass finds the ocean; the second
settles water into the carved landscape.

- **Always at ≤ 2 km (`iceAge.ts`):** glacial troughs are a few km wide, and a sheet's discharge through a tile grows
  with the tile's width, so on 10 km tiles the model carved more than twice as deep (219 m vs 92 m mean) with six
  times the fjords, and soils followed (31% bare rock vs 2%). So terrain, the first hydrology pass and the ice age
  run on a finer grid of the same world (tile ÷ ⌈tile / 2 km⌉, at most 701 tiles across), and each map tile gets:
  mean ground and carving; the sediment of a filled basin if at least half of it was one; the share under end
  moraines and the biggest meltwater stream; ice if at least half of it was glaciated, with the mean ice surface of that part and the
  discharge through it (Σ fine discharge × fine width / tile width); the mean ridge noise and the landmass at its
  centre; and the mean land slope of its fine tiles, which soils use instead of the tile's own (smoothed) slope.
  At 2 km nothing changes. A 10 km map now has the same land area, ice cover, carving depth and soil mix as the
  2 km one within a few percent (tested); generation takes ~0.5 s instead of ~0.1 s, and peaks are area means
  (highest ~2100 m instead of ~2900 m). Outwash and floodplains still cover more at 10 km: they follow the rivers,
  and a river tile is the whole valley.

- **Settings:** `iceAgeCoolingC` (14 °C) lowers the present-day snowline (`snowlineM`, ~2600 m) by
  cooling / 6.5 °C per km, to ~460 m; it sets how much land the ice covers (~90 %). `iceAgeDurationKyr` (500,
  total time under ice over all cycles) scales erosion linearly; 0 gives a world without an ice-age history.
  Fixed in the game: ~3500–5000 fjord tiles and 30–90 lakes per map (six seeds). The URL can
  change them for testing (`cool`, `kyr`).
- **Mass balance:** ice gain or loss per year = 0.007 × (ice surface − ice-age snowline), capped at +2 m/yr.
  Taken at the ice surface, so thick ice gathers more snow.
- **Wind-blown snow (judged by the user and kept):** the rain model of the present climate (`precipitationOver`),
  run over the land and ice before each flow pass and smoothed over 5 km, gives the snowfall relative to the land's
  average (geometric mean, so ice cover stays about the same; within ×/÷ 3). The snowline is 300 m lower per doubling
  (`iceSnowlinePerDoublingM`; `?snow=0` turns it off) and the +2 m/yr cap scales with it. So ice reaches further
  out in the west and leaves dry lowlands free in the east; ice caps on the small islands shift west. Over six seeds: ice
  cover −4 %, grain land +10 %, waterfalls +50 %, river tiles −16 %, fjords about as before.
- **Ice flow:** ice runs down a pit-filled surface to all lower neighbours, weighted by slope^1.5. It spreads as a
  sheet on open slopes and gathers in large valleys. Three passes: the first routes down the land blurred over 5 km
  (so flow doesn't concentrate in every gully); the next two down the modelled ice surface of the pass before
  (2 km blur), so thick ice spills over low passes into neighbouring valleys.
- **Tidewater glaciers:** glaciers reaching the coast continue out to sea. Calving lets 20% survive each
  10 km, and they head for the deepest water.
- **Carving:** depth = 450 m × √(discharge / 1 km³ per yr) × duration / 100 kyr, at most 1500 m, across a U-shaped trough whose width grows
  with discharge^0.4. Because depth follows discharge, this gives overdeepened basins (lakes inland, fjords at the coast),
  shallower sills towards the glacier front, and hanging side valleys.
- **End moraines:** ridges just beyond the glacier fronts on land, 8–60 m high by how much ice arrived (∝ √, full at
  2500 m³ a year per m of front), 12× as wide as high, so they cover part of a tile (`map.moraine`, 0–1): its soil is a
  mix (`mixMoraine`), gravel only above half. At sea 60 m fills the end of the trough, below −20 m: the fjord's sill.
- **Meltwater** (`map.meltwater`): what melts, run down the ice surface and then the land. Streams from 0.1 m³/s keep a gap
  in the moraine and lay outwash sand for 30 km (slope < 0.08); from 0.4 m³/s they also cover the flat ground beside
  them within 4 km of the ice (sandurs). About half the ice edge on land has a moraine, in broken arcs. (Before, every
  front got the full 60 m over a whole tile, which drew closed rings of poor soil around the ice caps.)
- **Glacial lakes:** basins carved by glaciers may become lakes of any size. Other basins are limited
  to 1000 km².
- **Waterfalls:** a stream of ≥ 1 m³/s that drops ≥ 150 m into a tile the ice carved ≥ 50 m deeper is a waterfall
  (drawn as a bar across the stream): 12–38 per map, median drop ~200 m (six seeds).
  They don't change where salmon go: such drops were already too steep for them.
- **Ice thickness:** perfectly plastic ice (yield stress 100 kPa) on the carved bed, swept inwards from the margins
  (Dijkstra, lowest surface first). On a flat bed this is the Nye profile H = √(2τx/ρg), ~1.5 km at 100 km in.
  Margins start at half a tile's growth; at sea at flotation thickness. Recomputed on the carved bed, then the
  surface is blurred over 4 km (ice bridges bumps over a few thicknesses). Stored as `iceThickness` and `iceSurface`.
- **Display:** with the ice-age toggle (I), glaciers are opaque blue-white ice, bluer where thicker, hill-shaded on
  the ice surface at 60% of the land strength.
- **Outlying islands:** elongated (aspect 1–2.5), rotated and warped by noise at 18 km, plus 25 km coastline
  detail everywhere, so they are not round cones.
- **Rugged coasts:** low-frequency noise lets mountains reach the sea along some stretches of coast. That is where fjords form.

## Climate, soil and biomes (`climate.ts`, `soil.ts`, `biome.ts`)

Pipeline: terrain → hydrology → glaciation → hydrology → climate → hydrology with the climate's runoff → waterfalls →
old shorelines → soil → geology → biomes.

- **Temperature:** mean = `seaLevelTempC` (7 °C) − 6.5 °C/km × altitude, 0.7 °C colder per 100 km north. Seasonal
  swing ±10 °C on the coast, up to ±15 °C far inland (continentality over 120 km). Warmest month = mean + swing.
- **Snowline:** where the warmest month averages 0 °C: (7 + 10) / 6.5 ≈ 2600 m. The ice age is the same model
  `iceAgeCoolingC` colder; its snowline also drops to the north.
- **Precipitation:** air comes in on the prevailing wind (`windFromDeg`, 250° = WSW) at `precipitationMm`
  (1000 mm/yr) and is followed tile by tile downwind. Rain × (1 + 40 × upslope), × (1 − 15 × downslope) in the lee,
  on terrain smoothed over 6 km; the air dries as it rains (400 km at the base rate) and recharges over the sea
  (150 km).
- **Evaporation:** potential = 300 + 45 × mean °C mm/yr; actual from the Budyko curve (Fu, w = 2.6). Lakes
  evaporate freely. Runoff = precipitation − evaporation.
- **Soil:** steep (> 0.35) → thin soil on rock; mostly end moraine → gravel; flat, wet, cool, water table < 1.5 m → peat
  (also blanket bog on gentle slopes where runoff > 1500 mm and mean < 6 °C); sediment-filled basin → lake clay;
  river with gradient < 0.4% → alluvium; meltwater streams → outwash sand; under the old ice:
  below the old shoreline (see below) → old beach sand where the sea was < 10 m deep, else marine clay unless
  steeper than 0.08; scoured rock > 25 km inside the margin where carved > 100 m, else till; never glaciated →
  weathered soil.
  `SOIL_INFO` has typical depth and a rough fertility for later gameplay.
- **Vegetation** (`biome.ts`): continuous, so colours change gradually with the climate and sharply only where the
  ground changes (bogs, heath, rock, a steep slope through the tree line, a riverside water table).
  - Plants' summer = warmest month + sunny-slope warming. Tree cover = smoothstep(9, 11 °C, summer) × smoothstep(0.55,
    0.95, moisture), where moisture = precipitation / potential evaporation, plus up to 0.4 where the water table is
    within 1–5 m (riverside woods in dry country). Bogs keep ≤ 15% trees, heath ≤ 5%.
  - Make-up of the trees (`broadleaf`, `conifer`, `birch`, summing to 1), from weights: broadleaf (oak, ash, elm,
    lime) 1.6 × smoothstep(12.5, 17 °C) × (0.35 + 0.65 × soilBase), halved on poor ground; conifer (pine, spruce)
    (0.5 + 0.7 poor + 0.4 (1 − soilBase)) × (1 − 0.6 smoothstep(15, 19)) × smoothstep(10.5, 12.5); birch 0.2 +
    (1 − smoothstep(10.5, 12.5)) + 0.3 on wet ground. Poor ground: rock, gravel, sand, old beaches, soilBase < 0.2.
  - Biome names it: < 0 °C snow and ice, < 4 alpine rock, below the tree line tundra; peat → bog; tree cover < ½ from
    dryness → steppe (moisture < 0.5) or grassland; cool coastal rock → heath; else forest by its trees: birch ≥ 50%
    birch forest, broadleaf ≥ 55% deciduous, conifer ≥ 55% pine (poor ground) or boreal, otherwise mixed.
  - Default world: ~67% of the land under trees, of which ~47% conifer, 30% broadleaf, 23% birch.
  - Natural colours (`vegetationColor`): open ground (grass, tundra, heath, bog) under the tree cover, the trees a
    mix of the three groups' colours, each with its own seasons (birch leafs out and yellows a little earlier than
    broadleaf; conifers are evergreen). The Terrain box lists tree cover and the shares ≥ 10%.
- **Map modes** (M or the Map menu; `?mode=`): natural (biome colours with a quarter of the altitude tint),
  relief (altitude only), temperature, precipitation, soil, geology (bedrock), sunlight, wildlife, resources, land use.

## Old shorelines (`src/core/gen/shoreline.ts`)

Ice pushed the crust down; when it melted the sea flooded the land before it rose again.
- Depression = 917/3300 × ice thickness at the maximum, smoothed over 35 km (Gaussian σ; the crust bends under
  the load, `smoothWide` in `neighbourhood.ts` blurs on a coarse `SquareGrid` for wide kernels).
- Highest shoreline (`marineLimit`, today's altitude) = 0.6 × depression (the share left when the sea came in) − 20 m
  (sea level then). Tuned so ~1 km of ice gives a 20–40 m shoreline, as in Scotland.
- The sea reached (`postglacialSea`) everything below that line connected to today's sea (flood fill through the
  visible surface, so lakes below it were arms of the sea).
- **Small on default worlds:** a 550 km island grows ice caps up to ~1.5 km thick, mostly inland; at the coasts
  the ice was thin, so the old shoreline is at most a few tens of metres and seldom above the coast. With the game's
  cold ice age (cooling 14 °C) it rises to ~90 m and leaves beach rims along the coasts and some marine clay. Scandinavia's
  200–300 m shorelines need a continental ice sheet 2–3 km thick, larger than the map.
- Shown in the Terrain box (Ice age): "Old shoreline" and, for land the sea reached, how deep it was then.
- **Possible later:** a "continental ice sheet" setting: the map under the edge of a sheet centred off the map,
  adding a regional ice load (and full ice cover, deeper scouring). That would give Scandinavian 100–250 m shorelines
  and wide marine-clay lowlands. Kept as an idea; the default stays the map's own ice.

## Geology (`src/core/gen/geology.ts`)

Bedrock is the groundwork for later resources (stone, ores, flint) and makes soils richer or poorer.
Ten rocks: gneiss, granite, mica schist, greenstone, soapstone, sandstone, shale, limestone, chalk, basalt.
`ROCK_INFO` has each one's name, a 0–1 `base` (lime and nutrients) and a note on its uses.

- **Mountain belts** follow the terrain's mountain-range noise (`TerrainFields.ridge`, blurred over 6 km):
  mica schist, with gneiss along the very core.
- **Sedimentary cover:** a thickness in metres from basin noise at 260 km, minus 1.5 m per m of pre-glacial altitude
  above 150 m, minus 2500 m across a full mountain belt, minus the glacial carving. The rock at the surface is the
  layer the cover's top is in: sandstone to 150 m, shale to 400, limestone to 1000, chalk above. That gives
  concentric outcrop belts around the basins, with the youngest rock (chalk) in the low middle.
- **Shield** (no cover, outside the belts): gneiss, with granite plutons (noise blobs at 45 km).
- **Lenses:** greenstone along ridged-noise crests at 70 km (more of it in the belts); soapstone in thin slivers
  (40 km) in the belts only.
- **Basalt:** 40% of the outlying islands are volcanic (`TerrainFields.landmass` says which island shaped a tile),
  and the ocean floor beyond the shelf.
- **Parent material** (`parentRock`, the dominant rock, and `soilBase`, the mix's richness):
  - till: the ice carries debris down its surface (steepest descent, from the top), each step taking up local
    rock so that 1 − 1/e of it is local after 15 km; tiles beyond the ice front (end moraines) get pure
    ice-carried debris;
  - alluvium, outwash, lake clay: the mean ground material of the catchment;
  - rock, weathered soil, water: the bedrock.
- **Fertility** (`soilFertility`): the soil class's fertility × (0.5 + soilBase), at most 1. Shown in the Terrain
  box as barren / poor / fair / good / rich, with the bedrock and its note, and "Soil from" when the soil's rock
  differs from the bedrock.
- Shares on land, default map: ~25% gneiss, 7% granite, 25–28% schist, 2–3% greenstone, < 1% soapstone, 30% cover,
  4–8% basalt; the same within a few points at 2 km.
- **Not yet:** ore bodies and flint as resources; karst (limestone swallowing streams); the old shorelines and
  marine clay of the land rising after the ice.

## Seasons and weather (`src/core/season.ts`, `render/seasonColors.ts`)

A weekly simulation (52 weeks from 1 January), created when the seasons are first played. It spins up one year from
bare ground, keeps the state at the start of the current year so the slider can go back, and steps forward from there.

- **Temperature:** yearly mean + swing × cos(week − 29), so the warmest week is late July and the warmest-month
  temperature matches the biomes. Weather: smooth noise 300 km across, changing over ~2 weeks (±2 °C, more in
  winter) plus a slow one over ~10 weeks (±1.2 °C: mild winters, cold springs).
- **Precipitation:** yearly total / 52 × seasonal pattern (±30 %, peaking in November on the coast and July inland,
  by continentality) × passing weather (noise 150 km across, ±90 %).
- **Snow:** falls on days below +1 °C, melts at 4 mm per positive degree-day; days within a week vary by
  ±3.5 °C (normal distribution), so a week averaging −1 °C still has some thaw. Cover = 1 − exp(−snow / 25 mm).
  Snow that outlasts the summer is the permanent snow; it is capped at 3000 mm of water.
- **Lake ice:** forms after ~60 freezing degree-days (more for deep lakes), thaws 2.5× as fast.
- **Water:** soil bucket (150 mm) → groundwater (empties over ~4 weeks) → rivers, routed downstream each week.
  Rivers swell with the spring melt and shrink in late summer; line widths follow the weekly flow.
- **Vegetation:** growing degree-days above 5 °C since January and chilling below 10 °C since midsummer. Broadleaf
  forest leafs out at 80–250, turns at 40–150 chilling and drops its leaves at 170–330; grass greens with warmth
  and soil water and goes straw-coloured when dry or dormant; tundra, heath and bog green briefly; conifers dull
  slightly in winter. Snow over forest shows grey (trees stand out), over open ground white.
- **Weather is deterministic:** it depends on the seed and the absolute week, so every year differs but replays.
- **Display:** the terrain is one mesh whose tile colours live in a small texture (one texel per tile), so a week
  costs ~15 ms at 2 km (simulation + recolour + rivers). Time bar top right (bottom on phones): play/pause (Space),
  week slider, date, 2/5/10 weeks per second (one frame per week), ✕ back to the typical-summer view. `,`/`.` step
  a week. `?week=N` opens at that week of year 1. Temperature and precipitation modes show the week's values.

- **Sea ice:** degree-days below −1.8 °C; shallow water freezes first (80 °C·days at 10 m, up to 12× that in the
  deep sea), thick ice takes up to 300 °C·days more to undo, and it melts twice as fast as it forms.
- **Climate settings (locked):** 7 °C ± 10 °C at sea level, 1000 mm. The panel only has seed and size (later perhaps
  small/medium/large); `?temp=`, `swing`, `rain`, `cool`, `kyr` and `snow` still work for testing, and the panel lists them when used.
  Chosen for snowy winters with hardly any sea ice: at the coast January ≈ −3 °C, July ≈ 17 °C, 6–8 weeks of snow
  cover a year (12–14 at 150–400 m, ~30 above 800 m), lakes frozen ~13–18 weeks, sea ice under 1 % of the sea (six
  seeds, five years). The ice age follows summer warmth (mean + swing), so moving warmth between the two
  keeps the terrain identical. Weekly temperatures are day-and-night means.

Later: snow depth and frozen lakes for movement; growing season for farming; a weather
(cloud/rain) overlay; a chart of the hovered tile's year.

## Sunlight on slopes (`src/core/gen/insolation.ts`)

Clear-sky direct sunlight integrated over the day (24 sun positions, thinned by air mass with transmissivity 0.7)
on each tile's slope, relative to level ground, plus 30 % diffuse skylight that reaches every slope alike.
Latitude is a parameter (`latitudeDeg`, 60° N; no UI yet). Shadows from nearby mountains are ignored.

- `map.insolation`: growing-season (April–September) sunlight relative to level ground; ±3 % at 10 km tiles,
  ±8 % at 2 km (slopes average out over big tiles). Biomes use the summer temperature + 4 °C × (insolation − 1), so
  the treeline climbs higher on sunny slopes.
- Seasons: each week the slope sunlight (tabulated over gradients) warms sunny slopes and cools shady ones by
  4 °C × (sunlight − 1) × the sun's strength (relative to midsummer), and half of snowmelt scales with sunlight. In
  midwinter a steep north slope gets ~⅓ of level ground's light, so its snow lasts; south slopes clear first.
- Map mode *Sunlight*: the summer figure, or the week's when the seasons run.

## Wildlife (`src/core/wildlife.ts`)

23 species in five groups (the species menu uses them):
- **Game:** hares, deer (red and roe together), moose, wild boar, wild reindeer.
- **Fur animals:** beavers, pine martens (mature conifer and mixed forest), foxes (anywhere, best at edges), red
  squirrels (conifer forest; the grey winter pelts traded by the thousand), otters (rivers, lakes, sheltered coasts).
- **Predators:** wolves, brown bears.
- **Birds:** grouse (capercaillie, black grouse), ptarmigan, ducks, geese, eider ducks, seabirds (guillemots, puffins).
- **Fish and sea:** lake fish, salmon, cod and herring, shellfish, seals.

- **Habitat** per tile = carrying capacity per km²: best-habitat density × suitability from ground cover, summer
  warmth (productivity), a deep-snow index from cold winters and precipitation, water (beavers on streams and
  lake shores with trees, birch and broadleaf best, ducks on shallow lakes, bogs and river banks, geese on bogs and tundra by water), depth (sea fish on
  the shelf, shellfish and eiders in shallow coastal water), coast (seals; seabirds most next to land ≥ 80 m high,
  i.e. bird cliffs). Salmon need rivers of ≥ 2 m³/s connected to the sea without waterfalls or cascades steeper
  than 3 %.
- **Ground cover suitability** (`COVER`) is continuous, like the vegetation: each species rates open ground (barren,
  tundra, steppe, grassland, heath, bog) and the three tree groups; a tile's value = (1 − tree cover) × its open
  ground + tree cover × its tree mix (+ an edge bonus 4c(1 − c) for hares, deer, moose and boar, which like woods
  with clearings). The open ground blends barren → tundra (summer 3–5 °C) → grass (9.5–12.5 °C) and steppe → grass
  (moisture 0.4–0.6); only bogs, heath and permanent snow are fixed, so ranges end sharply only where the ground does.
- **Populations** live on a square grid of cells about one home range across (1 km for hares to 40 km for reindeer,
  sea fish and seals; never smaller than a tile). A tile's density = its habitat × the interpolated fill
  (animals / capacity) of the cells around it, so good ground within a cell still holds more.
- **Yearly step:** Ricker growth towards capacity (r ≤ 0.9, so no overshoot), then dispersal from fuller to emptier
  neighbouring cells (by fill, 20 % of the difference a year). `harvest(species, tile, amount, week?)` takes animals
  from the cells around the tile: hunting one tile depletes a hare population only there, but wolves 15–25 km away
  too; neighbours refill it. With a week, migrants can only be taken as far as they are there. Not yet used:
  hunting arrives with settlements.
- **Predators follow their food, one way only.** Each year after the prey have grown: wolves' capacity = prey
  biomass (deer, moose, boar, reindeer; one wolf per 60 t), bears' = 70 % from habitat + 30 % from how full the
  salmon river next to them is, seals' = 50 % habitat + 50 % sea-fish fill. Prey never lose anything to
  predators, so there is no predator–prey cycle: hunting deer lowers wolves a few years later, and they come back
  as the deer do without overshooting (tested).
- **Migration** (seasonal; the yearly numbers are unchanged). Each migrant has spring and autumn weeks; the share on
  the summer range is smoothstep(spring) − smoothstep(autumn).
  - *Shift* between a summer and a winter range within a distance: deer 20 km (high pasture above the forest in
    summer, out of deep snow in winter), moose 40 km (less snow), reindeer 150 km (mountain tundra in summer,
    lichen forest in winter). Their yearly habitat is the mean of the two ranges. Moving: animals per cell are sent
    to the seasonal range within reach (a [1 2 3 2 1] kernel over cells of half the distance; symmetric, so the
    number is kept), then interpolated to tiles. At 2 km, boreal: reindeer ~700 m in January, ~1150 m in July;
    deer ~170 m and ~740 m.
  - *Away* outside the season, except a share that stays: bears hibernate (Nov–Apr), seabirds at the cliffs
    Mar–Aug, salmon in the rivers Jun–Nov, geese summer visitors (some stay where winters are above ~0 °C),
    ducks leave frozen water, eiders leave coasts that freeze over.
  - Calendar-driven, not tied to the simulated weather.
- **Display:** map mode *Wildlife* with a species menu (density relative to the best habitat, pale → dark red),
  a note under it on what the species is used for and where it goes in the year; with the seasons running the map
  and the Wildlife info box show the week's distribution. The box lists the species present by group as scarce /
  common / plentiful, (!) for dangerous ones, and migrants that are normally there as away / hibernating / at sea.

Later: fish spawning runs (cod and herring inshore in late winter), seals on the sea ice, migration timed by the
weather, people hunting and fishing, livestock losses to wolves and bears.

## Resources (`src/core/resources.ts`)

Richness 0–1 per tile, static, worked out after generation from the layers beneath (like wildlife). Shown in the
Resources info box (key 5; "rich / fair / poor" at 0.5 / 0.2 / 0.05) and the resources map mode (resource menu).
- **Bog iron:** groundwater seeping out (water table < 0.3–2 m) × iron from the parent rock of the soil (basalt and
  greenstone most, shale, sandstone, schist; chalk and limestone little) × how well the soil passes groundwater
  (peat, outwash, till best; clays poorly) × acidity (lime-rich soil base holds iron back) × a humid climate
  (runoff 100–400 mm). On river tiles only a 2 km strip of valley floor counts, so big tiles aren't all bog.
- **Lake ore:** shallow lakes (< 3–15 m) with iron-rich, acid shores.
- **Copper:** patches (12 km noise) of exposed greenstone. **Soapstone:** soapstone bedrock, more where exposed.
  **Whetstone and quern:** patches of exposed schist. **Flint:** chalk bedrock, or till made of chalk.
- **Clay:** lake and marine clay, half on alluvium and on till/residual soil from shale.
- **Timber:** oak = tree cover × broadleaf share, pine = × conifer share, firewood and charcoal = tree cover.
  **Peat:** peat soil.
- **Salt:** sea-coast tiles, by how open the sea is within 12 km (fjords and inlets are fresher), less at big river
  mouths, × fuel at hand (trees or peat), a little better with warm summers.
- **Furs:** the box lists fur animals common on the tile and the pelt quality from the coldest month
  (prime below about −7 °C, good down from −3 °C, thin in milder winters).

Later: working a resource (depletion; bog iron regrows over decades), charcoal demand on forests, tin and other
trade goods from outside the map, amber on some coasts.

## Fine heightmap (`src/core/gen/fineTerrain.ts`, `render/fineLayer.ts`)

Play tiles are 1 km; the fine heightmap gives rivers and routes sub-tile precision and the map a
natural look. A square grid of 250 m cells over the whole map (capped at 4096 across), built after generation
and only when needed (now: the "Fine relief (test)" map mode). About 1.4 s for 4.2M cells on desktop.
- **Interpolation:** tile values hold at tile centres and are spread with a compact smooth kernel
  (Wendland, radius 1.4 tile spacings, over the two rings of tiles), so no creases along the triangles between
  centres. Heights are sharpened once against the kernel first, so the surface passes close to each tile's
  height (median error 6 m at 2 km tiles, mostly the added noise).
- **Shores** come from the share of water within the kernel (+ noise), not from the heights, so they lie about
  halfway between land and water tiles whatever the depth (interpolated heights would put the coast right next
  to low land beside deep sea). Land is interpolated with water tiles at their water level, beds with land
  tiles at the water level; land stays ≥ 0.5 m above and water ≥ 0.5 m below. Fine land share within 8 % of the
  tiles'.
- **Detail:** fBm from the tile size down to two cells, amplitude 0.35 × the tile-scale relief (RMS step to the
  neighbours) × roughness by soil (bare rock 1, till 0.6, clay and peat ≈ 0.1), minus inverted ridged noise
  (creases 1.5 tiles apart) that cuts a web of V-shaped valleys so water gathers into streams; plain noise on a
  long slope only gives parallel grid-line streams. The same fBm moves the shore (headlands, skerries). The open
  sea (only sea within reach) gets a smooth depth without detail.

### Water on the fine grid (`src/core/gen/fineWater.ts`, `render/fineLayer.ts` FineRivers)

About 2.2 s more (≈ 3.8 s in all for 4.2M cells on desktop).
1. **Major rivers** (≥ riverMinFlow) keep the tile drainage: a channel is cut from where the river enters a tile
   (the same edge points the tile rivers use, `core/riverGeometry.ts`), through the tile's junction, to
   where it leaves, along the lowest-cost path (climbing above the planned bed costs 1 cell per 5 m) within the two
   tiles; the bed falls linearly and never rises. From a lake only its biggest outflow tile gets a channel.
   Channels are flooded first in the priority flood, so they are followed upstream from their mouths and the
   ground beside them drains into them. Fine flow at the junctions matches the tile flow (median 0.99; ~9 % of river
   tiles get < 30 %, where the fine catchment upstream drains elsewhere); drawn channels carry at least the tile
   flow, so gameplay rivers always show.
2. **Hollows** (priority flood from the sea and the map edge; 8-connected) are cut through along their way out if
   they hold back a tile lake, lie on the tile drainage (≥ 1 m³/s; smoothing and noise dam narrow valleys) or
   where there was no ice. Otherwise, by the yearly water balance (catchment runoff + rain on it, over open-water
   evaporation): < 0.5 a dry hollow (filled flat), else < 2 m deep or < 0.25 km² a bog (peat, flat), else a pond,
   seasonal if the balance is < 1. Default world: ~2,400 cut, ~1,200 bogs, ~190 ponds, a few seasonal and dry;
   ponds 0.8 % and bog 0.2 % of the land. In the humid presets rain on a pond alone exceeds evaporation, so all
   ponds overflow; only dry climates get seasonal ponds.
3. **Routing:** leftover hollows are filled flat; each cell's receiver is the way the flood reached it. Hillside
   water spreads to all lower neighbours by slope until a cell gathers 0.05 m³/s; from there (and on channels,
   lakes, ponds and flats) it all goes to the receiver. Streams are drawn from 0.05 m³/s, traced down the
   receivers, smoothed (moving average + Chaikin) and stroked like the tile rivers. The network is split into
   stretches (source or lake outlet → where it joins a bigger stream, a lake or the sea), smoothed biggest first,
   so each tributary ends exactly on the smoothed line it joins and outlets start in the lake.
4. **Tiles** get a pond share and a bog share (Water box, once the fine map is built). Not yet used by wildlife,
   resources or movement.

Next steps:
1. Reassess the look (valley creases, bogs, ponds, streams) and the timing (move the build to a worker).
2. **Crossing costs** between neighbouring tiles from the fine grid (slope, fords, bog, forest; summer and
   winter), for movement and roads.
3. Use the fine relief in the natural mode (tile colours sampled per fine pixel in a shader, fine hill shading);
   smooth shore edges when zoomed in (now 250 m stair-steps); meanders on flat valley floors.

## Settling simulation (`src/core/people/`)

**Goal:** a map of a populated island, with farms, roads, towns etc. in reasonable places, made by a fully automatic
simulation: where people live, how many, what they build and what they do. No player control yet. The island is empty at first. People are
simulated as **individuals**, so there can be solitary trappers and explorers; reconsider if the numbers get into the
thousands and it is too slow.

**Model**
- **Person:** sex, age, parents, partner, household, last birth and tile: what decides how families and farms go on. No names.
  Only the ~30 first settlers also have skills, temperament, health and a task (`Settler`), dropped when the camp breaks up,
  since what people do on farms is worked out for the whole farm. What craftsmen live by belongs to the household (`Farm.craft`).
- **Household:** members, home, shared stores (food by kind, hay, firewood, iron, furs) and livestock. It works out
  what is needed most; each member takes the task that suits need, skill, age and temperament. Lone people are
  households of one. Nobody is created as a "trapper": it is what a solitary, skilled hunter ends up doing.
- **Time:** the weekly step of `SeasonSim`. A person has 7 days a week to spend on work and travel. The time bar can go
  back within the year, so the state of the people at the start of the year must be kept too.
- **Knowledge:** people know only the land they or their companions have seen. Explorers extend it; news spreads when
  people meet. Sites are chosen among known land, so the first farms are good, not perfect.
- **Land use** is a layer of its own over `HexMap` (cleared forest, fields, hay meadow, grazing, buildings, paths), so
  the generated map stays untouched. Hunting and fishing use `Wildlife.harvest`.
- All randomness from `createRng(seed).fork('people…')`; same seed, same history.

**Expected order of events** (what the simulation should produce by itself, not a script): land in a sheltered bay with
fresh water in late spring → live off shellfish, fish, birds and seals while scouting → make hay (limits the herd that
survives) → house, firewood, dried food → winter on stores, fell trees → burn and sow the first fields → move to a
better farm site → iron, boats, summer pastures → children and new ships start farms → the best land fills up.

**Steps** (each can be tried on the phone)
- **A. What the land gives (done, `land.ts`; see below):** grain, hay, grazing, wood, fish and game per tile and year; shelter and fresh water at
  landing places; map modes for them and for overall farm value.
- **B. Travel (done, `travel.ts`; see below):** time to cross each tile edge on foot, on skis, on horseback, by rowing
  boat and by ship, week by week; tap a tile to see how far one gets in a day.
- **C. The first ship (done, `settling.ts`, `person.ts`, `wildFood.ts`, `core/world.ts`; see below):** ~30 people choose a landing place, camp, scout, fish and gather week by week; stores, hunger,
  deaths. People on the map, a People box and a log of events.
- **D. Farms and generations (done, `farms.ts`; see below):** site choice, livestock, hay, clearing, fields; births, marriage, new
  farms, more ships; whole years at a time, so the island fills up in half a minute.
- **E. Goods and trade (done, `goods.ts`, `trade.ts`; see below):** what each district has and lacks, where the rest comes from, meeting
  places, and the boat routes.
- **E2. Trails (done, `ground.ts`, `trails.ts`, `trailLines.ts`; see below):** farms with a place of their own, and paths and roads that nobody
  plans: every journey wears the ground it passes over, on squares of 50 m. Next here, if wanted: more kinds of journeys (mills, woods),
  bridges and cart roads as something a district decides to build, sledges and ice in winter.
- **F. Towns (done, `crafts.ts`, `outposts.ts`; see below):** people who live by crafts and trade, in villages and towns that grow by themselves where customers and
  ships from abroad gather; summer farms, fishing stations and trappers' huts. Next here, if wanted: water mills, bridges and roads that a district or town pays for,
  sealing, whaling and dried fish for export, churches, lords and the thing drawing people to a place.
- **G. Balance** on several seeds against the targets below.

**Step A, what the land gives** (`LandValues`, worked out once from the untouched land, ~120 ms; map mode *Land use* with
its own menu, *Land use* info box, key 6). Rough figures for small, unimproved breeds and iron-age tools:
- *Grain:* barley up to 1100 kg/ha × fertility × warmth (degree-days above 5 °C: none at 700, full at 1050; the limit falls
  at ~600–750 m) × not too wet × not too dry; and the share of the tile that could be ploughed (slope, soil). Lowland
  average 400–900 kg/ha, seed included. That is a yearly harvest without fallow or manuring limits; step D adds labour and manure.
- *Hay today:* open ground (grass 0.8 t/ha, less where dry; bog 0.5; tundra, heath 0.2) and the meadows within a wooded
  tile (glades 1 %, flat seashores +7 %, river flats +10 %, lake shores +4 %; 1.1 t/ha). A forest tile keeps no cow or one;
  the dry east side of the default map has the big natural grasslands. *Summer grazing:* 1 t of fodder per cow.
- *Wood:* up to 5 m³/ha a year. *Hunting, fishing and shore:* ¼ of the yearly growth rate × the untouched population, as people
  fed (900 Mcal a year each): ~800 people from game on the whole island, ~10,000 from fish and shore, nearly all of it sea fish.
- *Landing places:* coast with little open water around (mean fetch over 12 directions, the windward side counting more),
  low ground and a stream. *Farm sites:* geometric mean of fields, hay within 2 km, wild food within 5 km and wood, ×
  fresh water, so being short of one thing makes a poor site. Not yet counted: neighbours, travel, clearing.

**Step B, travel** (`Travel`; map mode *Travel* with a menu of means, *Travel* info box, key 7). `hours(mode, i, d)` is the
time from tile i to its neighbour in direction d (uphill ≠ downhill; Infinity: no way); `reach` finds the quickest ways
from a tile up to 7 days out (~10–40 ms), `route` the way to one tile. The map shows the speed everywhere until a start
is tapped, then days from it; a second tap shows the way. `setSeason` takes the week's snow, ice, river flow and daylight;
without seasons it is a typical summer. In the address: `mode=travel&travel=foot|ski|horse|boat|ship&from=q,r&to=q,r`.
- *Slope:* Tobler's hiking function (6 km/h × e^(−3.5·|s + 0.05|), 5 km/h on the level). GPS studies find gentler slopes
  slow people less than Tobler says (Campbell et al. 2019, Wood et al. 2023), but they are day hikers on the move;
  Naismith's rule for whole days is close to Tobler, so Tobler stays. Its sharp peak at −3° is unrealistic, and the slope
  between tile centres hides the ups and downs between them: the pace is averaged over a spread of slopes (soil,
  relief). Over 16° (1/3.5; measured 14–18°) people zigzag; over 45° on average is a cliff. Crossing a hillside
  sideways: −0.73 % per degree (Wood et al.).
- *Ground,* as a share of path speed: steppe 0.95, grassland 0.9, tundra 0.8, dry pine woods 0.8, heath 0.7, forest 0.65,
  birch thickets 0.55, bog 0.5 (0.85 frozen), rock less. My judgement within these bounds: equal effort (Soule & Goldman
  1972: brush 1.2–1.5, swamp 1.8, speed ∝ 1/√) gives 0.96–0.78, a very soft swamp (3.5) 0.56; timed walks off paths
  average 0.67 (Campbell et al. 2024); Tobler used 0.6.
- *Snow on foot:* effort 0.0005z³ + 0.0001z² + 0.1072z + 1.26 for a sinking depth z cm (Richmond et al. 2019), z = half the
  settled snow, at most 30 cm: 30 cm of snow halves the speed, 60 cm leaves a quarter. *Skis:* 6 km/h on the level from
  30 cm of snow, less between trees (estimate; no daily distances found for old skis).
- *Rivers:* waded up to 5 m³/s (≤ 15 min), with difficulty to 17 (1 h; there depth × speed passes the safe 0.93 m²/s at a
  width of 4.5 m × √flow), by raft beyond (2.5 h). Half of the crossing on entering a river tile, half on leaving it, none
  along the river. Spring floods, and ice on rivers, lakes, bogs and sea, follow the week (`SeasonSim.freezing`).
- *Rowing boat:* 5.5 km/h, slower far from land and never over 15 km out; may be dragged over low necks of land or left on the
  shore to walk on (but not found again further along). The rivers are nearly all too steep to row. *Ship:* 9 km/h with
  the prevailing wind, 4 against it, sea only. *Horse:* 7 km/h, led on rough or steep ground.
- *A day:* 8 h on foot, on skis or rowing, 7 riding, 12 sailing; at most daylight + 1 h.
- *Result, from good landing places in summer (median):* 24 km a day on foot, 26–28 on horseback, 42 rowing, 90–97 sailing; in
  February 10–22 on foot, 29 on skis. For comparison, on medieval roads 30–40 km on foot, 50 riding, 70–80 by sledge in
  winter (Västmanland museum); a day's row was six sea miles (vikur), ~45–65 km; a small longship made 50 nautical miles
  in 12 h.
- *Not counted yet:* sledges, bad weather, waiting for wind, sailing at night, getting lost.

**Step C, the first ship** (`Settling`, stepped by `World` together with seasons and wildlife; map mode *People* shows the land
they know, the rest dark; *People* info box, key 8, with numbers, stores, work, events and who is in the tile). Playing
starts in late April of year 1. `?week=W&year=Y` goes straight to a week; each year takes a second or two to live through.
The time bar goes back within the year: `World` puts aside the people's state (plain data) and the animal numbers at each New Year.
Every week draws from its own random stream, so the story is the same however one gets there.
- *The ship* (27–33 people: couples with children, single farmhands and servants; two thirds of the single ones men) comes
  from any side in May, with food for 80 days and two rowing boats. It follows the coast to where most is unseen, and
  lands at a place that seems good enough (√(landing × best farm site within 3 km), judged ±12 %); each day at sea makes
  them less choosy. They may move the camp in the first summer if they find much better.
- *Work:* each week the camp weighs its shortages (food against a target that rises to 140 days by November and falls to
  50 in spring; firewood; room in huts; unknown land; boats) and gives out half-weeks of work to whoever it suits best.
  Strength, age, skill, hunger, small children to mind and nursing count. So who does what is a result, not a rule.
- *Wild food:* kcal an hour at the highest density, falling with the density, the way there and the daylight; taken with
  `Wildlife.take`, so grounds near the camp thin out. Sea fish 2100 (3 kg an hour; × 1.8 in February–April when cod
  spawn; × 0.3 from the shore), lake fish 1100, salmon 3500, shellfish 900, seals 1600, deer/moose/reindeer 650 each, boar 500, small
  game 150–300, eggs up to 2500 in May, berries and nuts to 900 in autumn. Newcomers get 60 % in the first weeks, all after a year.
  Storms keep boats in, more in winter. A fifth of the time goes to drying; 10–40 % of the fresh food is lost.
- *Checks and sources:* Lofoten fishermen around 1900 took 900–1000 cod of ~4.5 kg in a winter season, with better gear on the best
  grounds in the country; we get 10–25 kg a day. Californian mussels give an experienced gatherer over 1500 kcal an
  hour. No hourly figures found for bow hunting, snares, European shellfish or nets: my estimates.
- *Needs:* men 3400 kcal, women 2700 (FAO: 1.76–2.25 × basal rate for active to vigorous lives; Gambian farmers 2.4), children by age. Reserves of
  130 Mcal: about seven weeks without food; people get weak first, and hunger kills below 30 %.
- *Warmth:* firewood 3 kg a person and day + 0.35 kg per degree below 10 °C (a hall at Eiríksstaðir burned 55 kg of birch a day in
  summer, perhaps 6 kg a person). A hut takes 12 days of work per person housed, a boat 150 days (estimates).
- *Deaths:* a background by age, illness (more in cold tents and when hungry), hunger, boats lost, hunting, falling trees,
  explorers who don't return.
- *Result:* over six seeds, 0–1 of ~30 die in the first half year and about 1 a year after; food for 60–100 days at New Year. A ship
  that comes in November with food for 15 days loses 1–7 in its first 14 months, most to illness in the first winter. The Mayflower, landing in November–December, lost about half its 102 passengers
  in the first winter, partly to scurvy, which isn't counted: our wild food is probably still too easy.
- *Not counted yet:* scurvy, quarrels, stores spoiling in bad huts, wood used up near the camp,
  hunting trips of several days.

**Step D, farms and generations** (`Farms`, run by `Settling`; still every person an individual). The camp breaks up in the first
spring after a winter there (week 17) and its families found farms. From then on nothing depends on the weekly weather: the farms take four steps a
year (weeks 17, 28, 39, 51), so `World.advanceYears` can skip the weeks, with the same history as week by week (tested);
`catchUp` brings the seasons after when somebody wants to see a week. In the time bar choose *Years*; in the address `?year=90`
(up to 500), with `&week=` for a week of it. A century takes ~30 s to watch, ~8 s without drawing (desktop; phone not measured).
- *Camp:* the ship now brings 7 cows (one "cow" is a cow or ~6 sheep); they make hay in July–August and slaughter what they can't feed. Children are born there too.
- *Sites:* like the farm sites of step A, but counting only land still free: hay within 2 km (natural, abandoned, a share of
  what could be cleared), fields, wild food not yet taken by others, wood, water, and woods and pasture shared with
  neighbours within 1 km (80 ha each; same tile counts triple; at most 3 farms a tile). The nearer the better: half as good 30 km away (12 km from a
  landing place). Judged ±10 %. Only known land; what is known grows by 3 km a year inland, 10 km along the coast.
- *A farm's year:* 270 days of work for a grown person, less housework; goods from step E, hay 4.5 days/t, a cow 11 days, barley 35 days/ha, clearing
  55 days/ha of dense forest. A cow gives 400 Mcal a year; barley as in step A less seed (180 kg/ha) and 15 %, on no more than the manure
  allows (0.6 ha a cow). Fish and game cover what is missing, falling as the grounds fill up. Days left over go to
  clearing (at most 2 ha a year) until an average year gives 1.3 times what they need. Summers are the seasons' own weather.
  Three lean years and they look for a better place: one at least 15 % better than their own, judged with the land they have (until 30 December 2026
  their own land counted as taken, so nearly any place looked better, and farms came and went all the time).
- *Empty farms:* the house stands for 25 years (`FarmingState.empty`). Whoever settles in the tile moves in, mends it (up to 150 days of work, the longer it stood empty; a new house takes 150, at most 40 % of a year's work at a time)
  and takes over what is left of the land: fields and meadows can be used as they are for less and less of ten years. A site with a house is liked up to 20 % better. Cleared land nobody uses
  goes back to forest or heath by 4 % a year. Drawn as outlines of the farm squares from 56 px a km, further out as faint squares.
  Year 60–100, three seeds: 1,200–1,450 families move (before: 2,800–3,900 in two of them), 95 % of the empty farms get people again within ten years, 130–190 stand empty in year 100. **My own estimates.**
- *Lives:* a wife in her twenties has a child about every 2½ years (0.8 a year once 1.2 years have passed; less with age and
  hunger); deaths by age as in step C, 1 % of births, hunger. Couples marry within 30–60 km if there is a farm to take over,
  parents who need an heir, or a site for a new farm; otherwise they wait. Single people move to farms short of hands.
- *Ships:* none for two years, then up to 2.2 a year as word spreads (~10 years), falling when good free sites run out.
- *Result (four seeds, before step E; now about 8,000 in year 60, 23,000–33,000 in 100 and 30,000–58,000 in 140, two seeds):* ~60 people in year 6, 800–1,100 in 20, 3,000–4,000 in 40, 7,500–9,000 in 60 on ~1,500 farms, about 70 % of them within 3 km of
  the sea; then up the valleys and round the lakes. Ships stop around year 85–100, when the good land is taken; growth then slows. In year 140
  there are 32,000–56,000 people on 7,000–9,000 farms, 2.5–4 per km², and two of the seeds still grow over 1 % a year; births ~47 and deaths 34–43 per 1000, and a third of the farms short of food in
  an ordinary year.
- *Checks:* a farm has 5 people, 6–7 cows, 2 ha of barley and 12 ha of cleared meadow. Iceland had about 4,500 farms by 1096 and Norway some
  450,000 people around 1300 (rough estimates, seen only in search results). **All the work days, milk, seed and birth figures above are my own estimates**: searches for them found nothing usable. The full island
  is probably too crowded and too hungry; to be balanced in step G. With step E it still grows after year 140 (41,000–69,000 in year 180), mostly as farms with 10 people.
- *Not counted yet:* fallow, slash-and-burn, summer pastures, renting and rank
  (all farms are equal), epidemics, farms' hunting doesn't touch the animals of the *Wildlife* map.

**Step E, goods, trade and roads** (`Trade`, run by `Farms` after each harvest). In the People mode a menu shows farms and roads, all goods, or
one good (`&goods=salt`, `all`): green places sell it, orange ones buy. The People box tells what the tile's district has enough of, sells, buys (and from where)
and lacks. Trails, places and boat routes show on all maps; the Travel mode uses the roads.
- *Goods* (`GOODS`; need a person and year, best days of work a kg): grain, butter/cheese/meat and dried fish (they want at least 25, 20 and 6 % of
  their diet of each); wool cloth 2 kg, 3.5 d; iron tools 0.6 kg, 1.2 d + 1.3 kg of iron at 2.5 d; salt 2.5 kg, 0.25 d; timber and fuel 1500 kg,
  0.0015 d; tar 1 kg, 0.4 d; pots 0.8 kg, 0.5 d; querns and whetstones 1.2 kg, 0.25 d. Food comes from the farms' own harvests, wool from
  their sheep (22 % of the livestock in dense forest, 77 % in open country), the rest from the *Resources* layers within 4 hours of the
  district's meeting place: iron from bogs and lakes with wood for charcoal, salt from open coasts with fuel, pots of soapstone or (poorer) clay, tar from pine,
  stones from schist, timber from growth or peat. Not used yet: copper, flint, furs, hides.
- *Meeting places:* the first is the old landing. Where about nine farms lie far from any (1.3–3 hours, sooner in districts
  with over 40 farms) they get one of their own, by the shore, fresh water, ploughable ground and existing ways. Every tile belongs to the one that is quickest to reach.
- *Names* (`placeNames.ts`, `inlets.ts`): the first part is drawn among what is found within 3 km (oaks, clay, bog iron, salmon, seabirds, basalt, high hills, being far north …), a few plain
  ones besides; the ending from the shape of the spot (bay, headland, sheltered harbour, isthmus, river mouth, valley, clearing). Narrow arms of the sea at least 8 km long are fjords,
  passages of 3 km or more sounds; they get names too, written on the water once somebody has seen them, and 40 % of the places on their shores take after them.
- *Exchange:* each district buys from where making + carriage costs least; makers serve their own first; sold out → the next seller.
  What costs over about 3–20 times the best price they do without. Carriage a tonne-hour: 4 man-hours by packhorse, 1.6 by cart (on cart tracks), 1.4 by boat, plus 2 for each
  loading, and 6 % of the goods' worth for every day on the way. So timber goes nowhere, stones and tools across the island, and most goods
  by boat. Prices are in days of work; buyers pay with what they make themselves, which isn't followed. The cost of all these goods
  (14–25 days a person and year) is taken from the farms' working days. Smiths work cheaper where many live and iron is near, so ~10–20 districts forge for all.
- *Hunger:* those with food to spare send it to the hungry through the same network (replaces step D's help within 8 km).
- *Result (seed strategy, year 100):* 23,000 people, 130–140 meeting places of ~35 farms; 300–400 boat and land
  links. Of 140 places, 130 buy tools (forged in the other 10, with iron from 21), 128 pots, 110 cloth, 102 stones, 95 grain, 90 tar and 73 salt. A third of
  the grain needed, 40 % of the salt, three quarters of the stones and nearly all pots and tools come from elsewhere. Cloth covers 80 % of the need. A third of the farms
  are short of food that winter (none in year 60).
- *Sources:* searches found next to nothing usable. A woman's 260 days a year to clothe a family of four (attributed to Michèle Hayeur Smith, seen only second-hand)
  would be ~65 days a person; we count 7, as most spinning is done alongside other work and our budget has no room for more. Experimental smelts took
  ~70 kg of charcoal for a 4 kg bloom. **Needs, days of work, freight costs and road thresholds are my own estimates.**
- *Changed in step D along the way:* the memory of the fishing grounds is longer (they swung between good and bad years); summer grazing is shared (60 % of
  what the land gives); meadow cleared from forest gives 0.7 t/ha at best, not 1.1; illness kills up to 60 % more where over 3–15 people live per km²; hunger lowers births and kills more;
  people over 75 die sooner.
- *Not counted yet:* sledges on snow (the cheapest way over land in winter), upkeep of roads and bridges, trade with abroad, who gets rich on it, merchants, tolls, theft.

**Step E2, trails** (`Ground`, `Ways`; journeys counted by `Trade` every other year). Replaces roads as edges between tiles, which looked unlike real maps: no farm lay by
the road, and nothing joined up.
- *Ground:* the fine heightmap built once more with 50 m squares (`SQUARE_KM`; `?square=100` in the address, `squareKm` in the options), kept only for land: height, how good
  it is to walk on (the tile's going × 0.7 off the trail, bogs slower, thickets and stones at 100–500 m as noise), streams to ford (4-connected, so nobody slips over at a corner).
  Ground between a tile edge and the shore as drawn inside it (`beyondShore`) counts as water, so nothing lies outside the shore.
  5.3 million squares. Sea and lakes stay tiles; one gets into a boat at any square by the shore, more easily at a landing much used.
- *Ways:* Dijkstra with a bucket queue over 16 directions, from all meeting places at once (time on foot and by boat), again for goods (work: 4 man-hours an hour by packhorse, down to
  1.6 by cart where a way is much used, 1.4 by boat, 2 for each loading), and a small search from each farm to its three nearest neighbours. Only as far as needed: 4.5 hours from a place or until all farms are
  reached (10 at most), 6 man-days a tonne for goods.
- *Journeys a year:* 20 from each farm to its meeting place, up to 24 between near neighbours, visits between neighbouring places, goods in loads of 100 kg.
- *Wear:* each step between squares has its use, a decimal number that moves 13 % of the way to the journeys last counted every year, and grows to no more than 1.4 times what it was plus 1.5 (`Trails`: only steps in use are stored). So a new trail becomes a footpath in 4–5 years and a pack trail in some 11, and one that is left fades over 10–20. Speed goes from the ground's own to
  that of a road as use/(use + 40); streams get easier from 30 journeys (stepping stones) to 150 (bridge; ferry above 30 m³/s). So people drift onto each other's trails and traffic gathers by itself.
  *Footpath* (10), *pack trail* (150) and *cart track* (600) are only names. `trade.road` and `trade.busy` tell the tiles about them (travel mode, choice of farm sites).
- *Boats:* rowing right along the shore takes 20 % longer (`INSHORE`, my estimate), so routes keep a tile or more out where there is room; `wayLine` evens them out without cutting over headlands.
- *Farmhouses and meeting places* have a square (`at`): dry, fairly level, near water, by a trail if there is one, some way from the neighbours, from the shore (~100 m) and from the edge of the tile (~150 m), so that one sees
  which tile they belong to. Sites in a tile with a trail are liked up to 15 % better.
- *Drawing:* `trailLines` joins the steps into lines from fork to fork and evens them out; `RoadLayer` draws them by use: the fewer use a trail, the closer one must zoom in to see it (70 px a km for the faintest, 36 for footpaths, 14 for those used 45 times a year; pack trails and up always). They fade in between 0.6 and 1.7 times those numbers, and the dashes grow little by little around the threshold of each kind, so nothing comes or goes from one year to the next.
  Lines are cut into stretches at squares drawn by lot (`stretches`), each dashed by itself, so that a change somewhere doesn't move the dashes further off. On trial since 28 December 2026
  (the user's sketch): all black, equally wide (16 m, but 1.3–2 px), no outlines; dash and gap together are 6 widths, and the dash grows with use: *faint trace* 1/6, *footpath* 2/6 (10),
  *pack trail* 3/6 (150), *cart track* 4/6 (600), *wagon road* 5/6 (1,000); a *paved road*, not made yet, will be unbroken and 1.2 times as wide (`TRAIL_KINDS`, `dashes.ts`). Farms are plain dark brown squares; zooming out
  from 28 to 13 px a tile, those of each tile draw together into one dot in its middle.
- *Compared with five OSM areas in Norway (farm to road, loops, turning), seed strategy, year 100, paths and better:* 92 % of farms within 100 m of a path (there 85–95 % with private roads); 64 loops per 100 km (12–92; before: 3);
  84° of turning a km (160–210; before: 7); the way between neighbours is 1.2 times the straight line (1.6–2.0): still too straight, and too many direct footpaths, though today's maps leave those out.
  6,000 km of paths and better, of it 850 km of pack trails and 40 km of cart tracks.
- *Time:* seed strategy to year 100 takes ~8 minutes and 1 GB at 50 m (the ground alone ~25 s), under 2 minutes at 100 m. Tests use 200 m. Nothing is done yet to make it run on a phone.
- **Wear, thresholds, journeys and the 0.7 are my own estimates.** A new meeting place starts working two years after it is founded.

**Step F, towns** (`crafts.ts`, `outposts.ts`; run by `Trade` and `Farms`). Nobody decides where towns are.
- *Households:* a craftsman's household is a `Farm` without land (`craft` ≥ 0, `place`), so births, weddings, deaths and moving work as before. Crafts: smiths, shoemakers and comb makers,
  boatbuilders, merchants and boatmen, brewers and innkeepers; and trappers, who live alone in the best fur woods of a district.
- *Work for hire* (`shareWork`, days a year at each place): the tools forged there (step E); 1.5 days a person for shoes, combs and harness; 6 days for each farm with a boat; 70 % of the carrying
  between places; 200 days for each ship from abroad; 12 % on top for beer, beds and washing. Customers choose between places by (3 + craftsmen there)^1.35 × e^(−hours/6 or 8), Harris and Wilson's
  model of shopping centres: the more there is, the more come. That is what makes a few places big and leaves most small.
- *Taking up a craft:* 300 days of paid work keep a household; where there is work for one more, a couple without land for a farm, a family leaving a poor farm, or a single person from the nearest farm
  with hands to spare moves in (up to 60 km; the hungry sooner). Craftsmen with less than half a year's work change craft or leave.
- *Food:* a day's work buys 25 Mcal. They fish with their days off and buy the rest from what farms have to spare, before the hungry get help; what a district sells this way is
  taken off the work it needs for goods.
- *Ships from abroad:* one a year for every 900 people, after 12 years. They choose harbours by shelter × people within reach (e^(−hours/15)) × (3 + craftsmen)^1.6, and none that gets less than one a year.
  Each brings 6 t of grain and 250 kg of *wares from abroad* (glass, fine cloth, wine, swords), and takes furs, iron, tar, querns, pots and cloth that nobody needs at home. New good: *furs*, from the habitat of
  five fur animals × cold winters. Dried fish isn't exported yet.
- *Outposts:* summer farms above ~100 m where nobody would live, each for up to 9 farms within 3½ hours: 12 % more hay at home (the animals are away) and 8 % more milk. Fishing stations by grounds where a day gives
  over 7 Mcal, for up to 120 farms within 9 hours whose own grounds give under 5: up to 40 % of their days in late winter. They turn up where enough farms want one, and fall into ruin after three surveys without anybody.
- *Trails:* customers' journeys and those to outposts wear trails like all others, so the ways into towns are the most used.
- *Display:* houses in towns are smaller squares close together; places are drawn by size (*village* from 4 craftsmen's households, *town* from 15); ships' routes yellowish; from 9 and 18 px a km blue
  squares for fishing stations and green ones for summer farms.
  Zoomed in, nothing grows without end: trails are at most 2 px wide, farms 9 px, houses in towns 5 px, summer farms and fishing stations 7 px.
- *Result (year 100; seeds strategy, alpha, gamma):* 4–5 % of 25,000–31,000 people live by crafts; the biggest town has 190–310 people, 4–11 places have over 50. Most are harbours, some lie inland where iron is
  worked. 5–8 harbours get ships, in alpha one gets 25 of 33. ~320–370 summer farms, 33–40 fishing stations, ~20 trappers. About a third of the farms still go hungry in year 100: better
  fishing lets more people live, not each of them live better; that is for step G.
- *What summer farms matter* (year 100, 200 m squares, the same three maps with and without them): 27–30 % of the farms use one, nearly ¾ h away on average. With them 2–6 % more people and 2–9 % more cows, and 14–23 % more
  km of footpath, but no fewer hungry farms.
- *Compared with* Norway around 1300, where Bergen may have had 7,000 of some 450,000 people (2 %) and all towns together perhaps 3–5 % (from memory, not checked). **Days of work, distances, powers and cargoes are my own estimates.**

**Immigration decides the numbers.** 30 people growing 1 % a year take ~580 years to become 10,000. Iceland filled in
about 60 years (c. 870–930) through ships: estimates of the immigrants range from 4,300 to 24,000. So ships keep coming:
few at first, more once the first settlers do well, fewer as good land runs out.

**Targets and figures** (rough; to be checked better when each step is built)
- A cow needs ~2 t of hay for the winter; unmanured northern meadow gives 0.5–0.9 t/ha in good years, so 2–4 ha per
  cow, and the hay of a 20-cow farm takes about half a tile or more. (hurstwic.org; Icelandic farms)
- First farms on the coast and by wetlands (open ground and fodder without clearing); large early farms, later ones
  smaller on the next-best land; inland within a few decades. (Vésteinsson, McGovern & Keller 2002; Schmid et al. 2016)
- About a third die before adulthood. (Viking-age York)
- Not found yet: grain yields, work days for haymaking and house building, birth and death rates by age
  (try Benedictow 1996).
- Default climate, seeds strategy / alpha / gamma: 12,500–13,700 km² of land; 2,500–3,500 km² could grow grain
  (warmest month ≥ 13.5 °C, slope < 10 %, fertility ≥ 0.4), 630–990 tiles of it on the coast; ~600 km² open, not too
  steep ground below the tree line. Open ground, not grain land, is what will be short at first.

## Ideas / open items

- Wider troughs, skerries and strandflat at fjord mouths.
- Ice shelves: tidewater ice thinner than flotation floats, stops carving the seabed, drawn flatter.
- Present-day glaciers as ice that flows (now only a snow-and-ice biome where summers stay below 0 °C).
- Ice-age sea level ~120 m lower in the ice-age view (land bridges, exposed shelf).
- Loess, raised marine clay along the coasts (needs item: ice-age sea level), bedrock types.
- Wind direction and continentality settings; sea ice drift; warm ocean currents (an ice-free coast in a cold climate).
- Large high basins are filled flat with sediment before the ice age (e.g. seed gamma at 2 km): flat plains at
  ~1300 m. The terrain generator, or the fill rule, should avoid these.

- Infiltration feeding the water table.
- River erosion carving valleys; deltas; erosion in general.
- Run generation in a Web Worker for very large maps.
