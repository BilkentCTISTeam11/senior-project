/**
 * P3-6j: when the editor's top bar hides. Scrolling down by more than 8 px hides it, any scroll up of more than 4 px brings it
 * back; it is always shown at the top of the range, while a dialog is open or a screen reader runs (`pinned`).
 *
 * `anchor` is the offset the current direction run started from: while the bar is shown it follows the lowest offset, while it is
 * hidden the highest one. `settling` is true while the hide animation is still running: the scroll view grows by the bar's height
 * and the clamp at the end of the range then moves the offset up on its own, which must not count as a scroll up.
 * A worklet: it runs on the UI thread from the scroll handler.
 */
export const BAR_HIDE_AFTER = 8;
export const BAR_SHOW_AFTER = 4;

export interface BarScrollState { anchor: number; shown: boolean }

export function barScrollStep(state: BarScrollState, offset: number, opts: { pinned: boolean; settling: boolean }): BarScrollState {
  'worklet';
  const y = offset > 0 ? offset : 0;
  if (opts.pinned || y <= 0) return { anchor: y, shown: true };
  if (state.shown) {
    if (y < state.anchor) return { anchor: y, shown: true };
    if (y - state.anchor > BAR_HIDE_AFTER) return { anchor: y, shown: false };
    return state;
  }
  if (opts.settling) return { anchor: y, shown: false };
  if (y > state.anchor) return { anchor: y, shown: false };
  if (state.anchor - y > BAR_SHOW_AFTER) return { anchor: y, shown: true };
  return state;
}
