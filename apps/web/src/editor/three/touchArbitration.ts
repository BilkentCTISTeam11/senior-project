/**
 * Task 65 (B-drag): what a finger on a placed item means, as a pure state machine.
 *
 * A phone finger on furniture used to start a drag at pointerdown, so an orbit or a pinch that began on a chair moved the chair.
 * Now (touch only; mouse and pen never go through here):
 * - a finger on an item that is NOT selected does nothing at pointerdown: the camera keeps the gesture, except for a dead zone of
 *   `DRAG_SLOP_PX` in which it does not turn (so the jitter of a tap never nudges the view). A one-finger tap that lifts within
 *   `TAP_SLOP_PX` selects it ("tap");
 * - a finger on the SELECTED item is a pending drag. It becomes a real drag only after `DRAG_SLOP_PX` of travel ("pending"),
 *   so a tap on the selected item moves nothing and runs no snap;
 * - a second finger while a drag is pending or active ends it, and never selects or starts anything ("secondFinger").
 *
 * The React wiring (PlacedItemMesh.tsx) only feeds events in and carries the returned effects out.
 */

/** How far a finger on the selected item must travel (CSS px) before the item starts to follow it. */
export const DRAG_SLOP_PX = 6;
/** How far a finger may travel and still count as a tap (CSS px). */
export const TAP_SLOP_PX = 10;

export type TouchArbState =
  | { kind: 'idle' }
  /** A finger on an unselected (or locked) item: selects on a one-finger lift. */
  | { kind: 'tap'; pointerId: number; x: number; y: number; locked: boolean }
  /** A finger on the selected item, not yet past the slop. */
  | { kind: 'pending'; pointerId: number; x: number; y: number }
  | { kind: 'dragging'; pointerId: number };

/** What the caller must do. `none` is the common answer. */
export type TouchArbEffect =
  | 'none'
  /** A finger on an unselected item: the camera ignores its first `DRAG_SLOP_PX` of travel, then takes the gesture as usual. */
  | 'deadZone'
  /** The camera must not take this finger (pending drag): hold one-finger rotation / pan, capture the pointer. */
  | 'holdCamera'
  /** Locked module under a finger: the camera keeps the gesture, but a lift selects it and says it is locked. */
  | 'holdCameraLocked'
  /** The slop was passed: start the real drag (`setDragging(true)`), then apply this move. */
  | 'startDrag'
  /** Select the item (a one-finger tap). */
  | 'select'
  /** Select the locked item and raise the lock notice. */
  | 'selectLocked'
  /** A real drag ended with a lift: settle it (snap, one undo entry). */
  | 'drop'
  /** A real drag was interrupted (a second finger, a cancelled touch): put the item back, no undo entry. */
  | 'abortDrag'
  /** A pending drag ended without moving (lift, second finger or cancel): release the capture, change nothing. */
  | 'endPending';

export interface TouchArbResult {
  state: TouchArbState;
  effect: TouchArbEffect;
}

const idle: TouchArbState = { kind: 'idle' };
const result = (state: TouchArbState, effect: TouchArbEffect = 'none'): TouchArbResult => ({ state, effect });

export interface TouchDown {
  pointerId: number;
  x: number;
  y: number;
  /** This item is the selected one. */
  selected: boolean;
  /** A run module that cannot move yet: a finger on it may only select it. */
  locked: boolean;
  /** Another finger is (or was, in this gesture) down: a pinch or a two-finger pan, which the camera owns. */
  multi: boolean;
}

/** A finger lands on the item. */
export function touchDown(down: TouchDown): TouchArbResult {
  // A second finger never selects or starts a drag, whatever it lands on.
  if (down.multi) return result(idle);
  if (down.locked) return result({ kind: 'tap', pointerId: down.pointerId, x: down.x, y: down.y, locked: true }, 'holdCameraLocked');
  if (!down.selected) return result({ kind: 'tap', pointerId: down.pointerId, x: down.x, y: down.y, locked: false }, 'deadZone');
  return result({ kind: 'pending', pointerId: down.pointerId, x: down.x, y: down.y }, 'holdCamera');
}

/** The finger that went down on the item moves. */
export function touchMove(state: TouchArbState, pointerId: number, x: number, y: number): TouchArbResult {
  if (state.kind === 'pending' && state.pointerId === pointerId) {
    if (Math.hypot(x - state.x, y - state.y) <= DRAG_SLOP_PX) return result(state);
    return result({ kind: 'dragging', pointerId }, 'startDrag');
  }
  // A slide past the tap slop is a camera gesture, never a tap, even if the finger comes back.
  if (state.kind === 'tap' && state.pointerId === pointerId && Math.hypot(x - state.x, y - state.y) > TAP_SLOP_PX) return result(idle);
  return result(state);
}

/** The finger lifts. `multi` is true when a second finger was down at any point of this gesture. */
export function touchUp(state: TouchArbState, pointerId: number, x: number, y: number, multi: boolean): TouchArbResult {
  if (state.kind === 'idle' || state.pointerId !== pointerId) return result(state);
  switch (state.kind) {
    case 'tap': {
      const tapped = !multi && Math.hypot(x - state.x, y - state.y) <= TAP_SLOP_PX;
      return result(idle, tapped ? (state.locked ? 'selectLocked' : 'select') : 'none');
    }
    case 'pending':
      return result(idle, 'endPending');
    case 'dragging':
      return result(idle, 'drop');
  }
}

/** The touch was cancelled (a system gesture took it, an overlay appeared): nothing is selected, a real drag is undone. */
export function touchCancel(state: TouchArbState, pointerId: number): TouchArbResult {
  if (state.kind === 'idle' || state.pointerId !== pointerId) return result(state);
  if (state.kind === 'dragging') return result(idle, 'abortDrag');
  return result(idle, state.kind === 'pending' ? 'endPending' : 'none');
}

/** A second finger lands anywhere (the item need not be under it). */
export function touchSecondFinger(state: TouchArbState): TouchArbResult {
  if (state.kind === 'dragging') return result(idle, 'abortDrag');
  if (state.kind === 'pending') return result(idle, 'endPending');
  return result(idle);
}
