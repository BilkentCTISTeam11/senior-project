import { type Vec2 } from '@keyif/scene-schema';

/** The part of the sheet that is shown (PRO-V2-14 section 6, "View"): its top left corner and its width, in metres. The height follows the box. */
export interface View {
  x: number;
  z: number;
  width: number;
}
/** The box of the drawing, in CSS pixels. */
export interface SheetSize {
  w: number;
  h: number;
}

/** 12 x 9.6 m, as the drawing before it. */
export const FIRST_VIEW: View = { x: 0, z: 0, width: 12 };
export const MIN_VIEW_M = 1;
export const MAX_VIEW_M = 200;
/** One press on + or -. */
export const ZOOM_STEP = 1.4;
/** What stays free around an outline that was fitted and beside a corner that was brought in, in pixels: its dot and a label. */
const MARGIN_PX = 36;

const hasSize = (size: SheetSize) => size.w > 0 && size.h > 0;

/** Pixels per metre. */
export const scaleOf = (view: View, size: SheetSize) => size.w / view.width;
export const toPixels = (view: View, size: SheetSize, [x, z]: Vec2): Vec2 => [(x - view.x) * scaleOf(view, size), (z - view.z) * scaleOf(view, size)];
/** Null when the sheet has no size yet: then no pixel is a place. */
export function toMetres(view: View, size: SheetSize, [px, py]: Vec2): Vec2 | null {
  if (!hasSize(size) || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  return [view.x + px / scaleOf(view, size), view.z + py / scaleOf(view, size)];
}

/** `factor` over 1 comes nearer. The point `at` (metres) keeps its pixel. */
export function zoomAround(view: View, factor: number, at: Vec2): View {
  const width = Math.min(MAX_VIEW_M, Math.max(MIN_VIEW_M, view.width / factor));
  const by = width / view.width;
  return { x: at[0] - (at[0] - view.x) * by, z: at[1] - (at[1] - view.z) * by, width };
}

export const panBy = (view: View, size: SheetSize, dx: number, dy: number): View =>
  hasSize(size) ? { ...view, x: view.x - dx / scaleOf(view, size), z: view.z - dy / scaleOf(view, size) } : view;

/** The whole outline with a margin, never nearer than 12 m would be for a small one. */
export function fitView(outline: readonly Vec2[], size: SheetSize): View {
  if (outline.length === 0 || !hasSize(size)) return FIRST_VIEW;
  const [xs, zs] = [outline.map((p) => p[0]), outline.map((p) => p[1])];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const free = { w: Math.max(1, size.w - 2 * MARGIN_PX), h: Math.max(1, size.h - 2 * MARGIN_PX) };
  // Metres per pixel, so that both sides fit.
  const step = Math.max((right - left) / free.w, (bottom - top) / free.h);
  const width = outline.length === 1 ? FIRST_VIEW.width : Math.min(MAX_VIEW_M, Math.max(4, step * size.w));
  const height = (width * size.h) / size.w;
  return { x: (left + right - width) / 2, z: (top + bottom - height) / 2, width };
}

const outside = (view: View, size: SheetSize, p: Vec2, margin: number) => {
  const [x, y] = toPixels(view, size, p);
  return x < margin || y < margin || x > size.w - margin || y > size.h - margin;
};

/** Where the drawing opens: a kept outline is not left outside the sheet. */
export const startView = (outline: readonly Vec2[], size: SheetSize): View =>
  hasSize(size) && outline.some((p) => outside(FIRST_VIEW, size, p, 0)) ? fitView(outline, size) : FIRST_VIEW;

/**
 * After a wall was added: its new corner, the last one, comes into view. One that is seen already, as every corner that was pointed at, moves
 * nothing: the next tap must find the sheet as it is. The view moves no more than needed; a wall too long for it shows everything.
 */
export function bringIn(view: View, size: SheetSize, outline: readonly Vec2[]): View {
  const last = outline[outline.length - 1];
  if (!last || !hasSize(size) || !outside(view, size, last, 0)) return view;
  const from = outline[outline.length - 2];
  if (from) {
    const [a, b] = [toPixels(view, size, from), toPixels(view, size, last)];
    if (Math.abs(a[0] - b[0]) > size.w - 2 * MARGIN_PX || Math.abs(a[1] - b[1]) > size.h - 2 * MARGIN_PX) return fitView(outline, size);
  }
  const [x, y] = toPixels(view, size, last);
  const over = (value: number, side: number) => (value < MARGIN_PX ? MARGIN_PX - value : value > side - MARGIN_PX ? side - MARGIN_PX - value : 0);
  return panBy(view, size, over(x, size.w), over(y, size.h));
}
