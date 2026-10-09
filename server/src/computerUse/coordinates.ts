import type { Bounds } from './protocol.js';

function validBounds(b: Bounds): void {
  if (![b.x, b.y, b.w, b.h].every(Number.isFinite) || b.w <= 0 || b.h <= 0) throw new Error('Invalid observed screen bounds.');
}
export function assertPoint(point: { x: number; y: number }, viewport: Bounds): void {
  validBounds(viewport);
  if (![point.x, point.y].every(Number.isFinite) || point.x < viewport.x || point.y < viewport.y
    || point.x >= viewport.x + viewport.w || point.y >= viewport.y + viewport.h) throw new Error('Action coordinates are outside the observed screen.');
}
/** Screenshot resize/crop -> the capture's physical desktop or CSS viewport.
 * The capture bounds already account for DPI; do not multiply scale twice. */
export function imageToScreen(point: { x: number; y: number }, image: { width: number; height: number; bounds: Bounds }) {
  validBounds(image.bounds);
  assertPoint(point, { x: 0, y: 0, w: image.width, h: image.height });
  const mapped = { x: image.bounds.x + point.x / image.width * image.bounds.w,
    y: image.bounds.y + point.y / image.height * image.bounds.h };
  assertPoint(mapped, image.bounds); return mapped;
}
export function imageBoundsToScreen(rect: Bounds, image: { width: number; height: number; bounds: Bounds }): Bounds {
  validBounds(rect);
  const origin = imageToScreen(rect, image);
  if (rect.x + rect.w > image.width || rect.y + rect.h > image.height) throw new Error('Target bounds extend outside the screenshot.');
  return { ...origin, w: rect.w / image.width * image.bounds.w, h: rect.h / image.height * image.bounds.h };
}
export function cssToPhysical(point: { x: number; y: number }, viewportOrigin: { x: number; y: number }, scaleFactor: number) {
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0 || ![point.x, point.y, viewportOrigin.x, viewportOrigin.y].every(Number.isFinite)) throw new Error('Invalid DPI transform.');
  return { x: viewportOrigin.x + point.x * scaleFactor, y: viewportOrigin.y + point.y * scaleFactor };
}
