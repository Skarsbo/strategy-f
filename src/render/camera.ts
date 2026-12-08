import type { Container } from 'pixi.js';
import type { Bounds } from './mapView';

/**
 * Pan/zoom camera: positions and scales a world container on screen.
 * Scale = screen pixels per world unit (km).
 */
export class Camera {
  private bounds: Bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private minScale = 0.1;
  private maxScale = 10;
  private viewW = 1;
  private viewH = 1;

  constructor(
    private readonly world: Container,
    /** World units per tile; used to cap zoom-in at a sensible tile size on screen. */
    private tileWidth = 10,
  ) {}

  get scale(): number {
    return this.world.scale.x;
  }

  setBounds(bounds: Bounds, tileWidth: number): void {
    this.bounds = bounds;
    this.tileWidth = tileWidth;
    this.updateLimits();
  }

  /** Call when the screen size changes. Keeps the same world point centred. */
  resize(width: number, height: number): void {
    const c = this.screenToWorld(this.viewW / 2, this.viewH / 2);
    this.viewW = width;
    this.viewH = height;
    this.updateLimits();
    this.setScale(this.scale);
    this.centerOn(c.x, c.y);
  }

  /** Zoom out to show the whole map. */
  fit(): void {
    const b = this.bounds;
    this.setScale(this.fitScale() * 0.95);
    this.centerOn((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
  }

  centerOn(x: number, y: number): void {
    this.world.position.set(this.viewW / 2 - x * this.scale, this.viewH / 2 - y * this.scale);
    this.clamp();
  }

  panBy(dx: number, dy: number): void {
    this.world.position.set(this.world.x + dx, this.world.y + dy);
    this.clamp();
  }

  /** Zoom by `factor`, keeping the world point under screen (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.screenToWorld(sx, sy);
    this.setScale(this.scale * factor);
    this.world.position.set(sx - before.x * this.scale, sy - before.y * this.scale);
    this.clamp();
  }

  screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.world.x) / this.scale, y: (sy - this.world.y) / this.scale };
  }

  private setScale(s: number): void {
    const clamped = Math.min(this.maxScale, Math.max(this.minScale, s));
    this.world.scale.set(clamped);
  }

  private fitScale(): number {
    const b = this.bounds;
    const w = Math.max(1e-6, b.maxX - b.minX);
    const h = Math.max(1e-6, b.maxY - b.minY);
    return Math.min(this.viewW / w, this.viewH / h);
  }

  private updateLimits(): void {
    // Zoom out to a bit smaller than the whole map; zoom in until a tile is ~240 px wide.
    this.minScale = this.fitScale() * 0.5;
    this.maxScale = Math.max(this.minScale, 240 / this.tileWidth);
  }

  /** Keep the screen centre over the map so it can't be panned out of sight. */
  private clamp(): void {
    const b = this.bounds;
    const c = this.screenToWorld(this.viewW / 2, this.viewH / 2);
    const cx = Math.min(b.maxX, Math.max(b.minX, c.x));
    const cy = Math.min(b.maxY, Math.max(b.minY, c.y));
    if (cx !== c.x || cy !== c.y) {
      this.world.position.set(this.viewW / 2 - cx * this.scale, this.viewH / 2 - cy * this.scale);
    }
  }
}
