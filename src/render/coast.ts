import type { Graphics } from 'pixi.js';
import { shoreLine, type ShoreEdge } from '../core/coastGeometry';
import type { TilePatches } from './terrainMesh';

/** Land tiles are drawn this much oversized (see TerrainMesh); the water strips cover that too. */
const OVERSIZE = 0.01;
/** Tile width on screen (px) where the shore starts to move in from the tile edge, and where it is fully in. */
const INSET_FROM_PX = 24;
const INSET_FULL_PX = 64;
/** Tile width on screen (px) at which the first jag of a shore is fully in; each further one needs this much more. */
const JAG_FIRST_PX = 80;
const JAG_STEP = 1.45;
/** Shores are reshaped when the tile's width on screen changes by more than this factor. */
const RESHAPE = 1.04;

/**
 * The drawn shores at the current zoom: zoomed out they are the tile edges;
 * zooming in, the water's edge moves into the land tiles and the jagged points
 * come in one by one. The water strips are patches of the terrain mesh in their
 * water tile's colour.
 */
export class Shores {
  /** The shoreline of each edge as now drawn (flat x,y pairs). */
  lines: number[][] = [];
  private shapedPx = 0;
  private readonly outer: number[][];

  constructor(
    readonly edges: ShoreEdge[],
    center: (i: number) => { x: number; y: number },
  ) {
    this.outer = edges.map((e) => {
      const c = center(e.tile);
      return e.outer.map((v, k) => (k % 2 === 0 ? c.x + (v - c.x) * (1 + OVERSIZE) : c.y + (v - c.y) * (1 + OVERSIZE)));
    });
    this.reshape(1);
  }

  /** Reshape for a tile width on screen (px); false if it hardly changed. */
  update(tilePx: number): boolean {
    if (Math.abs(Math.log(tilePx / this.shapedPx)) < Math.log(RESHAPE)) return false;
    this.reshape(tilePx);
    return true;
  }

  private reshape(tilePx: number): void {
    this.shapedPx = tilePx;
    const inset = smoothstep(INSET_FROM_PX, INSET_FULL_PX, tilePx);
    const jag = (r: number) => {
      const full = JAG_FIRST_PX * Math.pow(JAG_STEP, r);
      return smoothstep(0.6 * full, full, tilePx);
    };
    this.lines = this.edges.map((e) => shoreLine(e, inset, jag));
  }

  /** Two triangles per stretch of shore, between the tile edge and the shoreline. */
  patches(): TilePatches {
    const positions: number[] = [];
    const tiles: number[] = [];
    this.edges.forEach((e, n) => {
      const o = this.outer[n]!;
      const s = this.lines[n]!;
      for (let k = 0; k + 3 < o.length; k += 2) {
        const [o0x, o0y, o1x, o1y] = [o[k]!, o[k + 1]!, o[k + 2]!, o[k + 3]!];
        const [i0x, i0y, i1x, i1y] = [s[k]!, s[k + 1]!, s[k + 2]!, s[k + 3]!];
        // Split the quad along whichever diagonal keeps both triangles the right way round.
        if (cross(o0x, o0y, o1x, o1y, i1x, i1y) * cross(o0x, o0y, i1x, i1y, i0x, i0y) > 0) {
          positions.push(o0x, o0y, o1x, o1y, i1x, i1y, o0x, o0y, i1x, i1y, i0x, i0y);
        } else {
          positions.push(o0x, o0y, o1x, o1y, i0x, i0y, o1x, o1y, i1x, i1y, i0x, i0y);
        }
        tiles.push(e.water, e.water);
      }
    });
    return { positions, tiles };
  }

  /** The shorelines as one path, to stroke. */
  path(g: Graphics): void {
    for (const s of this.lines) {
      g.moveTo(s[0]!, s[1]!);
      for (let k = 2; k < s.length; k += 2) g.lineTo(s[k]!, s[k + 1]!);
    }
  }
}

function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
