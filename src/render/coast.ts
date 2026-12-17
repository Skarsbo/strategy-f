import type { Graphics } from 'pixi.js';
import type { ShoreEdge } from '../core/coastGeometry';
import type { TilePatches } from './terrainMesh';

/** Land tiles are drawn this much oversized (see TerrainMesh); the water strips cover that too. */
const OVERSIZE = 0.01;

/**
 * The water strips along the shores as patches of the terrain mesh, each in
 * its water tile's colour. `centers` gives each land tile's centre.
 */
export function shorePatches(edges: ShoreEdge[], center: (i: number) => { x: number; y: number }): TilePatches {
  const positions: number[] = [];
  const tiles: number[] = [];
  const tri = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, tile: number) => {
    positions.push(ax, ay, bx, by, cx, cy);
    tiles.push(tile);
  };
  for (const e of edges) {
    const c = center(e.tile);
    const o = e.outer.map((v, k) => (k % 2 === 0 ? c.x + (v - c.x) * (1 + OVERSIZE) : c.y + (v - c.y) * (1 + OVERSIZE)));
    const n = o.length / 2;
    for (let k = 0; k + 1 < n; k++) {
      const [o0x, o0y, o1x, o1y] = [o[2 * k]!, o[2 * k + 1]!, o[2 * k + 2]!, o[2 * k + 3]!];
      const [i0x, i0y, i1x, i1y] = [e.inner[2 * k]!, e.inner[2 * k + 1]!, e.inner[2 * k + 2]!, e.inner[2 * k + 3]!];
      // Split the quad along whichever diagonal keeps both triangles the right way round.
      const ok = cross(o0x, o0y, o1x, o1y, i1x, i1y) * cross(o0x, o0y, i1x, i1y, i0x, i0y) > 0;
      if (ok) {
        tri(o0x, o0y, o1x, o1y, i1x, i1y, e.water);
        tri(o0x, o0y, i1x, i1y, i0x, i0y, e.water);
      } else {
        tri(o0x, o0y, o1x, o1y, i0x, i0y, e.water);
        tri(o1x, o1y, i1x, i1y, i0x, i0y, e.water);
      }
    }
  }
  return { positions, tiles };
}

/** The shorelines as one path, to stroke. */
export function shorePath(g: Graphics, edges: ShoreEdge[]): void {
  for (const e of edges) {
    g.moveTo(e.inner[0]!, e.inner[1]!);
    for (let k = 2; k < e.inner.length; k += 2) g.lineTo(e.inner[k]!, e.inner[k + 1]!);
  }
}

function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}
