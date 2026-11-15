// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { CeilingStepPicker } from './CeilingStepPicker';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { document.body.innerHTML = ''; });

const floor: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const draft = { id: 's', a: { p: [1, 0] as [number, number] }, b: null, side: null, elevation: '15' };
const render = (wallLabels?: (p: [number, number]) => string) => {
  const c = document.createElement('div');
  document.body.appendChild(c);
  act(() => createRoot(c).render(<CeilingStepPicker floorPolygon={floor} draft={draft} onChange={() => undefined} i18nPrefix="editor.raisedSide" {...(wallLabels ? { wallLabels } : {})} />));
  return c.textContent ?? '';
};

it('LV-8b: with wallLabels the point field is named by walls, not "cm from corner N"; without it the text is today\'s', () => {
  const named = render((p) => `NAMED@${p.join(',')}`);
  expect(named).not.toContain('fromCorner');
  expect(named).toContain('NAMED@1,0');
  document.body.innerHTML = '';
  expect(render()).toContain('editor.raisedSide.fromCorner');
});
