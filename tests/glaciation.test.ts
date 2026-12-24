import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/core/gen';
import { applyGlaciation } from '../src/core/gen/glaciation';
import { applyHydrology } from '../src/core/gen/hydrology';
import { iceAgeSubdivision } from '../src/core/gen/iceAge';
import { Soil, soilFertility } from '../src/core/gen/soil';
import { hexToPixel } from '../src/core/hex';
import { DRY, HexMap, OCEAN } from '../src/core/map';
import { TEST_PARAMS } from './testParams';

/**
 * A mountain range in the west sloping down to the sea in the east, with a broad
 * valley along the middle (y = 0). Tiles are 10 km; units below are tile widths.
 */
function valleyToSea(): HexMap {
  const map = new HexMap(12);
  for (let i = 0; i < map.count; i++) {
    const { x, y } = hexToPixel(map.q[i]!, map.r[i]!, 1 / Math.sqrt(3));
    map.ground[i] = 2600 - 120 * (x + 12) + 60 * Math.abs(y);
  }
  return map;
}

function axis(map: HexMap): number[] {
  const tiles: number[] = [];
  for (let q = -12; q <= 12; q++) tiles.push(map.indexOf(q, 0));
  return tiles;
}

/**
 * A milder ice age than the game's, which carves many valleys to the depth limit
 * and cuts fjords too narrow for coarse tiles.
 */
const MILD_ICE_AGE = { seaLevelTempC: 8, seasonalSwingC: 7, iceAgeCoolingC: 8, iceAgeDurationKyr: 100 };

describe('glaciation', () => {
  // The synthetic valley has 10 km tiles.
  const p = { ...TEST_PARAMS, ...MILD_ICE_AGE, tileSizeKm: 10 };
  const map = valleyToSea();
  const preGround = Float32Array.from(map.ground);
  applyHydrology(map, p);
  const res = applyGlaciation(map, p);

  it('grows glaciers above the snowline that reach the sea', () => {
    for (const i of axis(map).slice(0, 8)) expect(map.iceFlux[i]).toBeGreaterThan(0);
    expect(res.tidewater).toBeGreaterThanOrEqual(1);
  });

  it('carves the valley floor deeper than its sides', () => {
    const trunk = map.glacialErosion[map.indexOf(2, 0)]!;
    const side = map.glacialErosion[map.indexOf(5, -6)]!;
    expect(trunk).toBeGreaterThan(side + 100);
  });

  it('overdeepens: the carved valley floor rises again somewhere downstream', () => {
    const floor = axis(map).map((i) => map.ground[i]!);
    const reverse = floor.some((h, k) => k > 0 && h > floor[k - 1]! + 1);
    expect(reverse).toBe(true);
  });

  it('cuts below sea level where there was land: a fjord', () => {
    applyHydrology(map, p);
    const fjord = axis(map).filter((i) => preGround[i]! > 0 && map.waterBody[i] === OCEAN);
    expect(fjord.length).toBeGreaterThan(0);
  });

  it('has ice thickness exactly where there was ice, with the surface above the bed', () => {
    for (let i = 0; i < map.count; i++) {
      if (map.iceFlux[i]! > 0) {
        expect(map.iceThickness[i]!).toBeGreaterThan(0);
        expect(map.iceThickness[i]!).toBeLessThan(4000);
      } else expect(map.iceThickness[i]).toBe(0);
    }
  });

  it('only removes rock, except for end moraines', () => {
    for (let i = 0; i < map.count; i++) {
      expect(map.glacialErosion[i]!).toBeLessThanOrEqual(p.glacialMaxCarveM + 1e-3);
      expect(map.glacialErosion[i]!).toBeGreaterThanOrEqual(-p.moraineHeightM - 1e-3);
    }
  });

  it('has no ice and no carving in a world without an ice age', () => {
    const none = valleyToSea();
    applyHydrology(none, p);
    const r = applyGlaciation(none, { ...p, iceAgeDurationKyr: 0 });
    expect(r.glaciatedTiles).toBe(0);
    expect(Math.max(...none.iceFlux, ...none.iceThickness, ...none.glacialErosion)).toBe(0);
  });

  it('covers more land and carves deeper with a colder, longer ice age', () => {
    const run = (cooling: number, kyr: number) => {
      const m = valleyToSea();
      applyHydrology(m, p);
      const r = applyGlaciation(m, { ...p, iceAgeCoolingC: cooling, iceAgeDurationKyr: kyr });
      return { tiles: r.glaciatedTiles, carved: m.glacialErosion.reduce((a, b) => a + Math.max(0, b), 0) };
    };
    const mild = run(6, 100);
    expect(run(10, 100).tiles).toBeGreaterThan(mild.tiles);
    expect(run(6, 300).carved).toBeGreaterThan(mild.carved);
  });

  it('leaves low ground with no ice above it alone', () => {
    const low = new HexMap(6);
    low.ground.fill(200);
    for (let i = 0; i < low.count; i++) if (low.isEdge(i)) low.ground[i] = -100;
    applyHydrology(low, p);
    const r = applyGlaciation(low, p);
    expect(r.glaciatedTiles).toBe(0);
    expect(Math.max(...low.glacialErosion)).toBe(0);
  });

  it('gathers more ice on the side facing the wind', () => {
    // A round island, the same in every direction, with the wind from the west.
    const lean = (perDoubling: number) => {
      const island = new HexMap(40);
      for (let i = 0; i < island.count; i++) {
        const { x, y } = hexToPixel(island.q[i]!, island.r[i]!, 1 / Math.sqrt(3));
        island.ground[i] = 1800 - 60 * Math.hypot(x, y);
      }
      const q = { ...TEST_PARAMS, tileSizeKm: 2, windFromDeg: 270, northCoolingPer100Km: 0, iceAgeCoolingC: 10, iceSnowlinePerDoublingM: perDoubling };
      applyHydrology(island, q);
      applyGlaciation(island, q);
      let west = 0;
      let east = 0;
      for (let i = 0; i < island.count; i++) {
        const { x } = hexToPixel(island.q[i]!, island.r[i]!, 1);
        if (island.iceFlux[i]! <= 0 || Math.abs(x) < 0.1) continue;
        if (x < 0) west++;
        else east++;
      }
      return west / east;
    };
    expect(lean(0)).toBeCloseTo(1, 1);
    expect(lean(300)).toBeGreaterThan(1.1);
  });

  it('gives an ice cap on a flat plateau the Nye profile, H = √(2τx/ρg)', () => {
    const cap = new HexMap(12);
    cap.ground.fill(2500);
    applyHydrology(cap, p);
    // No erosion, so the bed stays flat.
    applyGlaciation(cap, { ...p, glacialErosionM: 0 });
    // Twelve 10 km steps in from the edge, plus the half tile the margin starts with.
    const x = 12.5 * 10_000;
    const nye = Math.sqrt((2 * 100e3 * x) / (917 * 9.81));
    const centre = cap.indexOf(0, 0);
    expect(cap.iceThickness[centre]!).toBeGreaterThan(0.9 * nye);
    expect(cap.iceThickness[centre]!).toBeLessThan(1.1 * nye);
    const edge = cap.iceThickness[cap.indexOf(12, 0)]!;
    expect(edge).toBeLessThan(cap.iceThickness[centre]! / 3);
  });
});

describe('ice age at coarse tiles', () => {
  it('is modelled on tiles of at most 2 km', () => {
    expect(iceAgeSubdivision(137, 2)).toBe(1);
    expect(iceAgeSubdivision(27, 10)).toBe(5);
    expect(iceAgeSubdivision(55, 5)).toBe(3);
    // Huge worlds are capped.
    expect(iceAgeSubdivision(150, 20)).toBe(2);
  });

  it('carves, glaciates and makes soils alike at 5 km and 1 km', () => {
    const summary = (tilesAcross: number, tileSizeKm: number) => {
      const { map, stats } = generateMap({ ...TEST_PARAMS, ...MILD_ICE_AGE, tilesAcross, tileSizeKm });
      const area = (Math.sqrt(3) / 2) * tileSizeKm * tileSizeKm;
      let land = 0;
      let iced = 0;
      let carved = 0;
      let fertility = 0;
      const soils = new Array<number>(11).fill(0);
      for (let i = 0; i < map.count; i++) {
        if (map.waterBody[i] !== DRY) continue;
        land++;
        soils[map.soil[i]!]++;
        fertility += soilFertility(map, i);
        if (map.iceFlux[i]! > 0) {
          iced++;
          carved += Math.max(0, map.glacialErosion[i]!);
        }
      }
      return {
        landKm2: land * area,
        iced: iced / land,
        carvedM: carved / iced,
        fjordKm2: stats.fjordTiles * area,
        fertility: fertility / land,
        soils: soils.map((s) => s / land),
      };
    };
    const coarse = summary(55, 5);
    const fine = summary(275, 1);
    expect(coarse.landKm2 / fine.landKm2).toBeCloseTo(1, 1);
    // 1 km tiles also have the small hills 5 km tiles can't show, which shift the ice a little.
    expect(Math.abs(coarse.iced - fine.iced)).toBeLessThan(0.07);
    expect(coarse.carvedM / fine.carvedM).toBeGreaterThan(0.8);
    expect(coarse.carvedM / fine.carvedM).toBeLessThan(1.35);
    // Fjords are small in this world (a few 5 km tiles), so only roughly alike.
    expect(Math.abs(coarse.fjordKm2 - fine.fjordKm2)).toBeLessThan(50);
    expect(Math.abs(coarse.fertility - fine.fertility)).toBeLessThan(0.05);
    for (const s of [Soil.ROCK, Soil.TILL, Soil.PEAT, Soil.LAKE_CLAY, Soil.RESIDUAL]) {
      expect(Math.abs(coarse.soils[s]! - fine.soils[s]!)).toBeLessThan(0.1);
    }
  }, 30000);
});
