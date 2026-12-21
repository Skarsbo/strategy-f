/** Small numeric helpers shared across the code. */

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** 0 below a, 1 above b, a smooth S-curve between (b may be below a for a falling curve). */
export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

export const SECONDS_PER_YEAR = 365.25 * 86400;
