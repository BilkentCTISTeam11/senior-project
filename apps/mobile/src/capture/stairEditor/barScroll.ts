/**
 * P3-6j: when the editor's top bar hides. Scrolling down by more than 8 px hides it, any scroll up of more than 4 px brings it
 * back; it is always shown at the top of the range, while a dialog is open or a screen reader runs (`pinned`).
 *
 * `anchor` is the offset the current direction run started from: while the bar is shown it follows the lowest offset, while it is
 * hidden the highest one. `settling` is true while the hide / show animation is still running (and a little after): the scroll view
 * grows by the bar's height and the clamp at the end of the range then moves the offset up on its own, which must not count as a
 * scroll up.
 *
 * The offset is clamped to [0, contentHeight - layoutHeight] before anything else, so the rubber band past either end (iOS) is
 * ignored, and the bar never hides when the whole scroll range is under `BAR_MIN_SCROLL_RANGE` (hiding grows the view by the
 * bar's height, which would leave next to nothing to scroll, and the bar would come straight back).
 * A worklet: it runs on the UI thread from the scroll handler.
 */
export const BAR_HIDE_AFTER = 8;
export const BAR_SHOW_AFTER = 4;
/** The slide of the bar and the rows that go with it, ms. */
export const BAR_SLIDE_MS = 180;
/** `settling` lasts this much longer than the slide (the layout settles and the scroll view clamps its offset after it). */
export const BAR_SETTLE_EXTRA_MS = 100;
/** The scroll range under which the bar never hides: twice the bar row's height (56 pt). */
export const BAR_MIN_SCROLL_RANGE = 2 * 56;

export interface BarScrollState { anchor: number; shown: boolean }

/** True from the start of a hide / show (`startedAt`, ms) until `BAR_SLIDE_MS + BAR_SETTLE_EXTRA_MS` later. */
export function barSettling(now: number, startedAt: number): boolean {
  'worklet';
  return now - startedAt < BAR_SLIDE_MS + BAR_SETTLE_EXTRA_MS;
}

export function barScrollStep(
  state: BarScrollState,
  offset: number,
  opts: { pinned: boolean; settling: boolean; /** The scroll view's content and visible heights; without them the offset is only clamped at the top. */ contentHeight?: number; layoutHeight?: number },
): BarScrollState {
  'worklet';
  const sized = opts.contentHeight !== undefined && opts.layoutHeight !== undefined;
  const range = sized ? Math.max(opts.contentHeight! - opts.layoutHeight!, 0) : Infinity;
  const y = offset > 0 ? (offset < range ? offset : range) : 0;
  if (opts.pinned || y <= 0) return { anchor: y, shown: true };
  if (state.shown) {
    if (y < state.anchor) return { anchor: y, shown: true };
    if (y - state.anchor > BAR_HIDE_AFTER) return range < BAR_MIN_SCROLL_RANGE ? { anchor: y, shown: true } : { anchor: y, shown: false };
    return state;
  }
  if (opts.settling) return { anchor: y, shown: false };
  if (y > state.anchor) return { anchor: y, shown: false };
  if (state.anchor - y > BAR_SHOW_AFTER) return { anchor: y, shown: true };
  return state;
}

/**
 * The natural height a collapsing row keeps. `onLayout` reports the row's content height; while the row is partly or fully
 * collapsed (`progress` < 1) a layout pass that squeezes the content (a shrinking parent) must not become the new natural
 * height, or the row comes back too short after a scroll down and back up. A taller reading (the content grew) is always taken.
 */
export function nextRowHeight(measured: number, laidOut: number, progress: number): number {
  'worklet';
  if (!(laidOut >= 0)) return measured;
  if (measured < 0 || progress >= 1) return laidOut;
  return laidOut > measured ? laidOut : measured;
}
