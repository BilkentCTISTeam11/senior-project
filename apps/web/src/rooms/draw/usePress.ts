import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';

const isInField = () => document.activeElement instanceof HTMLInputElement;

/**
 * A button pressed right after typing a length. Normally the press itself leaves the field before the button is let go, and what that brings (an
 * error line that appears or goes, a door that was moved back) can shift the button away: the browser then sends no click, or sends it to what is
 * there now. So the focus stays in the field while the button is held (a tap sends the same `mousedown`), nothing moves, and the click, which is
 * the browser's own, leaves the field first and then acts with what that changed. This also counts a click that moves no focus (assistive tools).
 */
export function usePress(action: () => void) {
  const latest = useRef(action);
  useLayoutEffect(() => {
    latest.current = action;
  }, [action]);
  return {
    onMouseDown: (event: MouseEvent<HTMLButtonElement>) => {
      if (isInField()) event.preventDefault();
    },
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      const button = event.currentTarget;
      if (isInField()) flushSync(() => button.focus({ preventScroll: true }));
      latest.current();
    },
  };
}
