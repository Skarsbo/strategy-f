import { Container, Graphics } from 'pixi.js';
import { hexCorners, hexToPixel, sizeForWidth } from '../core/hex';
import { OCEAN, type HexMap } from '../core/map';
import { lakeColor, landColor, shade, waterColor } from './palette';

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
  private highlight = new Graphics();
  private map: HexMap | null = null;
  private size = 1;

  constructor() {
    this.root.addChild(this.terrain, this.grid, this.highlight);
  }

  /** Centre-to-corner hex size in world units (km). */
  get hexSize(): number {
    return this.size;
  }

  setMap(map: HexMap, tileSizeKm: number): void {
    this.map = map;
    this.size = sizeForWidth(tileSizeKm);
    this.redraw();
  }

  setGridVisible(visible: boolean): void {
    this.grid.visible = visible;
  }

  get gridVisible(): boolean {
    return this.grid.visible;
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

  private redraw(): void {
    const map = this.map!;
    const s = this.size;
    this.terrain.clear();
    this.grid.clear();
    this.highlight.clear();

    for (let i = 0; i < map.count; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, s);
      // Draw slightly oversized so anti-aliased edges don't leave hairline gaps.
      this.terrain.poly(hexCorners(x, y, s * 1.01)).fill(tileColor(map, i));
    }

    for (let i = 0; i < map.count; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, s);
      this.grid.poly(hexCorners(x, y, s));
    }
    this.grid.stroke({ color: 0x000000, alpha: 0.22, pixelLine: true });
  }
}

/** Index of the north-west neighbour in HexMap.neighbors (see DIRECTIONS). */
const NW = 2;

function tileColor(map: HexMap, i: number): number {
  if (map.isWater(i)) return map.waterBody[i] === OCEAN ? waterColor(map.depth(i)) : lakeColor(map.depth(i));
  // Simple hill shading: lit from the north-west.
  const nw = map.neighbors[i * 6 + NW]!;
  const base = landColor(map.ground[i]!);
  if (nw < 0) return base;
  const rise = map.ground[i]! - Math.max(map.ground[nw]!, map.water[nw]! || 0);
  return shade(base, 1 + Math.max(-0.18, Math.min(0.18, rise / 1500)));
}
