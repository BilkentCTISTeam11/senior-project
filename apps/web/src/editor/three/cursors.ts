/**
 * Every cursor the 3D viewport shows, and the single pure decision that picks one. Custom cursors
 * are small inline SVGs (well under 32×32) so nothing is fetched; each pairs a light stroke under a
 * dark one so the glyph reads on light and dark backgrounds alike.
 */
import { type CameraMode } from '../editor.store';

const SIZE = 22;

function svgCursor(inner: string, fallback: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 24 24" fill="none">${inner}</svg>`;
  const encoded = encodeURIComponent(svg)
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
  const hotspot = SIZE / 2;
  return `url("data:image/svg+xml,${encoded}") ${hotspot} ${hotspot}, ${fallback}`;
}

// lucide's "rotate-cw" glyph, traced twice: a thick pale stroke as a halo, a thin dark stroke on top.
const ROTATE_GLYPH = 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8 M21 3v5h-5';
export const ORBIT_CURSOR = svgCursor(
  `<path d="${ROTATE_GLYPH}" stroke="#f7f4ef" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${ROTATE_GLYPH}" stroke="#1f1b16" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  'auto',
);

export type HoveredHandle = 'height' | 'width' | 'sun' | null;

/**
 * The one place that decides the viewport's CSS cursor, so the pointer never has to guess between
 * several components fighting over it. Priority: dragging an item or handle always wins (grabbing);
 * then actually turning the camera — the orbit glyph, but only while the drag is live, not as an
 * idle hint (feedback: it read as noise sitting over empty space doing nothing); then an idle
 * handle the pointer sits over, then a hovered product; everywhere else the platform default. In presentation mode (S1-02)
 * nothing hovered changes it.
 */
export function cursorFor(input: {
  editable: boolean;
  dragging: boolean;
  orbiting: boolean;
  hoveredItem: boolean;
  hoveredCaptured?: boolean;
  hoveredCapturedMovable?: boolean;
  /** Task 58-C: a selectable door/window, wall, floor or structure is under the mouse. */
  hoveredShell?: boolean;
  /** GENEL-11: the selected door/window, which can be dragged on its wall. */
  hoveredOpeningMovable?: boolean;
  hoveredHandle: HoveredHandle;
  mode: CameraMode;
  /** S1-02: presentation mode (a clean shot): no hover hint at all, only a live drag or turn changes the cursor. */
  presenting?: boolean;
}): string {
  if (!input.editable) return 'auto';
  if (input.dragging) return 'grabbing';
  // TOP_DOWN cannot rotate (CameraRig's `rotate` flag); an active drag there only pans, so it
  // reads as an ordinary grab, not a turn.
  if (input.orbiting) return input.mode === 'TOP_DOWN' ? 'grabbing' : ORBIT_CURSOR;
  if (input.presenting) return 'auto';
  if (input.hoveredHandle === 'height') return 'ns-resize';
  if (input.hoveredHandle === 'width') return 'ew-resize';
  if (input.hoveredHandle === 'sun') return 'grab';
  if (input.hoveredItem) return 'move';
  if (input.hoveredCapturedMovable) return 'move';
  if (input.hoveredCaptured) return 'pointer';
  if (input.hoveredOpeningMovable) return 'move';
  if (input.hoveredShell) return 'pointer';
  return 'auto';
}
