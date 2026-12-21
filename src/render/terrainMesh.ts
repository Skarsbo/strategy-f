import { BufferImageSource, Mesh, MeshGeometry, Texture } from 'pixi.js';
import { hexCorners, hexToPixel } from '../core/hex';
import type { HexMap } from '../core/map';

/** Texture width (texels); one texel per tile, row by row. */
const TEX_WIDTH = 256;

/** Extra triangles coloured like a tile: flat x,y per vertex, three vertices per triangle, one tile per triangle. */
export interface TilePatches {
  positions: number[];
  tiles: number[];
}

/**
 * All tiles as one mesh: six corners per tile, fanned into four triangles,
 * each tile's vertices sampling one texel of a small colour texture. Recolouring
 * the map means rewriting that texture, not rebuilding geometry, so it is cheap
 * enough to do every animation frame. Patches (the water along the shores) are
 * drawn over the tiles in the colour of the tile they belong to.
 */
export class TerrainMesh {
  readonly mesh: Mesh;
  private readonly data: Uint8Array;
  private readonly source: BufferImageSource;
  private readonly count: number;
  private readonly geometry: MeshGeometry;

  constructor(map: HexMap, size: number, patches: TilePatches = { positions: [], tiles: [] }) {
    const n = map.count;
    this.count = n;
    const height = Math.ceil(n / TEX_WIDTH);
    const extra = patches.tiles.length * 3;
    const positions = new Float32Array((n * 6 + extra) * 2);
    const uvs = new Float32Array((n * 6 + extra) * 2);
    const indices = new Uint32Array(n * 4 * 3 + extra);
    const texel = (i: number): [number, number] => [((i % TEX_WIDTH) + 0.5) / TEX_WIDTH, (Math.floor(i / TEX_WIDTH) + 0.5) / height];
    for (let i = 0; i < n; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
      // Slightly oversized so anti-aliased edges don't leave hairline gaps.
      const c = hexCorners(x, y, size * 1.01);
      positions.set(c, i * 12);
      const [u, v] = texel(i);
      for (let k = 0; k < 6; k++) {
        uvs[i * 12 + 2 * k] = u;
        uvs[i * 12 + 2 * k + 1] = v;
      }
    }
    // Water tiles first, so the land tiles' oversize covers theirs along the coast (the shore patches then cover the land's).
    let at = 0;
    for (const water of [true, false]) {
      for (let i = 0; i < n; i++) {
        if (map.isWater(i) !== water) continue;
        const b = i * 6;
        indices.set([b, b + 1, b + 2, b, b + 2, b + 3, b, b + 3, b + 4, b, b + 4, b + 5], at);
        at += 12;
      }
    }
    positions.set(patches.positions, n * 12);
    for (let k = 0; k < extra; k++) {
      const [u, v] = texel(patches.tiles[Math.floor(k / 3)]!);
      uvs[(n * 6 + k) * 2] = u;
      uvs[(n * 6 + k) * 2 + 1] = v;
      indices[n * 12 + k] = n * 6 + k;
    }
    this.data = new Uint8Array(TEX_WIDTH * height * 4);
    this.source = new BufferImageSource({
      resource: this.data,
      width: TEX_WIDTH,
      height,
      format: 'rgba8unorm',
      scaleMode: 'nearest',
      autoGenerateMipmaps: false,
    });
    this.geometry = new MeshGeometry({ positions, uvs, indices });
    this.mesh = new Mesh({ geometry: this.geometry, texture: new Texture({ source: this.source }) });
  }

  /** Move the patches (as many vertices as they were made with, in the same order). */
  setPatchPositions(positions: number[]): void {
    this.geometry.positions.set(positions, this.count * 12);
    this.geometry.getBuffer('aPosition').update();
  }

  /** Recolour every tile (`color` gives 0xRRGGBB) and upload. */
  setColors(color: (i: number) => number): void {
    const d = this.data;
    for (let i = 0; i < this.count; i++) {
      const c = color(i);
      d[i * 4] = (c >> 16) & 0xff;
      d[i * 4 + 1] = (c >> 8) & 0xff;
      d[i * 4 + 2] = c & 0xff;
      d[i * 4 + 3] = 0xff;
    }
    this.source.update();
  }

  destroy(): void {
    this.mesh.destroy({ texture: true, textureSource: true });
  }
}
