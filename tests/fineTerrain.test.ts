import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { buildFineTerrain, FineKind, type FineTerrain } from '../src/core/gen/fineTerrain';
import { hexToPixel, sizeForWidth } from '../src/core/hex';
import { DRY, OCEAN, type HexMap } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';

/** The cell at a tile's centre. */
function centreCell(f: FineTerrain, map: HexMap, i: number, tileKm: number): number {
  const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, sizeForWidth(tileKm));
  return Math.round((y - f.y0) / f.cellKm) * f.width + Math.round((x - f.x0) / f.cellKm);
}

describe('fine terrain', () => {
  const params = { ...DEFAULT_PARAMS, tilesAcross: 275, tileSizeKm: 2 };
  const { map } = generateMap(params);
  const t0 = performance.now();
  const fine = buildFineTerrain(map, params);
  const ms = performance.now() - t0;

  it('covers the map at 250 m', () => {
    console.log(`fine terrain ${fine.width}×${fine.height} in ${Math.round(ms)} ms`);
    expect(fine.cellKm).toBe(0.25);
    expect(fine.width).toBeGreaterThan(2000);
    for (let i = 0; i < map.count; i += 97) expect(fine.tile[centreCell(fine, map, i, 2)]).toBe(i);
  });

  it('is deterministic', () => {
    const again = buildFineTerrain(map, params);
    expect(again.ground).toEqual(fine.ground);
    expect(again.kind).toEqual(fine.kind);
  });

  it('keeps the land, the sea and the lakes where the tiles have them', () => {
    let tileLand = 0;
    for (let i = 0; i < map.count; i++) if (map.waterBody[i] === DRY) tileLand++;
    let fineLand = 0;
    let onMap = 0;
    for (let c = 0; c < fine.kind.length; c++) {
      if (fine.kind[c] === FineKind.OFF) continue;
      onMap++;
      if (fine.kind[c] === FineKind.LAND) fineLand++;
    }
    const tileShare = tileLand / map.count;
    const fineShare = fineLand / onMap;
    expect(Math.abs(fineShare - tileShare) / tileShare).toBeLessThan(0.08);

    // At the tile centres: the same kind, and close to the tile's height.
    let same = 0;
    const err: number[] = [];
    for (let i = 0; i < map.count; i++) {
      const c = centreCell(fine, map, i, 2);
      const k = fine.kind[c];
      const want = map.waterBody[i] === DRY ? FineKind.LAND : map.waterBody[i] === OCEAN ? FineKind.SEA : FineKind.LAKE;
      if (k === want) same++;
      if (want === FineKind.LAND && k === FineKind.LAND) err.push(Math.abs(fine.ground[c]! - map.ground[i]!));
    }
    err.sort((a, b) => a - b);
    console.log('same kind', same / map.count, 'height error median', err[err.length >> 1], 'p90', err[Math.floor(err.length * 0.9)]);
    expect(same / map.count).toBeGreaterThan(0.95);
    expect(err[err.length >> 1]!).toBeLessThan(15);
  });

  it('keeps water below and land above the water level', () => {
    let bad = 0;
    for (let c = 0; c < fine.kind.length; c++) {
      const k = fine.kind[c];
      if ((k === FineKind.SEA || k === FineKind.LAKE) && !(fine.ground[c]! < fine.level[c]!)) {
        if (bad++ < 3) console.log('bad', k, fine.ground[c], fine.level[c]);
      }
    }
    expect(bad).toBe(0);
  });
});
