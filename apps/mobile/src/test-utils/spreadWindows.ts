import { captureTransform } from '../capture/sample';
import type { CaptureElement } from '../capture/types';

/**
 * Many windows for the 20-opening cap tests, laid side by side without overlaps (P3-2f0 would merge stacked
 * copies) on the east, north and west walls of the 5 × 4 m sample room: 0.45 m slots from each wall's start
 * (8 on a 4 m wall, 11 on the 5 m one, 27 in all), so any width ≤ 0.45 m fits inside its wall.
 */
export function spreadWindows<E extends CaptureElement>(template: E, widths: readonly number[]): E[] {
  const slots = [
    ...Array.from({ length: 8 }, (_, i) => captureTransform(5, 1.6, 0.225 + i * 0.45, Math.PI / 2)),
    ...Array.from({ length: 11 }, (_, i) => captureTransform(0.225 + i * 0.45, 1.6, 4)),
    ...Array.from({ length: 8 }, (_, i) => captureTransform(0, 1.6, 0.225 + i * 0.45, Math.PI / 2)),
  ];
  if (widths.length > slots.length) throw new Error(`at most ${slots.length} windows`);
  return widths.map((width, i) => ({
    ...template, identifier: `window-${i}`, transform: slots[i]!, dimensions: { ...template.dimensions, x: width },
  }));
}
