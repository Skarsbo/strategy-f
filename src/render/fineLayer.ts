import { BufferImageSource, Sprite, Texture } from 'pixi.js';
import { FineKind, type FineTerrain } from '../core/gen/fineTerrain';
import { lakeColor, landColor, shade, waterColor } from './palette';
import { lightFromGradient } from './shading';

/**
 * The fine heightmap as one image: relief colours, water by depth, hill-shaded
 * per cell. Off-map cells are transparent.
 */
export function fineReliefSprite(f: FineTerrain, shading: boolean): Sprite {
  const { width: W, height: H, ground, level, kind } = f;
  const data = new Uint8Array(W * H * 4);
  const surface = (c: number) => (kind[c] === FineKind.SEA || kind[c] === FineKind.LAKE ? level[c]! : ground[c]!);
  const metres = f.cellKm * 1000;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = y * W + x;
      const k = kind[c]!;
      if (k === FineKind.OFF) continue;
      let color: number;
      if (k === FineKind.SEA) color = waterColor(level[c]! - ground[c]!);
      else if (k === FineKind.LAKE) color = lakeColor(level[c]! - ground[c]!);
      else {
        color = landColor(ground[c]!);
        if (shading) {
          const l = x > 0 && kind[c - 1] !== FineKind.OFF ? c - 1 : c;
          const r = x < W - 1 && kind[c + 1] !== FineKind.OFF ? c + 1 : c;
          const u = y > 0 && kind[c - W] !== FineKind.OFF ? c - W : c;
          const d = y < H - 1 && kind[c + W] !== FineKind.OFF ? c + W : c;
          const gx = (surface(r) - surface(l)) / (metres * Math.max(1, (r - l) | 0));
          const gy = (surface(d) - surface(u)) / (metres * Math.max(1, ((d - u) / W) | 0));
          color = shade(color, lightFromGradient(gx, gy));
        }
      }
      data[c * 4] = (color >> 16) & 0xff;
      data[c * 4 + 1] = (color >> 8) & 0xff;
      data[c * 4 + 2] = color & 0xff;
      data[c * 4 + 3] = 255;
    }
  }
  const source = new BufferImageSource({ resource: data, width: W, height: H, format: 'rgba8unorm', scaleMode: 'linear', autoGenerateMipmaps: true });
  const sprite = new Sprite(new Texture({ source }));
  sprite.position.set(f.x0 - f.cellKm / 2, f.y0 - f.cellKm / 2);
  sprite.scale.set(f.cellKm);
  return sprite;
}
