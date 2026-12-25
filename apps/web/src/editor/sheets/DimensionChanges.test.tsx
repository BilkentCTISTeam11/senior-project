// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { DimensionChangeList } from './DimensionChanges';

vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string, args?: { count?: number }) => (args?.count ? `${key} ${args.count}` : key) }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('folds after four lines and unfolds on "+N daha"', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const changes = Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, label: `Wall ${i + 1}`, before: '3,00', after: '3,40 m' }));
  act(() => root.render(<DimensionChangeList changes={changes} />));
  expect(container.querySelectorAll('li')).toHaveLength(4);
  const more = container.querySelector('button')!;
  expect(more.textContent).toBe('editor.dimensionChanges.more 3');
  act(() => more.click());
  expect(container.querySelectorAll('li')).toHaveLength(7);
  expect(more.getAttribute('aria-expanded')).toBe('true');
  act(() => root.unmount());
});
