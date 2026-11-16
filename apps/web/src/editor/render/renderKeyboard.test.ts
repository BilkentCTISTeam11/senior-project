// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { editorKeydown } from '../editorShortcuts';
import { useRenderUi } from './renderUi.store';

/** LV-8i-1d: while the render view is open the editor's window-level shortcuts (undo, delete, rotate, Escape...) do not touch the design underneath. */
const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  editorKeydown(event, () => {});
  return event;
};
beforeEach(() => useRenderUi.setState({ open: false, liveLoopPaused: false }));

describe('editor shortcuts and the render view', () => {
  it('with the view closed Ctrl+Z is handled as always (the event is consumed)', () => {
    expect(press({ key: 'z', ctrlKey: true }).defaultPrevented).toBe(true);
  });

  it('with the view open nothing is handled', () => {
    useRenderUi.setState({ open: true });
    expect(press({ key: 'z', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press({ key: 'Delete' }).defaultPrevented).toBe(false);
    expect(press({ key: 'Escape' }).defaultPrevented).toBe(false);
  });
});
