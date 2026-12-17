import { BufferImageSource, type Graphics, Sprite, Texture } from 'pixi.js';
import { FineKind, type FineTerrain } from '../core/gen/fineTerrain';
import { lakeColor, landColor, lerpColor, shade, waterColor } from './palette';
import { MIN_RIVER_ALPHA, MIN_STREAM_FLOW, RIVER_COLOR, riverStroke } from './rivers';
import { lightFromGradient } from './shading';

/** Peat bog: olive brown, over the altitude tint. */
const BOG_COLOR = 0x6e6a3e;
/** Seasonal ponds: lake water faded towards mud. */
const MUD_COLOR = 0x9a8f72;

/**
 * The fine heightmap as one image: relief colours, water by depth, hill-shaded
 * per cell. Off-map cells are transparent.
 */
export function fineReliefSprite(f: FineTerrain, shading: boolean): Sprite {
  const { width: W, height: H, ground, level, kind } = f;
  const data = new Uint8Array(W * H * 4);
  const surface = (c: number) => (isWater(kind[c]!) ? level[c]! : ground[c]!);
  const metres = f.cellKm * 1000;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = y * W + x;
      const k = kind[c]!;
      if (k === FineKind.OFF) continue;
      let color: number;
      if (k === FineKind.SEA) color = waterColor(level[c]! - ground[c]!);
      else if (k === FineKind.LAKE || k === FineKind.POND) color = lakeColor(level[c]! - ground[c]!);
      else if (k === FineKind.SEASONAL) color = lerpColor(lakeColor(level[c]! - ground[c]!), MUD_COLOR, 0.4);
      else {
        color = landColor(ground[c]!);
        if (k === FineKind.BOG) color = lerpColor(color, BOG_COLOR, 0.6);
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

function isWater(k: number): boolean {
  return k === FineKind.SEA || k === FineKind.LAKE || k === FineKind.POND || k === FineKind.SEASONAL;
}

/** A new stroke starts where the flow has grown by this factor, so width grows downstream. */
const WIDEN = 1.3;
/** Tributaries shorter than this (cells) are left out. */
const MIN_STUB_POINTS = 4;

interface Piece {
  pts: number[];
  flow: number;
}

/**
 * Streams and rivers traced down the fine drainage: from every cell with
 * enough flow, along the cells it drains to, until the water reaches a lake or
 * the sea or joins a stream already traced. Lines are smoothed (the grid only
 * knows eight directions) and drawn like the tile rivers. The cut channels of
 * the major rivers carry at least the tile model's flow.
 */
export class FineRivers {
  private pieces: Piece[] = [];
  private drawnScale = 0;

  constructor(f: FineTerrain) {
    const { width: W, kind, receiver, flow, channelFlow } = f;
    const n = kind.length;
    const shown = (c: number) => (kind[c] === FineKind.LAND || kind[c] === FineKind.BOG) && show(c) >= MIN_STREAM_FLOW;
    const show = (c: number) => Math.max(flow[c]!, channelFlow[c]!);
    const hasUp = new Uint8Array(n);
    for (let c = 0; c < n; c++) {
      if (!shown(c)) continue;
      const r = receiver[c]!;
      if (r >= 0) hasUp[r] = 1;
    }
    const done = new Uint8Array(n);
    const at = (c: number): [number, number] => {
      const x = c % W;
      return [f.x0 + x * f.cellKm, f.y0 + ((c - x) / W) * f.cellKm];
    };
    for (let s = 0; s < n; s++) {
      if (!shown(s) || hasUp[s]) continue;
      const pts: number[] = [];
      const flows: number[] = [];
      let c = s;
      for (;;) {
        const [x, y] = at(c);
        pts.push(x, y);
        flows.push(show(c));
        if (done[c] || !shown(c)) break;
        done[c] = 1;
        const r = receiver[c]!;
        if (r < 0) break;
        c = r;
      }
      // Skip stubs: hillside cells that only just gather enough water beside a bigger stream.
      if (flows.length < MIN_STUB_POINTS && done[c] && c !== s) continue;
      if (flows.length < 2) continue;
      const sm = chaikin(average(average({ pts, flows })));
      // One stroke per stretch of similar width (overlapping strokes of faint streams would show beads).
      let k0 = 0;
      for (let k = 1; k < sm.flows.length; k++) {
        if (k === sm.flows.length - 1 || sm.flows[k]! > sm.flows[k0]! * WIDEN) {
          this.pieces.push({ pts: sm.pts.slice(2 * k0, 2 * (k + 1)), flow: sm.flows[k]! });
          k0 = k;
        }
      }
    }
    this.pieces.sort((a, b) => a.flow - b.flow);
  }

  get count(): number {
    return this.pieces.length;
  }

  /** Restroke for this zoom (screen px per km), unless it hardly changed. */
  draw(g: Graphics, scale: number): void {
    if (this.drawnScale > 0 && Math.abs(Math.log(scale / this.drawnScale)) < 0.04) return;
    this.drawnScale = scale;
    g.clear();
    for (const p of this.pieces) {
      const { width, alpha } = riverStroke(p.flow, scale, MIN_STREAM_FLOW);
      if (alpha < MIN_RIVER_ALPHA) continue;
      g.moveTo(p.pts[0]!, p.pts[1]!);
      for (let k = 2; k < p.pts.length; k += 2) g.lineTo(p.pts[k]!, p.pts[k + 1]!);
      g.stroke({ width, color: RIVER_COLOR, alpha, cap: 'round', join: 'round' });
    }
  }
}

/** Moving average over five points (fewer near the ends), keeping the ends: takes out the grid's stair-steps. */
function average(l: { pts: number[]; flows: number[] }): { pts: number[]; flows: number[] } {
  const { pts, flows } = l;
  const m = flows.length;
  const out = pts.slice();
  for (let k = 1; k < m - 1; k++) {
    const r = Math.min(2, k, m - 1 - k);
    let x = 0;
    let y = 0;
    for (let j = k - r; j <= k + r; j++) {
      x += pts[2 * j]!;
      y += pts[2 * j + 1]!;
    }
    out[2 * k] = x / (2 * r + 1);
    out[2 * k + 1] = y / (2 * r + 1);
  }
  return { pts: out, flows };
}

/** One round of Chaikin corner cutting, keeping the ends. */
function chaikin(l: { pts: number[]; flows: number[] }): { pts: number[]; flows: number[] } {
  const { pts, flows } = l;
  const m = flows.length;
  if (m < 3) return l;
  const out: number[] = [pts[0]!, pts[1]!];
  const of: number[] = [flows[0]!];
  for (let k = 0; k < m - 1; k++) {
    const ax = pts[2 * k]!;
    const ay = pts[2 * k + 1]!;
    const bx = pts[2 * k + 2]!;
    const by = pts[2 * k + 3]!;
    if (k > 0) {
      out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by);
      of.push(flows[k]!);
    }
    if (k < m - 2) {
      out.push(0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
      of.push(flows[k + 1]!);
    }
  }
  out.push(pts[2 * m - 2]!, pts[2 * m - 1]!);
  of.push(flows[m - 1]!);
  return { pts: out, flows: of };
}
