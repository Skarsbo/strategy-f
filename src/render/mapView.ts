import { Container, Graphics, type Sprite } from 'pixi.js';
import type { FineTerrain } from '../core/gen/fineTerrain';
import { shoreEdges } from '../core/coastGeometry';
import { hexCorners, hexToPixel, mapHalfExtent, SQRT3, sizeForWidth } from '../core/hex';
import { OCEAN, type HexMap } from '../core/map';
import { WEEKS_PER_YEAR, type SeasonSim } from '../core/season';
import type { Settling } from '../core/people/settling';
import type { LandValueId, LandValues } from '../core/people/land';
import { relativeSpeed, type Reach, type Travel, type TravelMode } from '../core/people/travel';
import type { ResourceId, Resources } from '../core/resources';
import { SPECIES_BY_ID, type SpeciesId, type Wildlife } from '../core/wildlife';
import {
  ROCK_COLORS,
  SOIL_COLORS,
  iceColor,
  lakeColor,
  landColor,
  lerpColor,
  rainColor,
  sunColor,
  abundanceColor,
  reachColor,
  speedColor,
  shade,
  temperatureColor,
  waterColor,
  liftDark,
  luminance,
} from './palette';
import { Shores } from './coast';
import { FineRivers, fineReliefSprite } from './fineLayer';
import { PeopleLayer } from './people';
import { RoadLayer, type TradeView } from './roads';
import { WaterNames } from './waterNames';
import { Rivers } from './rivers';
import { seasonalLake, seasonalSea, snowOn, vegetationColor } from './seasonColors';
import { hillshade } from './shading';
import { TerrainMesh } from './terrainMesh';

/** What the land tiles show. */
export type MapMode = 'natural' | 'relief' | 'fine' | 'temperature' | 'rain' | 'soil' | 'geology' | 'sun' | 'wildlife' | 'resources' | 'land' | 'travel' | 'people';
export const MAP_MODES: readonly MapMode[] = ['natural', 'relief', 'fine', 'temperature', 'rain', 'soil', 'geology', 'sun', 'wildlife', 'resources', 'land', 'travel', 'people'];

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Grid line width as a share of the tile's width (flat side to flat side). */
const GRID_WIDTH = 0.015;
/** The grid is hidden when tiles are narrower than this on screen (px). */
const GRID_MIN_PX = 7;

/**
 * Draws a HexMap. World units are kilometres; the map centre is at (0, 0).
 * Geometry is built once per map and then only transformed by the camera; tile
 * colours can change cheaply (map modes, seasons).
 */
export class MapView {
  readonly root = new Container();
  private terrain = new Container();
  private terrainMesh: TerrainMesh | null = null;
  /** Hill-shading factor per tile, computed once per map. */
  private relief = new Float32Array(0);
  private season: SeasonSim | null = null;
  private wildlife: Wildlife | null = null;
  private species: SpeciesId = 'deer';
  private wildDensity: Float32Array | null = null;
  private resources: Resources | null = null;
  private resource: ResourceId = 'bogIron';
  /** Richness of the shown resource, in the resources mode. */
  private richness: Float32Array | null = null;
  private land: LandValues | null = null;
  private landValue: LandValueId = 'farm';
  private travel: Travel | null = null;
  private travelMode: TravelMode = 'foot';
  private reach: Reach | null = null;
  /** The way shown on the map: tile centres. */
  private way: number[] = [];
  /** Fine heightmap and its picture, for the fine relief mode. */
  private fine: FineTerrain | null = null;
  private fineSprite: Sprite | null = null;
  private fineRivers: FineRivers | null = null;
  private fineRiverLines = new Graphics();
  private riversWanted = true;
  private grid = new Graphics();
  private coast = new Graphics();
  private rivers = new Graphics();
  private ice = new Graphics();
  private highlight = new Graphics();
  private people = new PeopleLayer();
  private roads = new RoadLayer();
  private waterNames = new WaterNames();
  private tradeView: TradeView = 'roads';
  private settling: Settling | null = null;
  private map: HexMap | null = null;
  private size = 1;
  private tileKm = 1;
  private riverPaths: Rivers | null = null;
  private shores: Shores | null = null;
  private scale = 1;
  private gridWanted = true;
  private gridLegible = true;
  private shading = true;
  private mode: MapMode = 'natural';

  constructor() {
    // The grid lies on top of everything on the map.
    this.root.addChild(this.terrain, this.coast, this.rivers, this.fineRiverLines, this.ice, this.grid, this.roads.roads, this.waterNames.root, this.people.root, this.roads.places, this.highlight);
    this.ice.visible = false;
  }

  /** Centre-to-corner hex size in world units (km). */
  get hexSize(): number {
    return this.size;
  }

  setMap(map: HexMap, tileSizeKm: number): void {
    this.map = map;
    this.setFineTerrain(null);
    this.size = sizeForWidth(tileSizeKm);
    this.tileKm = tileSizeKm;
    this.redraw();
  }

  setGridVisible(visible: boolean): void {
    this.gridWanted = visible;
    this.grid.visible = this.gridWanted && this.gridLegible;
  }

  /**
   * Call when the zoom changes (scale = screen px per km). Hides the grid when tiles get too small
   * for it and keeps river lines at their on-screen width.
   */
  setScale(scale: number): void {
    if (scale !== this.scale) {
      this.scale = scale;
      this.setPeople(this.settling);
    }
    if (this.shores?.update(this.tilePx)) this.reshapeShores();
    this.riverPaths?.draw(this.rivers, scale);
    if (this.fineRiverLines.visible) this.fineRivers?.draw(this.fineRiverLines, scale);
    this.gridLegible = this.tilePx >= GRID_MIN_PX;
    this.grid.visible = this.gridWanted && this.gridLegible;
  }

  /** A tile's width on screen (px) at the current zoom. */
  private get tilePx(): number {
    return this.size * SQRT3 * this.scale;
  }

  /** Show where the ice lay at the last glacial maximum. */
  setIceVisible(visible: boolean): void {
    this.ice.visible = visible;
  }

  get iceVisible(): boolean {
    return this.ice.visible;
  }

  setRiversVisible(visible: boolean): void {
    this.riversWanted = visible;
    this.updateFine();
  }

  /** Relief shading of the land; redraws the terrain. */
  setShadingVisible(visible: boolean): void {
    if (visible === this.shading) return;
    this.shading = visible;
    if (this.map) {
      this.drawTerrain();
      this.drawIce();
    }
    if (this.fineSprite) {
      this.fineSprite.destroy(true);
      this.fineSprite = null;
      this.updateFine();
    }
  }

  setMode(mode: MapMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.map) this.drawTerrain();
    this.updateFine();
    this.setPeople(this.settling);
  }

  /** The fine heightmap of the current map (shown in the fine relief mode). */
  setFineTerrain(fine: FineTerrain | null): void {
    this.fine = fine;
    this.fineSprite?.destroy(true);
    this.fineSprite = null;
    this.fineRivers = null;
    this.fineRiverLines.clear();
    this.updateFine();
  }

  private updateFine(): void {
    const show = this.mode === 'fine' && this.fine !== null;
    if (show && !this.fineSprite) {
      this.fineSprite = fineReliefSprite(this.fine!, this.shading);
      this.root.addChildAt(this.fineSprite, this.root.getChildIndex(this.terrain) + 1);
    }
    if (this.fineSprite) this.fineSprite.visible = show;
    this.coast.visible = !show;
    this.rivers.visible = this.riversWanted && !show;
    this.fineRiverLines.visible = this.riversWanted && show;
    if (show && this.riversWanted) {
      this.fineRivers ??= new FineRivers(this.fine!);
      this.fineRivers.draw(this.fineRiverLines, this.scale);
    }
  }

  /** Show a season (or the typical summer, with null). Call seasonChanged() after the simulation moves. */
  setSeason(sim: SeasonSim | null): void {
    this.season = sim;
    this.seasonChanged();
  }

  /** Redraw what the season affects: tile colours and river widths. */
  seasonChanged(): void {
    if (!this.map) return;
    this.riverPaths?.setFlow(this.season?.flow ?? this.map.flow);
    this.drawTerrain();
  }

  /** Animals to show in the wildlife mode. */
  setWildlife(wildlife: Wildlife | null): void {
    this.wildlife = wildlife;
    if (this.map && this.mode === 'wildlife') this.drawTerrain();
  }

  setSpecies(id: SpeciesId): void {
    this.species = id;
    if (this.map && this.mode === 'wildlife') this.drawTerrain();
  }

  /** Resources to show in the resources mode. */
  setResources(resources: Resources | null): void {
    this.resources = resources;
    if (this.map && this.mode === 'resources') this.drawTerrain();
  }

  setResource(id: ResourceId): void {
    this.resource = id;
    if (this.map && this.mode === 'resources') this.drawTerrain();
  }

  /** What the land gives people, to show in the land use mode. */
  setLand(land: LandValues | null): void {
    this.land = land;
    if (this.map && this.mode === 'land') this.drawTerrain();
  }

  setLandValue(id: LandValueId): void {
    this.landValue = id;
    if (this.map && this.mode === 'land') this.drawTerrain();
  }

  /**
   * Travel to show in the travel mode: how fast one gets along, or how far from
   * a starting tile once there is a reach. Redraws; the travel must be up to date.
   */
  setTravel(travel: Travel | null, mode: TravelMode, reach: Reach | null, redraw = true): void {
    this.travel = travel;
    this.travelMode = mode;
    this.reach = reach;
    if (redraw && this.map && this.mode === 'travel') this.drawTerrain();
  }

  /** Tiles of a way to draw with the highlight, from the start on (empty: none). */
  setWay(tiles: number[]): void {
    this.way = tiles;
  }

  /** The settlers, drawn on every map; the people mode also shows what land they know. Redraws the markers. */
  setPeople(settling: Settling | null): void {
    this.settling = settling;
    if (!this.map) return;
    this.people.draw(settling, this.map, this.size, this.scale);
    const farming = settling?.state.farming ?? null;
    this.waterNames.draw(settling?.waters ?? [], settling?.state.known ?? null, this.map, this.size, this.scale);
    this.roads.draw(farming?.trade ?? null, farming?.farms ?? [], farming?.empty ?? [], farming?.years.length ?? 0, this.mode === 'people' ? this.tradeView : null, this.map, this.size, this.scale);
  }

  /** What the people mode shows on top of the farms: roads, or the goods on their way. */
  setTradeView(view: TradeView): void {
    this.tradeView = view;
    this.setPeople(this.settling);
  }

  get currentSpecies(): SpeciesId {
    return this.species;
  }

  get currentMode(): MapMode {
    return this.mode;
  }

  get shadingVisible(): boolean {
    return this.shading;
  }

  get riversVisible(): boolean {
    return this.riversWanted;
  }

  get gridVisible(): boolean {
    return this.gridWanted;
  }

  bounds(): Bounds {
    const { halfW, halfH } = mapHalfExtent(this.map?.radius ?? 0, this.size);
    return { minX: -halfW, minY: -halfH, maxX: halfW, maxY: halfH };
  }

  /** Outline one tile (or none, with -1). `pixel` = world units per screen pixel. */
  setHighlight(index: number, pixel: number): void {
    const g = this.highlight;
    const map = this.map;
    g.clear();
    if (!map) return;
    if (this.way.length) {
      const at = this.way.map((i) => hexToPixel(map.q[i]!, map.r[i]!, this.size));
      for (const [width, color] of [[5, 0x14202f], [2.5, 0xffffff]] as const) {
        g.moveTo(at[0]!.x, at[0]!.y);
        for (const p of at) g.lineTo(p.x, p.y);
        g.stroke({ width: width * pixel, color, cap: 'round', join: 'round' });
      }
      g.circle(at[0]!.x, at[0]!.y, 6 * pixel).fill(0xffffff).stroke({ width: 2 * pixel, color: 0x14202f });
    }
    if (index < 0) return;
    const { x, y } = hexToPixel(map.q[index]!, map.r[index]!, this.size);
    g.poly(hexCorners(x, y, this.size)).stroke({ width: 2 * pixel, color: 0xffffff, alpha: 0.9 });
  }

  /** The zoom changed the shores: move the water strips, the shore lines and the river mouths. */
  private reshapeShores(): void {
    const shores = this.shores!;
    this.terrainMesh?.setPatchPositions(shores.patches().positions);
    this.drawCoast();
    this.riverPaths?.setShores(shores.lines);
    this.riverPaths?.draw(this.rivers, this.scale, true);
  }

  private drawCoast(): void {
    this.coast.clear();
    this.shores?.path(this.coast);
    this.coast.stroke({ color: 0x14202f, alpha: 0.45, pixelLine: true });
  }

  /** Colour the tiles, and the rivers to stand out from them. */
  private drawTerrain(): void {
    // The species as it is this week (migrants move), or over the year without seasons.
    this.wildDensity =
      this.mode === 'wildlife' && this.wildlife ? this.wildlife.densityAt(this.species, this.season?.shownWeek ?? -1) : null;
    this.richness = this.mode === 'resources' && this.resources ? this.resources.richness[this.resource] : null;
    this.terrainMesh!.setColors((i) => this.tileColor(i));
    this.riverPaths?.setGround((i) => luminance(this.tileColor(i)));
    this.riverPaths?.draw(this.rivers, this.scale);
  }

  /**
   * Ice-age glaciers as opaque ice, coloured by thickness and hill-shaded on
   * the ice surface (neighbours without ice count at their present surface).
   */
  private drawIce(): void {
    const map = this.map!;
    const s = this.size;
    this.ice.clear();
    const height = (j: number) => (map.iceThickness[j]! > 0 ? map.iceSurface[j]! : map.surface(j));
    for (let i = 0; i < map.count; i++) {
      const h = map.iceThickness[i]!;
      if (h <= 0) continue;
      let color = iceColor(h);
      // Ice is bright: shade it more gently so lit slopes don't wash out.
      if (this.shading) color = shade(color, 1 + ICE_SHADING * (hillshade(map, i, this.tileKm, height) - 1));
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, s);
      this.ice.poly(hexCorners(x, y, s * 1.01)).fill(color);
    }
  }

  private tileColor(i: number): number {
    const c = this.modeColor(i);
    // Land nobody has seen yet lies in the dark.
    return this.mode === 'people' && this.settling && !this.settling.state.known[i] ? lerpColor(c, UNKNOWN, 0.62) : c;
  }

  private modeColor(i: number): number {
    const map = this.map!;
    const sim = this.season;
    const land = this.mode === 'land' ? this.land : null;
    if (this.mode === 'travel' && this.travel) {
      const c = this.travelColor(this.travel, i);
      return this.shading && !map.isWater(i) ? shade(c, this.relief[i]!) : c;
    }
    if (this.wildDensity || this.richness || land) {
      const rel = land
        ? land.relative(this.landValue, i)
        : this.wildDensity
          ? Math.min(1, this.wildDensity[i]! / SPECIES_BY_ID[this.species].maxDensity)
          : this.richness![i]!;
      const c = this.abundanceOverlay(i, rel);
      return this.shading && !map.isWater(i) ? shade(c, this.relief[i]!) : c;
    }
    if (map.isWater(i)) {
      if (map.waterBody[i] === OCEAN) {
        const sea = waterColor(map.depth(i));
        return sim ? seasonalSea(sim, i, sea) : sea;
      }
      const lake = lakeColor(map.depth(i));
      return sim ? seasonalLake(sim, i, lake) : lake;
    }
    let c = this.farmland(i, this.landBase(i));
    if (sim && (this.mode === 'natural' || this.mode === 'relief' || this.mode === 'people')) c = snowOn(map, sim, i, c);
    if (this.shading) c = shade(c, this.relief[i]!);
    // The other modes keep the colours of their scales.
    return this.mode === 'natural' || this.mode === 'relief' || this.mode === 'people' ? liftDark(c) : c;
  }

  /** Fields and meadows the farms have cleared, by their share of the tile. */
  private farmland(i: number, c: number): number {
    const farming = this.settling?.state.farming;
    if (!farming || !(this.mode === 'natural' || this.mode === 'people')) return c;
    const cleared = farming.cleared[i]!;
    if (cleared < 0.5) return c;
    const ha = 100 * this.tileKm * this.tileKm * (SQRT3 / 2);
    const field = Math.min(farming.ploughed[i]!, cleared);
    // Shown a little larger than they are, to be seen between the trees.
    const share = Math.min(0.9, (1.4 * cleared) / ha);
    return lerpColor(c, lerpColor(MEADOW, FIELD, field / cleared), share);
  }

  private landBase(i: number): number {
    const map = this.map!;
    const sim = this.season;
    switch (this.mode) {
      case 'relief':
      case 'fine':
        return landColor(map.ground[i]!);
      case 'temperature':
        return temperatureColor(sim ? sim.temperature[i]! : map.temperature[i]!);
      case 'rain':
        // A week's precipitation at its yearly rate, so it reads on the same scale.
        return rainColor(sim ? sim.precipitation[i]! * WEEKS_PER_YEAR : map.precipitation[i]!);
      case 'soil':
        return SOIL_COLORS[map.soil[i]!]!;
      case 'geology':
        return ROCK_COLORS[map.bedrock[i]!]!;
      case 'sun':
        return sunColor(sim ? sim.sunlight[i]! : map.insolation[i]!);
      case 'wildlife':
      case 'resources':
      case 'land':
      case 'travel':
      case 'people':
      case 'natural':
        // Vegetation colour (this week's), with a little of the altitude tint so the land isn't flat patches.
        return lerpColor(vegetationColor(map, sim, i), landColor(map.ground[i]!), 0.25);
    }
  }

  /** Travel mode: days from the start, or without one how fast one gets along, over a muted map. */
  private travelColor(travel: Travel, i: number): number {
    const base = this.mutedColor(i);
    if (this.reach) {
      const c = reachColor(this.reach.days[i]!);
      return c === null ? base : lerpColor(base, c, 0.85);
    }
    const kmh = travel.speed(this.travelMode, i);
    return kmh > 0 ? lerpColor(base, speedColor(relativeSpeed(this.travelMode, kmh)), 0.85) : base;
  }

  private mutedColor(i: number): number {
    const map = this.map!;
    return map.isWater(i) ? lerpColor(waterColor(map.depth(i)), 0x8a929a, 0.55) : lerpColor(landColor(map.ground[i]!), 0xa0a0a0, 0.6);
  }

  /**
   * Wildlife, resources and land use modes: a species' density (relative to its
   * best habitat), a resource's richness or what the land gives, 0–1, over a muted map.
   */
  private abundanceOverlay(i: number, rel: number): number {
    const base = this.mutedColor(i);
    if (rel <= 0.005) return base;
    return lerpColor(base, abundanceColor(rel), 0.5 + 0.5 * Math.min(1, rel / 0.2));
  }

  private redraw(): void {
    const map = this.map!;
    const s = this.size;
    this.grid.clear();
    this.coast.clear();
    this.rivers.clear();
    this.ice.clear();
    this.highlight.clear();

    // Shores lie a little inside the land tiles (when zoomed in): the water's edge is drawn over them.
    const edges = shoreEdges(map, s, this.tileKm);
    this.shores = new Shores(edges, (i) => hexToPixel(map.q[i]!, map.r[i]!, s));
    this.shores.update(this.tilePx);
    this.terrainMesh?.destroy();
    this.terrainMesh = new TerrainMesh(map, s, this.shores.patches());
    this.terrain.addChild(this.terrainMesh.mesh);
    this.relief = new Float32Array(map.count);
    for (let i = 0; i < map.count; i++) this.relief[i] = map.isWater(i) ? 1 : hillshade(map, i, this.tileKm);
    this.season = null;
    this.way = [];
    this.riverPaths = new Rivers(map, s, this.tileKm, edges);
    this.riverPaths.setShores(this.shores.lines);
    this.drawTerrain();

    for (let i = 0; i < map.count; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, s);
      this.grid.poly(hexCorners(x, y, s));
    }
    // A set share of the tile's width, so the grid is bold zoomed in and fades to hairlines zoomed out.
    this.grid.stroke({ color: 0x000000, alpha: 1, width: GRID_WIDTH * s * SQRT3 });

    this.drawCoast();
    this.drawIce();
  }
}

/** Mown meadow, and barley fields. */
const MEADOW = 0x9db45c;
const FIELD = 0xcfa850;
/** Colour of land and sea the settlers don't know. */
const UNKNOWN = 0x1b222c;

/** Strength of hill shading on ice relative to land. */
const ICE_SHADING = 0.6;
