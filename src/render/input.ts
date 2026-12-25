import type { Camera } from './camera';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface InputCallbacks {
  /** Mouse moved to a screen position, or left the canvas (null). */
  onHover(screen: ScreenPoint | null): void;
  /** A short touch without movement: inspect what is under it. */
  onTap(screen: ScreenPoint): void;
  /** A left click with the mouse. */
  onClick(screen: ScreenPoint): void;
  /** The view changed (pan or zoom). */
  onViewChange(): void;
}

/** A touch that moves further than this (px) is a drag, not a tap. */
const TAP_SLOP = 10;
/** A touch held longer than this (ms) is not a tap. */
const TAP_MAX_MS = 350;
/** Two taps this close in time (ms) and space (px) are a double tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 30;

/**
 * Map navigation.
 *
 * Mouse: hold the middle button and drag to pan, wheel to zoom toward the cursor, left click to choose a tile.
 * Touch: one finger drags to pan, two fingers pinch to zoom (and pan with their
 * midpoint), tap to inspect a tile, double-tap to zoom in.
 */
export function attachNavigation(el: HTMLElement, camera: Camera, cb: InputCallbacks): () => void {
  const local = (e: { clientX: number; clientY: number }): ScreenPoint => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // ---- Mouse -------------------------------------------------------------
  let mousePanning = false;
  let lastMouse: ScreenPoint = { x: 0, y: 0 };

  // ---- Touch (and pen) -----------------------------------------------------
  /** Current position of every finger on the screen. */
  const touches = new Map<number, ScreenPoint>();
  let tap: { id: number; start: ScreenPoint; time: number } | null = null;
  /**
   * A single tap waits out the double-tap window before it counts, so a double
   * tap doesn't also inspect. While it waits, a second tap nearby is a double tap.
   */
  let pendingTap: { at: ScreenPoint; timer: ReturnType<typeof setTimeout> } | null = null;

  const pinch = () => {
    const [a, b] = [...touches.values()];
    return {
      mid: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 },
      dist: Math.hypot(a!.x - b!.x, a!.y - b!.y),
    };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      if (e.button !== 1) return;
      e.preventDefault();
      mousePanning = true;
      lastMouse = local(e);
      el.setPointerCapture(e.pointerId);
      el.style.cursor = 'grabbing';
      return;
    }
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const p = local(e);
    touches.set(e.pointerId, p);
    // Only a lone finger can become a tap.
    tap = touches.size === 1 ? { id: e.pointerId, start: p, time: e.timeStamp } : null;
  };

  const onPointerMove = (e: PointerEvent) => {
    const p = local(e);
    if (e.pointerType === 'mouse') {
      if (mousePanning) {
        camera.panBy(p.x - lastMouse.x, p.y - lastMouse.y);
        lastMouse = p;
        cb.onViewChange();
      }
      cb.onHover(p);
      return;
    }

    const prev = touches.get(e.pointerId);
    if (!prev) return;
    if (tap && Math.hypot(p.x - tap.start.x, p.y - tap.start.y) > TAP_SLOP) tap = null;
    if (touches.size === 1) {
      if (tap) return; // don't nudge the map until it's clearly a drag
      touches.set(e.pointerId, p);
      camera.panBy(p.x - prev.x, p.y - prev.y);
      cb.onViewChange();
    } else if (touches.size === 2) {
      const before = pinch();
      touches.set(e.pointerId, p);
      const after = pinch();
      if (before.dist > 0) camera.zoomAt(before.mid.x, before.mid.y, after.dist / before.dist);
      camera.panBy(after.mid.x - before.mid.x, after.mid.y - before.mid.y);
      cb.onViewChange();
    } else {
      touches.set(e.pointerId, p);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      if (!mousePanning || e.button !== 1) return;
      mousePanning = false;
      el.releasePointerCapture(e.pointerId);
      el.style.cursor = '';
      return;
    }
    if (!touches.delete(e.pointerId)) return;
    if (e.type === 'pointerup' && tap?.id === e.pointerId && e.timeStamp - tap.time <= TAP_MAX_MS) {
      const p = tap.start;
      if (pendingTap && Math.hypot(p.x - pendingTap.at.x, p.y - pendingTap.at.y) <= DOUBLE_TAP_SLOP) {
        clearTimeout(pendingTap.timer);
        pendingTap = null;
        camera.zoomAt(p.x, p.y, 2);
        cb.onViewChange();
      } else {
        if (pendingTap) clearTimeout(pendingTap.timer);
        const timer = setTimeout(() => {
          pendingTap = null;
          cb.onTap(p);
        }, DOUBLE_TAP_MS);
        pendingTap = { at: p, timer };
      }
    }
    tap = null;
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // Normalise line/page deltas to pixels so mice and touchpads feel similar.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const p = local(e);
    camera.zoomAt(p.x, p.y, Math.exp(-e.deltaY * unit * 0.0015));
    cb.onViewChange();
    cb.onHover(p);
  };

  // Stop browsers starting middle-click autoscroll or pasting (Linux primary selection).
  const onMouseDown = (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  };
  const onAuxClick = (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  };
  const onLeave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') cb.onHover(null);
  };
  // Long-press menus would interrupt gestures.
  const onContextMenu = (e: Event) => e.preventDefault();

  const onClick = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') cb.onClick(local(e));
  };

  const listeners: [string, EventListener, AddEventListenerOptions?][] = [
    ['pointerdown', onPointerDown as EventListener],
    ['pointermove', onPointerMove as EventListener],
    ['pointerup', onPointerUp as EventListener],
    ['pointercancel', onPointerUp as EventListener],
    ['wheel', onWheel as EventListener, { passive: false }],
    ['mousedown', onMouseDown as EventListener],
    ['auxclick', onAuxClick as EventListener],
    ['pointerleave', onLeave as EventListener],
    ['contextmenu', onContextMenu],
    ['click', onClick as EventListener],
  ];
  for (const [type, fn, opts] of listeners) el.addEventListener(type, fn, opts);
  return () => {
    if (pendingTap) clearTimeout(pendingTap.timer);
    for (const [type, fn] of listeners) el.removeEventListener(type, fn);
  };
}
