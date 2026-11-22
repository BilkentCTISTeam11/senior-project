import { useEffect, useState, useSyncExternalStore } from 'react';

/** Gap kept between the launcher and the product page's phone action bar. */
const BAR_GAP_PX = 12;
/** Scroll distance past which scrolling down collapses the launcher. */
const COLLAPSE_AFTER_Y = 120;
/** Minimum scroll movement (px) before the direction counts. */
const DIRECTION_DELTA = 8;
/** Within this distance of the page end the launcher always shows. */
const NEAR_END_PX = 48;

/* ---- Phone action bar offset -------------------------------------------------------------------------------------------
   ProductPage registers its sticky phone action bar (`data-mobile-action-bar`); the launcher reads the distance from the
   viewport bottom to the bar's top and sits `BAR_GAP_PX` above it. Kept in sync with ResizeObserver and window resize. */
let bar: HTMLElement | null = null;
let offset: number | null = null;
let observer: ResizeObserver | null = null;
const listeners = new Set<() => void>();

function measure(): number | null {
  if (!bar) return null;
  const rect = bar.getBoundingClientRect();
  if (rect.height === 0) return null; // md:hidden on desktop
  return Math.max(0, Math.round(document.documentElement.clientHeight - rect.top)) + BAR_GAP_PX;
}
function refresh() {
  const next = measure();
  if (next === offset) return;
  offset = next;
  listeners.forEach((listener) => listener());
}
/** Ref callback for the phone action bar. Pass the element on mount and null on unmount. */
export function registerMobileActionBar(element: HTMLElement | null) {
  if (element === bar) return;
  observer?.disconnect();
  observer = null;
  if (bar && !element) window.removeEventListener('resize', refresh);
  if (!bar && element) window.addEventListener('resize', refresh);
  bar = element;
  if (element && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(refresh);
    observer.observe(element);
  }
  refresh();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** Pixels from the viewport bottom the launcher must clear on phones, or null when no action bar is showing. */
export function useMobileActionBarOffset(): number | null {
  return useSyncExternalStore(subscribe, () => offset, () => null);
}

/* ---- Collapse on scroll ------------------------------------------------------------------------------------------------ */
/** Pure transition: the collapsed flag after a scroll to `y`, given the last anchor `lastY`. */
export function nextScrollState(
  collapsed: boolean,
  y: number,
  lastY: number,
  maxY: number,
): { collapsed: boolean; anchor: number } {
  if (y <= COLLAPSE_AFTER_Y || y >= maxY - NEAR_END_PX) return { collapsed: false, anchor: y };
  const delta = y - lastY;
  if (Math.abs(delta) < DIRECTION_DELTA) return { collapsed, anchor: lastY };
  return { collapsed: delta > 0, anchor: y };
}

/** True while the page is being scrolled down. Passive + rAF-throttled; state only changes when the direction flips.
 *  `paused` (dialog open, button focused) forces false. */
export function useScrollCollapse(paused: boolean): boolean {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (paused) return;
    let anchor = window.scrollY;
    let current = false;
    let frame = 0;
    const update = () => {
      frame = 0;
      const maxY = document.documentElement.scrollHeight - window.innerHeight;
      const next = nextScrollState(current, window.scrollY, anchor, maxY);
      anchor = next.anchor;
      if (next.collapsed !== current) {
        current = next.collapsed;
        setCollapsed(current);
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
      // Resume from a clean slate after a pause.
      setCollapsed(false);
    };
  }, [paused]);
  return collapsed && !paused;
}
