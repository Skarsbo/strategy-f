import { Container, Graphics } from 'pixi.js';
import { edgeCornerIndices, hexCorners, hexToPixel, sizeForWidth } from '../core/hex';
import { OCEAN, type HexMap } from '../core/map';
import {
  BIOME_COLORS,
  SOIL_COLORS,
  iceColor,
  lakeColor,
  landColor,
  lerpColor,
  rainColor,
  shade,
  temperatureColor,
  waterColor,
} from './palette';
import { Rivers } from './rivers';
import { hillshade } from './shading';

/** What the land tiles show. */
export type MapMode = 'natural' | 'relief' | 'temperature' | 'rain' | 'soil';
export const MAP_MODES: readonly MapMode[] = ['natural', 'relief', 'temperature', 'rain', 'soil'];

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Draws a HexMap. World units are kilometres; the map centre is at (0, 0).
 * Terrain is drawn once per map and then only transformed by the camera.
 */
export class MapView {
  readonly root = new Container();
  private terrain = new Graphics();
  private grid = new Graphics();
  private coast = new Graphics();
  private rivers = new Graphics();
  private ice = new Graphics();
  private highlight = new Graphics();
  private map: HexMap | null = null;
  private size = 1;
  private tileKm = 1;
  private riverMinFlow = Infinity;
  private riverPaths: Rivers | null = null;
  private scale = 1;
  private gridWanted = true;
  private gridLegible = true;
  private shading = true;
  private mode: MapMode = 'natural';

  constructor() {
    this.root.addChild(this.terrain, this.coast, this.rivers, this.ice, this.grid, this.highlight);
    this.ice.visible = false;
  }

  /** Centre-to-corner hex size in world units (km). */
  get hexSize(): number {
    return this.size;
  }

  setMap(map: HexMap, tileSizeKm: number, riverMinFlow: number): void {
    this.map = map;
    this.size = sizeForWidth(tileSizeKm);
    this.tileKm = tileSizeKm;
    this.riverMinFlow = riverMinFlow;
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
    this.scale = scale;
    this.riverPaths?.draw(this.rivers, scale);
    this.gridLegible = this.size * Math.sqrt(3) * scale >= 7;
    this.grid.visible = this.gridWanted && this.gridLegible;
  }

  /** Show where the ice lay at the last glacial maximum. */
  setIceVisible(visible: boolean): void {
    this.ice.visible = visible;
  }

  get iceVisible(): boolean {
    return this.ice.visible;
  }

  setRiversVisible(visible: boolean): void {
    this.rivers.visible = visible;
  }

  /** Relief shading of the land; redraws the terrain. */
  setShadingVisible(visible: boolean): void {
    if (visible === this.shading) return;
    this.shading = visible;
    if (this.map) {
      this.drawTerrain();
      this.drawIce();
    }
  }

  setMode(mode: MapMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.map) this.drawTerrain();
  }

  get currentMode(): MapMode {
    return this.mode;
  }

  get shadingVisible(): boolean {
    return this.shading;
  }

  get riversVisible(): boolean {
    return this.rivers.visible;
  }

  get gridVisible(): boolean {
    return this.gridWanted;
  }

  bounds(): Bounds {
    const R = this.map?.radius ?? 0;
    const s = this.size;
    // Flat-top outline: widest left-right through the corner tiles.
    const halfW = hexToPixel(R, 0, s).x + (s * Math.sqrt(3)) / 2;
    const halfH = hexToPixel(0, R, s).y + s;
    return { minX: -halfW, minY: -halfH, maxX: halfW, maxY: halfH };
  }

  /** Outline one tile (or none, with -1). `pixel` = world units per screen pixel. */
  setHighlight(index: number, pixel: number): void {
    const g = this.highlight;
    g.clear();
    if (!this.map || index < 0) return;
    const { x, y } = hexToPixel(this.map.q[index]!, this.map.r[index]!, this.size);
    g.poly(hexCorners(x, y, this.size)).stroke({ width: 2 * pixel, color: 0xffffff, alpha: 0.9 });
  }

  private drawTerrain(): void {
    const map = this.map!;
    const s = this.size;
    this.terrain.clear();
    for (let i = 0; i < map.count; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, s);
      // Draw slightly oversized so anti-aliased edges don't leave hairline gaps.
      this.terrain.poly(hexCorners(x, y, s * 1.01)).fill(this.tileColor(i));
    }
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
    const map = this.map!;
    if (map.isWater(i)) return map.waterBody[i] === OCEAN ? waterColor(map.depth(i)) : lakeColor(map.depth(i));
    const base = this.landBase(i);
    return this.shading ? shade(base, hillshade(map, i, this.tileKm)) : base;
  }

  private landBase(i: number): number {
    const map = this.map!;
    switch (this.mode) {
      case 'relief':
        return landColor(map.ground[i]!);
      case 'temperature':
        return temperatureColor(map.temperature[i]!);
      case 'rain':
        return rainColor(map.precipitation[i]!);
      case 'soil':
        return SOIL_COLORS[map.soil[i]!]!;
      case 'natural':
        // Biome colour, with a little of the altitude tint so the land isn't flat patches.
        return lerpColor(BIOME_COLORS[map.biome[i]!]!, landColor(map.ground[i]!), 0.25);
    }
  }

  private redraw(): void {
    const map = this.map!;
    const s = this.size;
    this.grid.clear();
    this.coast.clear();
    this.rivers.clear();
    this.ice.clear();
    this.highlight.clear();

    this.drawTerrain();

    for (let i = 0; i < map.count; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, s);
      this.grid.poly(hexCorners(x, y, s));
    }
    this.grid.stroke({ color: 0x000000, alpha: 0.09, pixelLine: true });

    // Shorelines: edges between land and water (sea or lake).
    for (let i = 0; i < map.count; i++) {
      if (map.isWater(i)) continue;
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, s);
      const c = hexCorners(x, y, s);
      for (let d = 0; d < 6; d++) {
        const n = map.neighbors[i * 6 + d]!;
        if (n < 0 || !map.isWater(n)) continue;
        const [a, b] = edgeCornerIndices(d);
        this.coast.moveTo(c[2 * a]!, c[2 * a + 1]!).lineTo(c[2 * b]!, c[2 * b + 1]!);
      }
    }
    this.coast.stroke({ color: 0x14202f, alpha: 0.45, pixelLine: true });

    this.riverPaths = new Rivers(map, s, this.riverMinFlow);
    this.riverPaths.draw(this.rivers, this.scale);

    this.drawIce();
  }
}

/** Strength of hill shading on ice relative to land. */
const ICE_SHADING = 0.6;
