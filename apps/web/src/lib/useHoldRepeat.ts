import { useCallback, useEffect, useRef, type PointerEvent } from 'react';

export const HOLD_DELAY_MS = 400;
export const HOLD_REPEAT_MS = 120;

/**
 * Hold-to-repeat for a button. A quick press is an ordinary click (`onClick` fires `fire` once, as before; a keyboard hold already
 * auto-repeats clicks). Holding a pointer down for `HOLD_DELAY_MS` starts firing every `HOLD_REPEAT_MS` until it is released, and
 * the click that ends such a hold is swallowed so the last step is not doubled.
 */
export function useHoldRepeat(fire: () => void) {
  const latest = useRef(fire);
  useEffect(() => { latest.current = fire; });
  const delayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interval = useRef<ReturnType<typeof setInterval> | null>(null);
  const repeated = useRef(false);
  const stop = useCallback(() => {
    if (delayTimer.current !== null) clearTimeout(delayTimer.current);
    if (interval.current !== null) clearInterval(interval.current);
    delayTimer.current = null;
    interval.current = null;
  }, []);
  useEffect(() => stop, [stop]);
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      stop();
      repeated.current = false;
      delayTimer.current = setTimeout(() => {
        delayTimer.current = null;
        repeated.current = true;
        latest.current();
        interval.current = setInterval(() => latest.current(), HOLD_REPEAT_MS);
      }, HOLD_DELAY_MS);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onClick: () => {
      if (repeated.current) { repeated.current = false; return; }
      latest.current();
    },
  };
}
