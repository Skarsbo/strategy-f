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
 * zooming in, the water's edge straightens out (mostly into the land tiles) and
 * the jagged points come in one by one. The ground between tile edge and shore
 * is patches of the terrain mesh in the colour of the water or land tile it now belongs to.
 */
export class Shores {
  /** The shoreline of each edge as now drawn (flat x,y pairs). */
  lines: number[][] = [];
  private shapedPx = 0;
  /** The tile edges pushed out into the water tile, to cover the land tile's oversize. */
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

  /**
   * The ground between the tile edges and the shorelines: per stretch of shore,
   * two triangles in the water tile's colour where the shore lies inside the
   * land tile and two in the land tile's colour where it cuts into the water
   * tile. The count is fixed; triangles not needed at this zoom are collapsed.
   */
  patches(): TilePatches {
    const positions: number[] = [];
    const tiles: number[] = [];
    const none = [0, 0, 0, 0, 0, 0];
    this.edges.forEach((e, n) => {
      const o = this.outer[n]!;
      // Land patches start on the tile edge itself (water tiles are drawn first, so their oversize is under the land).
      const l = e.outer;
      const s = this.lines[n]!;
      const { x: nx, y: ny } = e.normal;
      for (let k = 0; k + 3 < o.length; k += 2) {
        const [o0x, o0y, o1x, o1y] = [o[k]!, o[k + 1]!, o[k + 2]!, o[k + 3]!];
        const [l0x, l0y, l1x, l1y] = [l[k]!, l[k + 1]!, l[k + 2]!, l[k + 3]!];
        const [i0x, i0y, i1x, i1y] = [s[k]!, s[k + 1]!, s[k + 2]!, s[k + 3]!];
        // How far each shore point lies into the land tile.
        let d0 = (i0x - o0x) * nx + (i0y - o0y) * ny;
        let d1 = (i1x - o0x) * nx + (i1y - o0y) * ny;
        // At the corners, go by which tile the shore point lies in, so both shores meeting there agree.
        const last = k + 4 >= o.length;
        if (k === 0) d0 = e.seaward[0] ? -Math.abs(d0) - 1e-9 : Math.abs(d0);
        if (last) d1 = e.seaward[1] ? -Math.abs(d1) - 1e-9 : Math.abs(d1);
        let wet: number[];
        let dry: number[];
        if (d0 >= 0 && d1 >= 0) {
          wet = quad(o0x, o0y, o1x, o1y, i1x, i1y, i0x, i0y);
          dry = [...none, ...none];
        } else if (d0 <= 0 && d1 <= 0) {
          dry = quad(l0x, l0y, l1x, l1y, i1x, i1y, i0x, i0y);
          wet = [...none, ...none];
        } else {
          // The shore crosses the tile edge at x: a triangle on either side.
          const t = d0 / (d0 - d1);
          const xx = i0x + (i1x - i0x) * t;
          const xy = i0y + (i1y - i0y) * t;
          wet = d0 > 0 ? [o0x, o0y, xx, xy, i0x, i0y, ...none] : [xx, xy, o1x, o1y, i1x, i1y, ...none];
          dry = d0 > 0 ? quad(xx, xy, l1x, l1y, i1x, i1y, xx, xy) : quad(l0x, l0y, xx, xy, i0x, i0y, i0x, i0y);
        }
        positions.push(...wet, ...dry);
        tiles.push(e.water, e.water, e.tile, e.tile);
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

/** Two triangles filling the quad a-b-c-d, split along whichever diagonal keeps both the right way round. */
function quad(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number[] {
  if (cross(ax, ay, bx, by, cx, cy) * cross(ax, ay, cx, cy, dx, dy) > 0) return [ax, ay, bx, by, cx, cy, ax, ay, cx, cy, dx, dy];
  return [ax, ay, bx, by, dx, dy, bx, by, cx, cy, dx, dy];
}

function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
