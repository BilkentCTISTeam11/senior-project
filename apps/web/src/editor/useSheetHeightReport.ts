/**
 * CV3-05a review m3 — the camera keeps the run under the tool's panel: the panel's measured height (px) goes to the store while the
 * panel is mounted (0 when it closes). Shared by the kitchen and the storage sheets (CV3-09h), which have different test ids.
 */
import { useEffect } from 'react';
import { useEditorStore } from './editor.store';

export function useSheetHeightReport(testId: string): void {
  const setSheetHeight = useEditorStore((s) => s.setKitchenSheetHeight);
  useEffect(() => {
    const el = document.querySelector<HTMLDivElement>(`[data-testid="${testId}"]`);
    if (!el) return;
    const measure = () => setSheetHeight(Math.round(el.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return () => setSheetHeight(0);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      setSheetHeight(0);
    };
  }, [setSheetHeight, testId]);
}
