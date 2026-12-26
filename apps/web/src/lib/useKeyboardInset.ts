import { useEffect, useState } from 'react';

/** The height of the box a panel is laid out in: `root`, or the window. */
export const layoutHeightOf = (root: HTMLElement | null) =>
  root?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0);

/** Below this, the gap between the layout and the visual viewport is browser chrome, not a soft keyboard. */
const KEYBOARD_MIN_PX = 120;

/**
 * R35-G3: on a phone the soft keyboard (and the zoom of the visual viewport) can cover the bottom of the layout viewport
 * without resizing it, so a bottom-anchored sheet would sit under the keyboard with its footer. Returns how far the visual
 * viewport's bottom edge is above the layout's, and the visible height. Zero when there is no `visualViewport` (jsdom, old browsers)
 * or the difference is browser chrome. Verified in emulation only (R35 suite); real devices stay open.
 */
export function useKeyboardInset(enabled: boolean, rootOf: () => HTMLElement | null) {
  const [state, setState] = useState({ inset: 0, visible: 0 });
  useEffect(() => {
    const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
    if (!enabled || !vv) return;
    const read = () => {
      const layout = layoutHeightOf(rootOf());
      const inset = Math.round(layout - vv.offsetTop - vv.height);
      const next = inset > KEYBOARD_MIN_PX ? { inset, visible: Math.round(vv.height) } : { inset: 0, visible: 0 };
      setState((old) => (old.inset === next.inset && old.visible === next.visible ? old : next));
    };
    read();
    vv.addEventListener('resize', read);
    vv.addEventListener('scroll', read);
    return () => {
      vv.removeEventListener('resize', read);
      vv.removeEventListener('scroll', read);
    };
  }, [enabled, rootOf]);
  return state;
}
