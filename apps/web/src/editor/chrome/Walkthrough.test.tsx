// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '../editor.store';
import { walkLock } from '../three/walkLock';
import { WalkthroughOverlay } from './Walkthrough';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query })) as typeof window.matchMedia;
  localStorage.setItem('keyif.editor.walkthroughHintSeen', 'true');
  useEditorStore.setState({ cameraMode: 'WALKTHROUGH', walkthroughReturn: 'ORBIT' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<WalkthroughOverlay />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  walkLock.reset();
});

const dispatch = (event: Parameters<typeof walkLock.dispatch>[0], now?: number) =>
  act(() => walkLock.dispatch(event, now));
const pause = () => {
  dispatch({ type: 'lockChange', locked: true });
  dispatch({ type: 'lockChange', locked: false }, performance.now() - 1000); // long enough ago to be a later key
};
const keydown = (code: string, init: KeyboardEventInit = {}) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...init }));
  });
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const buttons = () => Array.from(host.querySelectorAll('button'));

describe('walkthrough overlay', () => {
  it('shows the persistent key hint: pause while locked, exit while the pointer is free', () => {
    expect(host.querySelector('[data-testid="walkthrough-keys"]')?.textContent).toBe('editor.walkthrough.keysFree');
    expect(host.textContent).toContain('editor.walkthrough.clickToLook');
    dispatch({ type: 'lockChange', locked: true });
    expect(host.querySelector('[data-testid="walkthrough-keys"]')?.textContent).toBe('editor.walkthrough.keysLocked');
    expect(host.textContent).not.toContain('editor.walkthrough.clickToLook');
    expect(dialog()).toBeNull();
  });

  it('opens an announced, focused pause card when the lock is lost, and nothing before the first lock', () => {
    dispatch({ type: 'lockChange', locked: false });
    expect(dialog()).toBeNull();
    pause();
    const card = dialog();
    expect(card).not.toBeNull();
    expect(card?.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(card!.getAttribute('aria-labelledby')!)?.textContent).toBe('editor.walkthrough.pauseTitle');
    expect(document.getElementById(card!.getAttribute('aria-describedby')!)?.textContent).toBe('editor.walkthrough.pauseBody');
    expect(buttons().map((b) => b.textContent)).toEqual(['editor.walkthrough.resume', 'editor.walkthrough.leave']);
    expect(document.activeElement).toBe(buttons()[0]);
    expect(host.querySelector('[data-testid="walkthrough-keys"]')).toBeNull();
  });

  it('keeps Tab inside the card', () => {
    pause();
    const [resume, leave] = buttons();
    leave!.focus();
    const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(forward));
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(resume);
    const backward = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(backward));
    expect(document.activeElement).toBe(leave);
  });

  it('resumes when the lock comes back', () => {
    pause();
    dispatch({ type: 'lockChange', locked: true });
    expect(dialog()).toBeNull();
    expect(host.querySelector('[aria-hidden="true"]')).not.toBeNull(); // crosshair
  });

  it('leaves from the button, from a second Esc and from Q', () => {
    pause();
    act(() => buttons()[1]!.click());
    expect(useEditorStore.getState().cameraMode).toBe('ORBIT');

    useEditorStore.setState({ cameraMode: 'WALKTHROUGH' });
    walkLock.reset();
    pause();
    keydown('Escape');
    expect(useEditorStore.getState().cameraMode).toBe('ORBIT');

    useEditorStore.setState({ cameraMode: 'WALKTHROUGH' });
    walkLock.reset();
    pause();
    keydown('KeyQ');
    expect(useEditorStore.getState().cameraMode).toBe('ORBIT');
  });

  it('does not count the Esc that released the lock as the second one', () => {
    dispatch({ type: 'lockChange', locked: true });
    dispatch({ type: 'lockChange', locked: false }); // paused "now"
    keydown('Escape'); // some browsers deliver the releasing Esc right after the unlock
    expect(useEditorStore.getState().cameraMode).toBe('WALKTHROUGH');
    expect(dialog()).not.toBeNull();
  });

  it('falls back to drag-to-look with a visible cue when the lock is refused', () => {
    dispatch({ type: 'lockError' });
    expect(dialog()).toBeNull();
    expect(host.textContent).toContain('editor.walkthrough.dragToLook');
    // From the pause card too.
    walkLock.reset();
    pause();
    dispatch({ type: 'lockError' });
    expect(dialog()).toBeNull();
    expect(host.textContent).toContain('editor.walkthrough.dragToLook');
  });
});
