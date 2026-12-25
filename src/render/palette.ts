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
  [0, 0x24466a],
  [100, 0x1f3f62],
  [1000, 0x1c3a5c],
  [4000, 0x193657],
];

/** Lakes: fresh water, a little greener than the sea. Keyed by depth (m). */
const LAKE: readonly Stop[] = [
  [0, 0x284d68],
  [200, 0x21435f],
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

/** Natural colours, as seen from the air in summer. Indexed by Biome. */
export const BIOME_COLORS: readonly number[] = [
  0x000000, // water (unused)
  0xe9eef2, // snow and ice
  0x8f8a84, // alpine rock
  0x8c8a66, // alpine tundra
  0x7d7a56, // heath
  0x6f7552, // bog
  0x3f5b3d, // boreal forest
  0x4b6640, // pine forest
  0x52733f, // mixed forest
  0x5d8343, // deciduous forest
  0x8fa05c, // grassland
  0xaea56c, // steppe
  0x6a8a48, // birch forest
];

/** Soil classes. Indexed by Soil. */
export const SOIL_COLORS: readonly number[] = [
  0x000000, // none
  0x8d8b88, // rock
  0xa08a5c, // till
  0xc7b07a, // moraine gravel
  0xdcc98e, // outwash sand
  0x7d5a3c, // lake clay
  0x5f4a35, // alluvium
  0x3d3a2c, // peat
  0x9c7a55, // weathered soil
  0x6f6a5a, // marine clay
  0xe8dcae, // old beach sand
];

/** Bedrock types, in the spirit of geological maps. Indexed by Rock. */
export const ROCK_COLORS: readonly number[] = [
  0xd6a49a, // gneiss
  0xd8607a, // granite
  0xa68fc8, // mica schist
  0x5f9e6e, // greenstone
  0x2f6b6e, // soapstone
  0xe2c47c, // sandstone
  0x8f949c, // shale
  0x8fc0dc, // limestone
  0xeeeedd, // chalk
  0x55505e, // basalt
];

const TEMPERATURE: readonly Stop[] = [
  [-10, 0x4b4fa8],
  [-4, 0x7c9bd6],
  [0, 0xc9dcec],
  [4, 0xe9e3bf],
  [8, 0xeeb56a],
  [12, 0xd56a3a],
];

const RAIN: readonly Stop[] = [
  [0, 0xb9925a],
  [400, 0xd8c88f],
  [800, 0x9cc48a],
  [1500, 0x4ea39a],
  [2500, 0x2f6fa8],
  [4000, 0x2b3f8a],
];

/** Mean annual temperature (°C). */
export function temperatureColor(c: number): number {
  return sample(TEMPERATURE, c);
}

/** Sunlight relative to level ground: shady slopes blue, sunny ones orange. */
const SUN: readonly Stop[] = [
  [0.4, 0x2f4f8f],
  [0.8, 0x7f9fcf],
  [0.95, 0xcfd6dc],
  [1, 0xe4e1d6],
  [1.05, 0xead9a8],
  [1.2, 0xe6a65a],
  [1.6, 0xc8562c],
];

/** Wildlife density relative to the species' best habitat (0–1). */
const ABUNDANCE: readonly Stop[] = [
  [0, 0xf1e4a6],
  [0.2, 0xeaaa45],
  [0.5, 0xcf5a2a],
  [1, 0x7d1c1c],
];

/** Travel speed, 0 (hardly passable) to 1 (as good as it gets by that means). */
const SPEED: readonly Stop[] = [
  [0, 0x6e1423],
  [0.2, 0xc8452f],
  [0.4, 0xeaa04a],
  [0.6, 0xf0e08a],
  [0.8, 0x86c06a],
  [1, 0x2c8a57],
];

export function speedColor(relative: number): number {
  return sample(SPEED, relative);
}

/** How far one gets: tiles reached within this many days, nearest first. */
export const REACH_BANDS: readonly { days: number; label: string; color: number }[] = [
  { days: 0.5, label: '½ day', color: 0xfff3a3 },
  { days: 1, label: '1 day', color: 0xfdbf4f },
  { days: 2, label: '2 days', color: 0xf27d3d },
  { days: 3, label: '3', color: 0xd13f55 },
  { days: 4, label: '4', color: 0x9c2c7c },
  { days: 5, label: '5', color: 0x64328f },
  { days: 7, label: '7', color: 0x383a8a },
];

export function reachColor(days: number): number | null {
  for (const b of REACH_BANDS) if (days <= b.days) return b.color;
  return null;
}

export function abundanceColor(relative: number): number {
  return sample(ABUNDANCE, relative);
}

export function sunColor(relative: number): number {
  return sample(SUN, relative);
}

/** Precipitation (mm/yr). */
export function rainColor(mm: number): number {
  return sample(RAIN, mm);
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

/** Perceived brightness of a colour (0–255). */
export function luminance(color: number): number {
  return 0.2126 * ((color >> 16) & 0xff) + 0.7152 * ((color >> 8) & 0xff) + 0.0722 * (color & 0xff);
}

/** Land darker than this (luminance, 0–255) is brightened… */
const LIFT_BELOW = 95;
/** …up to what would be black, to this. Darker land stays darker, just less so. */
const LIFT_BLACK_TO = 40;

/** Brighten the darkest land (forest on slopes facing away from the sun) so rivers and the grid show on it. */
export function liftDark(color: number): number {
  const l = luminance(color);
  if (l >= LIFT_BELOW || l <= 0) return color;
  return shade(color, (LIFT_BLACK_TO + (l * (LIFT_BELOW - LIFT_BLACK_TO)) / LIFT_BELOW) / l);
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

export function lerpColor(a: number, b: number, t: number): number {
  const ch = (shift: number) => {
    const x = (a >> shift) & 0xff;
    const y = (b >> shift) & 0xff;
    return Math.round(x + (y - x) * t) << shift;
  };
  return ch(16) | ch(8) | ch(0);
}
