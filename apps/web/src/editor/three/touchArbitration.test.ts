import { describe, expect, it } from 'vitest';
import {
  DRAG_SLOP_PX,
  TAP_SLOP_PX,
  touchCancel,
  touchDown,
  touchMove,
  touchSecondFinger,
  touchUp,
  type TouchArbState,
} from './touchArbitration';

/** Task 65 (B-drag): the arbitration of a finger on a placed item, as a pure state machine. */
const down = (over: Partial<Parameters<typeof touchDown>[0]> = {}) =>
  touchDown({ pointerId: 1, x: 100, y: 100, selected: false, locked: false, multi: false, ...over });

describe('finger down', () => {
  it('on an unselected item selects nothing and starts no drag: it is a tap candidate, the camera keeps the gesture', () => {
    const r = down();
    expect(r.state).toEqual({ kind: 'tap', pointerId: 1, x: 100, y: 100, locked: false });
    expect(r.effect).toBe('deadZone'); // the camera ignores the first 6 px, then takes the swipe
  });

  it('on the selected item is a pending drag: the camera is held, nothing is dragged yet', () => {
    const r = down({ selected: true });
    expect(r.state).toEqual({ kind: 'pending', pointerId: 1, x: 100, y: 100 });
    expect(r.effect).toBe('holdCamera');
  });

  it('on a locked run module is a tap candidate even when it is selected, and holds the camera until the lift', () => {
    const r = down({ selected: true, locked: true });
    expect(r.state).toMatchObject({ kind: 'tap', locked: true });
    expect(r.effect).toBe('holdCameraLocked');
  });

  it('as a second finger never selects or starts a drag, whatever is under it', () => {
    for (const selected of [false, true]) {
      for (const locked of [false, true]) {
        expect(down({ multi: true, selected, locked })).toEqual({ state: { kind: 'idle' }, effect: 'none' });
      }
    }
  });
});

describe('slop', () => {
  const pending = down({ selected: true }).state;

  it('a pending drag stays pending up to the slop, then starts the drag once', () => {
    expect(touchMove(pending, 1, 100 + DRAG_SLOP_PX, 100)).toEqual({ state: pending, effect: 'none' });
    expect(touchMove(pending, 1, 103, 104)).toEqual({ state: pending, effect: 'none' }); // exactly 5 px
    const r = touchMove(pending, 1, 100 + DRAG_SLOP_PX + 0.5, 100);
    expect(r).toEqual({ state: { kind: 'dragging', pointerId: 1 }, effect: 'startDrag' });
    // Further moves of a running drag change nothing here (the item follows the finger elsewhere).
    expect(touchMove(r.state, 1, 300, 300)).toEqual({ state: r.state, effect: 'none' });
  });

  it("another finger's moves do not start the drag", () => {
    expect(touchMove(pending, 2, 400, 400)).toEqual({ state: pending, effect: 'none' });
  });

  it('a tap candidate that slides past the tap slop is a camera gesture for good, even if the finger returns', () => {
    const tap = down().state;
    const slid = touchMove(tap, 1, 100 + TAP_SLOP_PX + 1, 100);
    expect(slid).toEqual({ state: { kind: 'idle' }, effect: 'none' });
    expect(touchUp(slid.state, 1, 100, 100, false)).toEqual({ state: { kind: 'idle' }, effect: 'none' });
  });
});

describe('lift', () => {
  it('a one-finger tap on an unselected item selects it', () => {
    expect(touchUp(down().state, 1, 104, 103, false)).toEqual({ state: { kind: 'idle' }, effect: 'select' });
  });

  it('a one-finger tap on a locked module selects it and says it is locked', () => {
    expect(touchUp(down({ locked: true }).state, 1, 100, 100, false).effect).toBe('selectLocked');
  });

  it('a lift past the tap slop, or after a pinch, selects nothing', () => {
    expect(touchUp(down().state, 1, 100, 100 + TAP_SLOP_PX + 2, false).effect).toBe('none');
    expect(touchUp(down().state, 1, 100, 100, true).effect).toBe('none');
  });

  it('a lift of the selected item before the slop is a tap: nothing is dragged, dropped or snapped', () => {
    const r = touchUp(down({ selected: true }).state, 1, 103, 100, false);
    expect(r).toEqual({ state: { kind: 'idle' }, effect: 'endPending' });
  });

  it('a lift after the drag started drops it', () => {
    const dragging: TouchArbState = { kind: 'dragging', pointerId: 1 };
    expect(touchUp(dragging, 1, 300, 300, false)).toEqual({ state: { kind: 'idle' }, effect: 'drop' });
  });

  it("another finger's lift changes nothing", () => {
    const dragging: TouchArbState = { kind: 'dragging', pointerId: 1 };
    expect(touchUp(dragging, 2, 0, 0, true)).toEqual({ state: dragging, effect: 'none' });
    const idle: TouchArbState = { kind: 'idle' };
    expect(touchUp(idle, 1, 0, 0, false)).toEqual({ state: idle, effect: 'none' });
  });
});

describe('second finger', () => {
  it('before the drag starts ends the pending drag without moving anything', () => {
    expect(touchSecondFinger(down({ selected: true }).state)).toEqual({ state: { kind: 'idle' }, effect: 'endPending' });
  });

  it('after the drag started aborts it (the item goes back, no undo entry)', () => {
    expect(touchSecondFinger({ kind: 'dragging', pointerId: 1 })).toEqual({ state: { kind: 'idle' }, effect: 'abortDrag' });
  });

  it('on a tap candidate cancels the tap, so the lift selects nothing', () => {
    const r = touchSecondFinger(down().state);
    expect(r).toEqual({ state: { kind: 'idle' }, effect: 'none' });
    expect(touchUp(r.state, 1, 100, 100, true).effect).toBe('none');
  });

  it('with nothing under the first finger does nothing', () => {
    expect(touchSecondFinger({ kind: 'idle' })).toEqual({ state: { kind: 'idle' }, effect: 'none' });
  });
});

describe('pointercancel', () => {
  it('on a tap candidate selects nothing', () => {
    expect(touchCancel(down().state, 1)).toEqual({ state: { kind: 'idle' }, effect: 'none' });
  });

  it('on a pending drag ends it without moving anything', () => {
    expect(touchCancel(down({ selected: true }).state, 1)).toEqual({ state: { kind: 'idle' }, effect: 'endPending' });
  });

  it('on a running drag aborts it', () => {
    expect(touchCancel({ kind: 'dragging', pointerId: 1 }, 1)).toEqual({ state: { kind: 'idle' }, effect: 'abortDrag' });
  });

  it("another pointer's cancel changes nothing", () => {
    const pending = down({ selected: true }).state;
    expect(touchCancel(pending, 9)).toEqual({ state: pending, effect: 'none' });
  });
});
