import { createNoise2D } from 'simplex-noise';
import type { Rng } from './rng';

export type Noise2D = (x: number, y: number) => number;

export interface FractalOptions {
  octaves?: number;
  /** Frequency multiplier per octave. */
  lacunarity?: number;
  /** Amplitude multiplier per octave. */
  gain?: number;
}

/** Fractal (fBm) simplex noise, normalised to roughly [-1, 1]. Seeded by `rng`. */
export function makeFbm(rng: Rng, opts: FractalOptions = {}): Noise2D {
  const { octaves = 4, lacunarity = 2, gain = 0.5 } = opts;
  const noise = createNoise2D(rng.next);
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= gain) norm += a;
  return (x, y) => {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * noise(x * freq, y * freq);
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / norm;
  };
}

/** Ridged multifractal noise in [0, 1]: sharp crests, good for mountain ranges. */
export function makeRidged(rng: Rng, opts: FractalOptions = {}): Noise2D {
  const { octaves = 4, lacunarity = 2, gain = 0.5 } = opts;
  const noise = createNoise2D(rng.next);
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= gain) norm += a;
  return (x, y) => {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    for (let o = 0; o < octaves; o++) {
      const n = 1 - Math.abs(noise(x * freq, y * freq));
      sum += amp * n * n;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / norm;
  };
}
