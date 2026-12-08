import type { Camera } from './camera';

export interface InputCallbacks {
  /** Pointer moved to screen position (or left the canvas: null). */
  onHover(screen: { x: number; y: number } | null): void;
  /** The view changed (pan or zoom). */
  onViewChange(): void;
}

/**
 * Mouse navigation: hold the middle button and drag to pan, wheel to zoom
 * toward the cursor. Touch gestures can be added here later without changing
 * the camera.
 */
export function attachMouseNavigation(
  el: HTMLElement,
  camera: Camera,
  cb: InputCallbacks,
): () => void {
  let panning = false;
  let lastX = 0;
  let lastY = 0;

  const local = (e: MouseEvent) => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 1) return;
    e.preventDefault();
    panning = true;
    lastX = e.clientX;
    lastY = e.clientY;
    el.setPointerCapture(e.pointerId);
    el.style.cursor = 'grabbing';
  };

  const onPointerMove = (e: PointerEvent) => {
    if (panning) {
      camera.panBy(e.clientX - lastX, e.clientY - lastY);
      lastX = e.clientX;
      lastY = e.clientY;
      cb.onViewChange();
    }
    cb.onHover(local(e));
  };

  const endPan = (e: PointerEvent) => {
    if (!panning || e.button !== 1) return;
    panning = false;
    el.releasePointerCapture(e.pointerId);
    el.style.cursor = '';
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
  const onLeave = () => cb.onHover(null);

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerup', endPan);
  el.addEventListener('pointercancel', endPan);
  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('mousedown', onMouseDown);
  el.addEventListener('auxclick', onAuxClick);
  el.addEventListener('pointerleave', onLeave);

  return () => {
    el.removeEventListener('pointerdown', onPointerDown);
    el.removeEventListener('pointermove', onPointerMove);
    el.removeEventListener('pointerup', endPan);
    el.removeEventListener('pointercancel', endPan);
    el.removeEventListener('wheel', onWheel);
    el.removeEventListener('mousedown', onMouseDown);
    el.removeEventListener('auxclick', onAuxClick);
    el.removeEventListener('pointerleave', onLeave);
  };
}
