import { useLayoutEffect, useRef, type PointerEvent, type TouchEvent } from 'react';
import { flushSync } from 'react-dom';

/** How far a finger may slide and still tap; further is a scroll. */
const TAP_SLIDE = 10;
const isIn = (box: DOMRect, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/**
 * A button pressed right after typing a length: the press leaves the field first, and what that brings (an error line that appears or goes, a door
 * that was moved back) can shift the button away before the press ends. The browser then sends no click, or sends it to what is there now. So a
 * press counts by where the button was when it began. A mouse leaves the field when it goes down; a finger only after it was lifted, so there the
 * field is left first and the action comes with what that changed. Keyboard and screen readers go on using the click.
 */
export function usePress(action: () => void) {
  const latest = useRef(action);
  useLayoutEffect(() => {
    latest.current = action;
  }, [action]);
  const mouse = useRef<{ box: DOMRect; id: number } | null>(null);
  const finger = useRef<{ x: number; y: number } | null>(null);
  const done = useRef(false);
  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      mouse.current = { box: event.currentTarget.getBoundingClientRect(), id: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const start = mouse.current;
      mouse.current = null;
      // Let go somewhere else: no press, as with any button.
      if (!start || start.id !== event.pointerId || !isIn(start.box, event.clientX, event.clientY)) return;
      done.current = true;
      // The click comes at once or not at all; a later one, by keyboard, counts again.
      window.setTimeout(() => {
        done.current = false;
      }, 0);
      latest.current();
    },
    onPointerCancel: () => {
      mouse.current = null;
    },
    onTouchStart: (event: TouchEvent<HTMLButtonElement>) => {
      const touch = event.touches.length === 1 ? event.touches[0]! : null;
      finger.current = touch && { x: touch.clientX, y: touch.clientY };
    },
    onTouchCancel: () => {
      finger.current = null;
    },
    onTouchEnd: (event: TouchEvent<HTMLButtonElement>) => {
      const start = finger.current;
      const touch = event.changedTouches[0];
      finger.current = null;
      const field = document.activeElement;
      // Without a field to leave nothing can move: the click does it.
      if (!start || !touch || !(field instanceof HTMLInputElement) || event.currentTarget.matches(':disabled')) return;
      if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TAP_SLIDE) return;
      event.preventDefault(); // no click, which could land on something else by then
      flushSync(() => field.blur());
      latest.current();
    },
    onClick: () => {
      if (done.current) done.current = false;
      else latest.current();
    },
  };
}
