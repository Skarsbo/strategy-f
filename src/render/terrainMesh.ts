import { BufferImageSource, Mesh, MeshGeometry, Texture } from 'pixi.js';
import { hexCorners, hexToPixel } from '../core/hex';
import type { HexMap } from '../core/map';

/** Texture width (texels); one texel per tile, row by row. */
const TEX_WIDTH = 256;

/**
 * All tiles as one mesh: six corners per tile, fanned into four triangles,
 * each tile's vertices sampling one texel of a small colour texture. Recolouring
 * the map means rewriting that texture, not rebuilding geometry, so it is cheap
 * enough to do every animation frame.
 */
export class TerrainMesh {
  readonly mesh: Mesh;
  private readonly data: Uint8Array;
  private readonly source: BufferImageSource;
  private readonly count: number;

  constructor(map: HexMap, size: number) {
    const n = map.count;
    this.count = n;
    const height = Math.ceil(n / TEX_WIDTH);
    const positions = new Float32Array(n * 6 * 2);
    const uvs = new Float32Array(n * 6 * 2);
    const indices = new Uint32Array(n * 4 * 3);
    for (let i = 0; i < n; i++) {
      const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, size);
      // Slightly oversized so anti-aliased edges don't leave hairline gaps.
      const c = hexCorners(x, y, size * 1.01);
      positions.set(c, i * 12);
      const u = ((i % TEX_WIDTH) + 0.5) / TEX_WIDTH;
      const v = (Math.floor(i / TEX_WIDTH) + 0.5) / height;
      for (let k = 0; k < 6; k++) {
        uvs[i * 12 + 2 * k] = u;
        uvs[i * 12 + 2 * k + 1] = v;
      }
      const b = i * 6;
      indices.set([b, b + 1, b + 2, b, b + 2, b + 3, b, b + 3, b + 4, b, b + 4, b + 5], i * 12);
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
    const geometry = new MeshGeometry({ positions, uvs, indices });
    this.mesh = new Mesh({ geometry, texture: new Texture({ source: this.source }) });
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
