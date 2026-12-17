import type { MarkRect } from '../../../vendor/photoModel.api';

/**
 * OC-10a part 12: the arithmetic of a mark, pure. A mark is sent as shares of the image (`{ x, y, w, h }`, 0 to 1), and
 * the API cuts the stored photo or the render with it, so the shares must be of the picture itself, not of the box it
 * is drawn in:
 *
 *   - `object-fit` letterboxes (`contain`) or crops (`cover`) the picture inside its element: `contentBox` says where
 *     the picture's own rectangle lies in the element, in the element's CSS pixels;
 *   - a pointer gives client coordinates (CSS pixels of the viewport) and `getBoundingClientRect` gives the element's
 *     box in the same space, so scrolling, of the page or of a scrolled parent, moves both alike and cancels out. Page
 *     coordinates (`pageX`) would not: they include the scroll and the box does not;
 *   - a rotated (or scaled) element: the bounding box is the rotated outline's, so the point is turned back about the
 *     box's centre and scaled by the layout size (`localPoint`);
 *   - the device pixel ratio appears nowhere: CSS pixels in, shares out. A 3× phone and a 1× screen give the same rect.
 */

export interface Size {
  width: number;
  height: number;
}
/** A rectangle in an element's own (unrotated) CSS pixels. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export type Fit = 'contain' | 'cover' | 'fill';
export interface Point {
  x: number;
  y: number;
}
/** What the DOM says about the element a pointer is on. */
export interface ElementFrame {
  /** `getBoundingClientRect()`: client coordinates of the (possibly rotated) outline. */
  rect: { left: number; top: number; width: number; height: number };
  /** `offsetWidth` / `offsetHeight`: the element's own size before any transform. */
  layout: Size;
  /** The element's rotation in degrees (`rotationOf` of its computed transform); 0 for none. */
  rotationDeg?: number;
}

/** The smallest side a mark may have, as a share (the API refuses less than 0.01). */
export const MARK_MIN_SHARE = 0.01;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Where the picture of natural size `natural` is drawn inside an element of size `element` with `object-fit: fit` (centred). */
export function contentBox(element: Size, natural: Size, fit: Fit = 'contain'): Box {
  if (fit === 'fill' || natural.width <= 0 || natural.height <= 0 || element.width <= 0 || element.height <= 0) {
    return { left: 0, top: 0, width: element.width, height: element.height };
  }
  const scaleX = element.width / natural.width;
  const scaleY = element.height / natural.height;
  const scale = fit === 'contain' ? Math.min(scaleX, scaleY) : Math.max(scaleX, scaleY);
  const width = natural.width * scale;
  const height = natural.height * scale;
  return { left: (element.width - width) / 2, top: (element.height - height) / 2, width, height };
}

/** A client point in the element's own CSS pixels, its rotation and scale (about its centre) undone. */
export function localPoint(client: Point, frame: ElementFrame): Point {
  const theta = ((frame.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const { width: w, height: h } = frame.layout;
  // The rotated outline's width is |w cos| + |h sin| times the scale.
  const outline = Math.abs(w * cos) + Math.abs(h * sin);
  const scale = outline > 0 ? frame.rect.width / outline : 1;
  const dx = (client.x - (frame.rect.left + frame.rect.width / 2)) / (scale || 1);
  const dy = (client.y - (frame.rect.top + frame.rect.height / 2)) / (scale || 1);
  // Turn back by -theta.
  return { x: dx * cos + dy * sin + w / 2, y: -dx * sin + dy * cos + h / 2 };
}

/** A local point as shares of the picture's box, clamped to the picture. */
export function shareOf(local: Point, box: Box): Point {
  if (box.width <= 0 || box.height <= 0) return { x: 0, y: 0 };
  return { x: clamp01((local.x - box.left) / box.width), y: clamp01((local.y - box.top) / box.height) };
}

/** Client point → shares of the picture shown in the element (`object-fit` and rotation accounted for). */
export function clientToShare(client: Point, frame: ElementFrame, natural: Size, fit: Fit = 'contain'): Point {
  return shareOf(localPoint(client, frame), contentBox(frame.layout, natural, fit));
}

/**
 * Review major 4: a drag counts as a mark only when it covers at least this many CSS pixels on each side, so a swipe or a
 * tap over the picture never replaces the mark (device pixels never enter: the client coordinates are CSS pixels).
 */
export const MARK_MIN_DRAG_PX = 24;
export const dragLongEnough = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) >= MARK_MIN_DRAG_PX && Math.abs(a.y - b.y) >= MARK_MIN_DRAG_PX;

/** The rectangle between two share points, in any drag direction; null when a side is under the minimum (a tap, a line). */
export function rectBetween(a: Point, b: Point): MarkRect | null {
  const x = clamp01(Math.min(a.x, b.x));
  const y = clamp01(Math.min(a.y, b.y));
  const w = clamp01(Math.max(a.x, b.x)) - x;
  const h = clamp01(Math.max(a.y, b.y)) - y;
  if (w < MARK_MIN_SHARE || h < MARK_MIN_SHARE) return null;
  return { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
}

/** Where a mark is drawn on the element, as percentages of the element (the picture's box may be letterboxed in it). */
export function rectOnElement(rect: MarkRect, box: Box, element: Size): { left: string; top: string; width: string; height: string } {
  const pct = (value: number, of: number) => `${of > 0 ? round4((value / of) * 100) : 0}%`;
  return {
    left: pct(box.left + rect.x * box.width, element.width),
    top: pct(box.top + rect.y * box.height, element.height),
    width: pct(rect.w * box.width, element.width),
    height: pct(rect.h * box.height, element.height),
  };
}

/** The rotation in degrees of a computed `transform` (`none`, `matrix(a, b, c, d, e, f)` or `matrix3d(…)`). */
export function rotationOf(transform: string | null | undefined): number {
  const match = transform ? /^matrix(3d)?\(([^)]+)\)$/.exec(transform.trim()) : null;
  if (!match) return 0;
  // In both forms the first two values are cos and sin of the turn about the z axis (times the scale).
  const [a, b] = match[2]!.split(',').map(Number);
  if (a === undefined || b === undefined) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return round4((Math.atan2(b, a) * 180) / Math.PI);
}

// ── Without a pointer ──────────────────────────────────────────────────────────────────────────────────────────────

/** The nine cells of a 3 × 3 grid, left to right, top to bottom: a mark made with a key, or a tap. */
export function presetRect(cell: number): MarkRect {
  const index = Math.min(8, Math.max(0, Math.trunc(cell)));
  const third = round4(1 / 3);
  return { x: round4((index % 3) / 3), y: round4(Math.floor(index / 3) / 3), w: third, h: third };
}

/** One step of a key: a twentieth of the picture. */
export const NUDGE_STEP = 0.05;

/**
 * An arrow key on a mark: it moves (or, with `resize`, grows to the right and down and shrinks back), always inside the
 * picture and never under the minimum. Null for a key that does nothing.
 */
export function nudgeRect(rect: MarkRect, key: string, { resize = false, step = NUDGE_STEP }: { resize?: boolean; step?: number } = {}): MarkRect | null {
  const dx = key === 'ArrowRight' ? step : key === 'ArrowLeft' ? -step : 0;
  const dy = key === 'ArrowDown' ? step : key === 'ArrowUp' ? -step : 0;
  if (dx === 0 && dy === 0) return null;
  if (resize) {
    const w = Math.min(1 - rect.x, Math.max(MARK_MIN_SHARE, rect.w + dx));
    const h = Math.min(1 - rect.y, Math.max(MARK_MIN_SHARE, rect.h + dy));
    return { x: rect.x, y: rect.y, w: round4(w), h: round4(h) };
  }
  const x = Math.min(1 - rect.w, Math.max(0, rect.x + dx));
  const y = Math.min(1 - rect.h, Math.max(0, rect.y + dy));
  return { x: round4(x), y: round4(y), w: rect.w, h: rect.h };
}
