// @vitest-environment jsdom
import { act, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DollhouseBoundary } from './DollhouseBoundary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('shows the unavailable note when the lazy chunk fails to import', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const Broken = lazy(() => Promise.reject(new Error('chunk failed')));
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<DollhouseBoundary><Suspense fallback={<p>loading</p>}><Broken /></Suspense></DollhouseBoundary>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(element.querySelector('[role="alert"]')?.textContent).toBe('homes.dollhouse.unavailable');
  act(() => root.unmount());
  element.remove();
  vi.restoreAllMocks();
});
