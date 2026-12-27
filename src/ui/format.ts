/** Number formatting for the HUD. */

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? word : many}`;
}

export function fmtIce(m3PerYear: number): string {
  const km3 = m3PerYear / 1e9;
  if (km3 >= 0.01) return `${km3 >= 1 ? km3.toFixed(1) : km3.toFixed(2)} km³/yr`;
  return `${Math.max(1, Math.round(m3PerYear / 1e6))} million m³/yr`;
}

export function fmtPct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

export function fmtM(m: number): string {
  return `${m < 0 ? '−' : ''}${Math.abs(Math.round(m)).toLocaleString()} m`;
}

export function fmtC(c: number): string {
  return `${c < 0 ? '−' : ''}${Math.abs(c).toFixed(0)} °C`;
}

export function fmtMm(mm: number): string {
  return `${(Math.round(mm / 10) * 10).toLocaleString()} mm/yr`;
}

export function fmtFlow(m3s: number): string {
  return `${m3s.toFixed(m3s < 10 ? 1 : 0)} m³/s`;
}

/** Depths of snow or soil: centimetres below a metre. */
export function fmtDepth(m: number): string {
  return m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(1)} m`;
}

/** A stretch of time: "25 min", "2.5 h", "14 h". */
export function fmtHours(h: number): string {
  if (h < 0.96) return `${Math.max(1, Math.round(h * 60))} min`;
  return `${h < 9.95 ? h.toFixed(1).replace('.0', '') : Math.round(h)} h`;
}

export function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
