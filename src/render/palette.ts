/**
 * Map colours. Land is coloured by altitude, water by depth. Base tones taken
 * from the tile sketch (tiles.svg): land #5c7153.
 */

type Stop = readonly [value: number, color: number];

const LAND: readonly Stop[] = [
  [0, 0x6e8a5e],
  [150, 0x5c7153],
  [500, 0x6f7550],
  [1000, 0x857652],
  [1600, 0x7d6a58],
  [2200, 0x8b8279],
  [2700, 0xb9b4ac],
  [3000, 0xeceae6],
];

/**
 * Keyed by water depth (m). A narrow range of saturated blues, so the sea reads
 * as one surface and stands apart from the greens and browns of the land.
 */
const WATER: readonly Stop[] = [
  [0, 0x2c5581],
  [100, 0x264d78],
  [1000, 0x224770],
  [4000, 0x1e426a],
];

/** Lakes: fresh water, a little greener than the sea. Keyed by depth (m). */
const LAKE: readonly Stop[] = [
  [0, 0x315e7f],
  [200, 0x285274],
];

/** Glacier ice at the glacial maximum, keyed by thickness (m): whiter when thin, bluer when thick. */
const ICE: readonly Stop[] = [
  [0, 0xdde7ef],
  [400, 0xd0dfeb],
  [1500, 0xbccfe2],
];

export function iceColor(thicknessM: number): number {
  return sample(ICE, thicknessM);
}

export function lakeColor(depthM: number): number {
  return sample(LAKE, depthM);
}

export function landColor(altitudeM: number): number {
  return sample(LAND, altitudeM);
}

export function waterColor(depthM: number): number {
  return sample(WATER, depthM);
}

/** Multiply an RGB colour's channels by `f` (f > 1 lightens), clamped. */
export function shade(color: number, f: number): number {
  const r = Math.min(255, Math.round(((color >> 16) & 0xff) * f));
  const g = Math.min(255, Math.round(((color >> 8) & 0xff) * f));
  const b = Math.min(255, Math.round((color & 0xff) * f));
  return (r << 16) | (g << 8) | b;
}

function sample(stops: readonly Stop[], v: number): number {
  if (v <= stops[0]![0]) return stops[0]![1];
  for (let i = 1; i < stops.length; i++) {
    const [v1, c1] = stops[i]!;
    if (v <= v1) {
      const [v0, c0] = stops[i - 1]!;
      return lerpColor(c0, c1, (v - v0) / (v1 - v0));
    }
  }
  return stops[stops.length - 1]![1];
}

function lerpColor(a: number, b: number, t: number): number {
  const ch = (shift: number) => {
    const x = (a >> shift) & 0xff;
    const y = (b >> shift) & 0xff;
    return Math.round(x + (y - x) * t) << shift;
  };
  return ch(16) | ch(8) | ch(0);
}
