import { BAR_MIN_SCROLL_RANGE, BAR_SETTLE_EXTRA_MS, BAR_SLIDE_MS, barScrollStep, barSettling, nextRowHeight, type BarScrollState } from '../capture/stairEditor/barScroll';

/** P3-6j: the hide-on-scroll step function, as the UI-thread handler calls it (clamped offset, settling window, minimum range). */
const open = { pinned: false, settling: false };
const sized = (content: number, layout: number, extra: Partial<typeof open> = {}) => ({ ...open, ...extra, contentHeight: content, layoutHeight: layout });
const run = (start: BarScrollState, steps: { y: number; settling?: boolean }[], content = 1000, layout = 700) =>
  steps.reduce<BarScrollState[]>((acc, s) => [...acc, barScrollStep(acc.at(-1) ?? start, s.y, sized(content, layout, { settling: !!s.settling }))], []);
const shown = { anchor: 0, shown: true } satisfies BarScrollState;

describe('barScrollStep', () => {
  it('hides after more than 8 down, shows after more than 4 up, and is always shown at the top', () => {
    const out = run(shown, [{ y: 6 }, { y: 20 }, { y: 17 }, { y: 14 }, { y: 0 }]);
    expect(out.map((s) => s.shown)).toEqual([true, false, false, true, true]);
  });

  it('clamps the offset to [0, content - layout]: the rubber band past the end is not a scroll', () => {
    // range 300: a pull to 340 reads as 300; the bounce 330, 312, 300 stay at 300 (no scroll up); 290 is a real one
    const out = run(shown, [{ y: 100 }, { y: 340 }, { y: 330 }, { y: 312 }, { y: 300 }, { y: 290 }]);
    expect(out.map((s) => [s.anchor, s.shown])).toEqual([[100, false], [300, false], [300, false], [300, false], [300, false], [290, true]]);
  });

  it('a bounce past the end does not bring a shown bar back either, nor hide it by itself', () => {
    const out = run({ anchor: 295, shown: true }, [{ y: 340 }, { y: 320 }, { y: 300 }]);
    expect(out.map((s) => s.shown)).toEqual([true, true, true]); // 295 -> 300 is under 8
    expect(out.every((s) => s.anchor === 295)).toBe(true);
  });

  it('a negative offset (pulled past the top) is the top: shown', () => {
    expect(barScrollStep({ anchor: 50, shown: false }, -30, open)).toEqual({ anchor: 0, shown: true });
  });

  it('while settling the offset the clamp moves is not a scroll up (the anchor follows it, the bar stays hidden)', () => {
    const out = run({ anchor: 250, shown: false }, [{ y: 220, settling: true }, { y: 190, settling: true }, { y: 188 }, { y: 180 }]);
    expect(out.map((s) => [s.anchor, s.shown])).toEqual([[220, false], [190, false], [190, false], [180, true]]);
  });

  it('never hides when the scroll range is under 2 x 56 pt, however far it is scrolled', () => {
    expect(BAR_MIN_SCROLL_RANGE).toBe(112);
    const out = run(shown, [{ y: 30 }, { y: 70 }, { y: 111 }], 811, 700); // range 111
    expect(out.map((s) => s.shown)).toEqual([true, true, true]);
    const at = run(shown, [{ y: 30 }, { y: 70 }], 812, 700); // range 112: allowed
    expect(at.map((s) => s.shown)).toEqual([false, false]);
  });

  it('a hidden bar is not forced back by the smaller range the grown view leaves (only a real scroll up shows it)', () => {
    // range 90 (under 112) while hidden: standing still stays hidden, a 10 pt scroll up shows it
    expect(barScrollStep({ anchor: 90, shown: false }, 90, sized(790, 700))).toEqual({ anchor: 90, shown: false });
    expect(barScrollStep({ anchor: 90, shown: false }, 80, sized(790, 700))).toEqual({ anchor: 80, shown: true });
  });

  it('without sizes the offset is only clamped at the top (old behaviour)', () => {
    expect(barScrollStep(shown, 120, open)).toEqual({ anchor: 120, shown: false });
  });

  it('pinned always shows', () => {
    expect(barScrollStep({ anchor: 0, shown: true }, 200, sized(2000, 700, { pinned: true }))).toEqual({ anchor: 200, shown: true });
  });
});

describe('barSettling', () => {
  it('lasts the slide plus 100 ms from the start of a hide / show', () => {
    expect(BAR_SLIDE_MS).toBe(180);
    expect(BAR_SETTLE_EXTRA_MS).toBe(100);
    expect(barSettling(1000, 1000)).toBe(true);
    expect(barSettling(1279, 1000)).toBe(true);
    expect(barSettling(1280, 1000)).toBe(false);
    expect(barSettling(5000, 0)).toBe(false); // nothing has hidden yet
  });
});

describe('nextRowHeight (a collapsing row keeps its natural height)', () => {
  it('the first reading and any reading at full progress are taken', () => {
    expect(nextRowHeight(-1, 48, 0)).toBe(48);
    expect(nextRowHeight(48, 52, 1)).toBe(52);
    expect(nextRowHeight(52, 48, 1)).toBe(48);
  });
  it('a squeezed reading while the row is collapsing does not shrink it (scroll down and back up)', () => {
    expect(nextRowHeight(48, 20, 0.5)).toBe(48);
    expect(nextRowHeight(48, 0, 0)).toBe(48);
  });
  it('a taller reading while collapsed is taken; a bad reading is ignored', () => {
    expect(nextRowHeight(48, 72, 0)).toBe(72);
    expect(nextRowHeight(48, Number.NaN, 1)).toBe(48);
  });
});
