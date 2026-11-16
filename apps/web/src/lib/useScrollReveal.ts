import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

/**
 * Show/hide state for a `position: sticky` bar that gets out of the way while the page scrolls down and comes back on
 * a small scroll up ("headroom"). The bar is always shown until it actually sticks, and `threshold` px of travel in
 * one direction is needed before it flips, so trackpad jitter does not make it flicker. `reveal` shows it on demand
 * (e.g. when keyboard focus moves into it).
 */
export function useScrollReveal(bar: RefObject<HTMLElement | null>, threshold = 8) {
  const [shown, setShown] = useState(true);
  const last = useRef(0);
  const travel = useRef(0);
  useEffect(() => {
    last.current = window.scrollY;
    travel.current = 0;
    const onScroll = () => {
      const y = window.scrollY;
      const dy = y - last.current;
      last.current = y;
      const node = bar.current;
      const stuck =
        !!node &&
        node.getBoundingClientRect().top <=
          (Number.parseFloat(getComputedStyle(node).top) || 0) + 0.5;
      if (!stuck || y <= 0) {
        travel.current = 0;
        setShown(true);
        return;
      }
      travel.current = Math.sign(dy) === Math.sign(travel.current) ? travel.current + dy : dy;
      if (travel.current > threshold) setShown(false);
      else if (travel.current < -threshold) setShown(true);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [bar, threshold]);
  const reveal = useCallback(() => {
    travel.current = 0;
    setShown(true);
  }, []);
  return { shown, reveal };
}
