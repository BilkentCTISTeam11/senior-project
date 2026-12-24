import { describe, expect, it } from 'vitest';
import { type CameraMode } from '../editor.store';
import { cursorFor, ORBIT_CURSOR } from './cursors';

const base = {
  editable: true,
  dragging: false,
  orbiting: false,
  hoveredItem: false,
  hoveredHandle: null as 'height' | 'sun' | null,
  mode: 'ORBIT' as CameraMode,
};

describe('cursorFor', () => {
  it.each([
    ['idle, empty space: the platform default, not a hint', {}, 'auto'],
    ['idle, empty space, the flat 2D top-down', { mode: 'TOP_DOWN' as CameraMode }, 'auto'],
    ['hovering a captured proxy', { hoveredCaptured: true }, 'pointer'],
    ['hovering a selected movable scan', { hoveredCaptured: true, hoveredCapturedMovable: true }, 'move'],
    ['hovering the selected door or window', { hoveredShell: true, hoveredOpeningMovable: true }, 'move'],
    ['dragging a selected scan', { dragging: true, hoveredCapturedMovable: true }, 'grabbing'],
    ['handle over a selected scan', { hoveredHandle: 'height' as const, hoveredCapturedMovable: true }, 'ns-resize'],
    ['product hover wins over a captured proxy', { hoveredCaptured: true, hoveredItem: true }, 'move'],
    ['hovering a product', { hoveredItem: true }, 'move'],
    // 58-C: a selectable door/window, wall, floor or structure.
    ['hovering a shell element', { hoveredShell: true }, 'pointer'],
    ['a product in front of a shell element', { hoveredShell: true, hoveredItem: true }, 'move'],
    ['turning the camera over a shell element', { hoveredShell: true, orbiting: true }, ORBIT_CURSOR],
    ['shell hover in a read-only view', { hoveredShell: true, editable: false }, 'auto'],
    ['hovering the height handle', { hoveredHandle: 'height' as const }, 'ns-resize'],
    ['hovering the sun handle', { hoveredHandle: 'sun' as const }, 'grab'],
    ['dragging an item', { dragging: true, hoveredItem: true }, 'grabbing'],
    // The orbit glyph appears only for a live turn, not as an idle hint (user feedback).
    ['actively turning the camera', { orbiting: true }, ORBIT_CURSOR],
    ['orbiting while a product is hovered', { orbiting: true, hoveredItem: true }, ORBIT_CURSOR],
    // TOP_DOWN cannot rotate: an active drag there only pans, so it stays an ordinary grab.
    [
      'dragging (panning) the flat 2D top-down',
      { orbiting: true, mode: 'TOP_DOWN' as CameraMode },
      'grabbing',
    ],
    // Priority: an item/handle drag beats an in-progress camera turn and every idle hover state.
    [
      'dragging while over a handle',
      { dragging: true, hoveredHandle: 'height' as const },
      'grabbing',
    ],
    ['dragging an item while also orbiting', { dragging: true, orbiting: true }, 'grabbing'],
    // Priority: an idle handle beats a plain product hover.
    [
      'over a handle and a product at once',
      { hoveredHandle: 'sun' as const, hoveredItem: true },
      'grab',
    ],
    // Walkthrough / the 2D plan never touch this canvas's cursor.
    ['not editable, even mid-drag', { editable: false, dragging: true, hoveredItem: true }, 'auto'],
    // S1-02: presentation mode shows no hover hint (a product, a scan, a shell element, a handle); a live drag or turn still does.
    ['presenting, hovering a product', { presenting: true, hoveredItem: true }, 'auto'],
    ['presenting, hovering a shell element', { presenting: true, hoveredShell: true }, 'auto'],
    ['presenting, hovering a captured proxy', { presenting: true, hoveredCaptured: true, hoveredCapturedMovable: true }, 'auto'],
    ['presenting, over a handle', { presenting: true, hoveredHandle: 'height' as const }, 'auto'],
    ['presenting, dragging the selected item', { presenting: true, dragging: true, hoveredItem: true }, 'grabbing'],
    ['presenting, turning the camera', { presenting: true, orbiting: true, hoveredItem: true }, ORBIT_CURSOR],
  ])('%s -> %s', (_label, overrides, expected) => {
    expect(cursorFor({ ...base, ...overrides })).toBe(expected);
  });
});
