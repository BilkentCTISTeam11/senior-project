// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import '../i18n';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.unstubAllGlobals());

/** GENEL-09. The pixels are checked in e2e/editor-phone.spec.ts; jsdom has no layout. */
it('keeps the drag handle out of the group whose buttons wrap', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(<FloatingSelectionToolbar label="Seçim"><button data-testid="action">Sil</button></FloatingSelectionToolbar>));
  const bar = host.querySelector('[role="toolbar"]')!;
  const handle = bar.querySelector('button')!;
  const wrapping = host.querySelector('[data-testid="action"]')!.parentElement!;
  expect(wrapping.className).toContain('flex-wrap');
  expect(wrapping.contains(handle)).toBe(false);
  expect(handle.parentElement).toBe(bar);
  expect(bar.className).not.toContain('flex-wrap');
  act(() => root.unmount());
});
