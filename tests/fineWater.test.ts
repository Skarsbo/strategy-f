import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { FineKind } from '../src/core/gen/fineTerrain';
import { buildFineMap, STREAM_FLOW } from '../src/core/gen/fineWater';
import { sizeForWidth } from '../src/core/hex';
import { DRY } from '../src/core/map';
import { DEFAULT_PARAMS } from '../src/core/params';
import { riverJunction } from '../src/core/riverGeometry';

describe('fine water', () => {
  const params = { ...DEFAULT_PARAMS, tilesAcross: 275, tileSizeKm: 2 };
  const { map } = generateMap(params);
  const { fine: f, stats } = buildFineMap(map, params);
  const isWater = (k: number) => k === FineKind.SEA || k === FineKind.LAKE || k === FineKind.POND || k === FineKind.SEASONAL;
  const surface = (c: number) => (isWater(f.kind[c]!) ? f.level[c]! : f.ground[c]!);

  it('drains every cell downhill to the sea or the map edge', () => {
    console.log(JSON.stringify(stats));
    let uphill = 0;
    for (let c = 0; c < f.kind.length; c++) {
      const k = f.kind[c];
      if (k !== FineKind.LAND && k !== FineKind.BOG) continue;
      const r = f.receiver[c]!;
      if (r >= 0 && surface(r) > surface(c) + 1e-3) uphill++;
    }
    expect(uphill).toBe(0);
    // Follow a sample of cells to the end: no loops.
    for (let c = 0; c < f.kind.length; c += 997) {
      if (f.kind[c] === FineKind.OFF || f.kind[c] === FineKind.SEA) continue;
      let x = c;
      let steps = 0;
      while (x >= 0 && f.kind[x] !== FineKind.SEA && steps < 1e5) {
        x = f.receiver[x]!;
        steps++;
      }
      expect(steps).toBeLessThan(1e5);
    }
  });

  it('keeps the major rivers on the tile drainage', () => {
    const size = sizeForWidth(params.tileSizeKm);
    const ratios: number[] = [];
    for (let i = 0; i < map.count; i++) {
      if (map.waterBody[i] !== DRY || map.flow[i]! < params.riverMinFlow) continue;
      const J = riverJunction(map, i, size);
      const gx = Math.round((J.x - f.x0) / f.cellKm);
      const gy = Math.round((J.y - f.y0) / f.cellKm);
      let m = 0;
      let channel = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const c = (gy + dy) * f.width + gx + dx;
          m = Math.max(m, f.flow[c]!);
          channel += f.channel[c]!;
        }
      }
      expect(channel).toBeGreaterThan(0);
      ratios.push(m / map.flow[i]!);
    }
    ratios.sort((a, b) => a - b);
    const median = ratios[ratios.length >> 1]!;
    expect(median).toBeGreaterThan(0.8);
    expect(median).toBeLessThan(1.25);
    expect(ratios.filter((r) => r >= 0.5).length / ratios.length).toBeGreaterThan(0.8);
  });

  it('keeps ponds and bogs to glaciated ground, and gives tiles their shares', () => {
    let off = 0;
    let wet = 0;
    for (let c = 0; c < f.kind.length; c++) {
      const k = f.kind[c];
      if (k !== FineKind.POND && k !== FineKind.SEASONAL && k !== FineKind.BOG) continue;
      wet++;
      if (map.iceThickness[f.tile[c]!]! <= 0) off++;
    }
    expect(stats.ponds).toBeGreaterThan(0);
    expect(stats.bogs).toBeGreaterThan(0);
    expect(off / wet).toBeLessThan(0.1);
    let shares = 0;
    for (let i = 0; i < map.count; i++) {
      expect(f.pondShare[i]! + f.bogShare[i]!).toBeLessThanOrEqual(1);
      if (f.pondShare[i]! > 0) shares++;
    }
    expect(shares).toBeGreaterThan(0);
  });

  it('has streams on land', () => {
    let streams = 0;
    let land = 0;
    for (let c = 0; c < f.kind.length; c++) {
      if (f.kind[c] !== FineKind.LAND) continue;
      land++;
      if (f.flow[c]! >= STREAM_FLOW) streams++;
    }
    // A few per cent of the land: a drainage network, not sheets of water.
    expect(streams / land).toBeGreaterThan(0.01);
    expect(streams / land).toBeLessThan(0.15);
  });
});
