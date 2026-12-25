import { useRef, type PointerEvent } from 'react';

/**
 * A button pressed right after typing a length: the press leaves the field first, and what that brings (an error line that appears or goes, a door
 * that was moved back) can shift the button away from under the mouse before it is let go. The browser then sends no click. So a mouse press
 * counts by where the button was when it went down; keyboard, touch and screen readers go on using the click.
 */
export function usePress(action: () => void) {
  const down = useRef<{ box: DOMRect; id: number } | null>(null);
  const done = useRef(false);
  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      done.current = false;
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      down.current = { box: event.currentTarget.getBoundingClientRect(), id: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const start = down.current;
      down.current = null;
      if (!start || start.id !== event.pointerId) return;
      // Let go somewhere else: no press, as with any button.
      if (event.clientX < start.box.left || event.clientX > start.box.right || event.clientY < start.box.top || event.clientY > start.box.bottom) return;
      done.current = true;
      // The click comes at once or not at all; a later one, by keyboard, counts again.
      window.setTimeout(() => { done.current = false; }, 0);
      action();
    },
    onPointerCancel: () => {
      down.current = null;
    },
    onClick: () => {
      // The click that may still follow the press above.
      if (done.current) done.current = false;
      else action();
    },
  };
}
