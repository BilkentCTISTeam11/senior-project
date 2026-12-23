// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { showToast, ToastViewport, useToastStore } from './Toast';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.useFakeTimers();
  useToastStore.setState({ toasts: [] });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

it('keeps one empty live region mounted, so a screen reader hears the text that is put into it', () => {
  const host = document.createElement('div');
  document.body.append(host);
  act(() => createRoot(host).render(<ToastViewport />));
  const region = host.querySelector('[role="status"][aria-live="polite"]')!;
  expect(region).not.toBeNull();
  expect(region.childElementCount).toBe(0);
  act(() => showToast('Saved'));
  expect(host.querySelector('[role="status"]')).toBe(region);
  expect(region.textContent).toBe('Saved');
  act(() => void vi.advanceTimersByTime(1800));
  expect(region.textContent).toBe('');
});

it('a message can ask for a longer time', () => {
  showToast('short');
  showToast('long', 6000);
  vi.advanceTimersByTime(5900);
  expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(['long']);
  vi.advanceTimersByTime(200);
  expect(useToastStore.getState().toasts).toEqual([]);
});
