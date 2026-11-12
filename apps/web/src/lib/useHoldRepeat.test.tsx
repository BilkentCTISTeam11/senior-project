// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOLD_DELAY_MS, HOLD_REPEAT_MS, useHoldRepeat } from './useHoldRepeat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fire = vi.fn();
function Button() {
  const props = useHoldRepeat(fire);
  return <button type="button" data-testid="b" {...props}>x</button>;
}
let root: Root;
let button: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers();
  fire.mockClear();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Button />));
  button = container.querySelector<HTMLElement>('[data-testid="b"]')!;
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.useRealTimers(); });
const down = () => act(() => { button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
const up = () => act(() => { button.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 })); button.click(); });

it('a quick press is one click', () => {
  down();
  act(() => { vi.advanceTimersByTime(HOLD_DELAY_MS - 50); });
  up();
  expect(fire).toHaveBeenCalledTimes(1);
  act(() => { vi.advanceTimersByTime(1000); });
  expect(fire).toHaveBeenCalledTimes(1);
});

it('holding repeats about every 120 ms after the delay and stops on release without doubling the last step', () => {
  down();
  act(() => { vi.advanceTimersByTime(HOLD_DELAY_MS); });
  expect(fire).toHaveBeenCalledTimes(1);
  act(() => { vi.advanceTimersByTime(HOLD_REPEAT_MS * 3); });
  expect(fire).toHaveBeenCalledTimes(4);
  up();
  expect(fire).toHaveBeenCalledTimes(4); // the closing click is swallowed
  act(() => { vi.advanceTimersByTime(1000); });
  expect(fire).toHaveBeenCalledTimes(4);
  // the next quick click works again
  act(() => button.click());
  expect(fire).toHaveBeenCalledTimes(5);
});

it('moving off the button or a cancelled pointer stops the repeat; unmount clears the timers', () => {
  down();
  act(() => { vi.advanceTimersByTime(HOLD_DELAY_MS + HOLD_REPEAT_MS); });
  expect(fire).toHaveBeenCalledTimes(2);
  act(() => { button.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: null })); });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(fire).toHaveBeenCalledTimes(2);
  down();
  act(() => { vi.advanceTimersByTime(HOLD_DELAY_MS); });
  expect(fire).toHaveBeenCalledTimes(3);
  act(() => root.unmount());
  act(() => { vi.advanceTimersByTime(1000); });
  expect(fire).toHaveBeenCalledTimes(3);
  root = createRoot(document.createElement('div')); // for afterEach
});
