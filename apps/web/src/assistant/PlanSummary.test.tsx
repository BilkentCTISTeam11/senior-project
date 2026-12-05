// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PlanSummary } from './PlanSummary';
import type { PlanView } from '../editor/ai/planView';
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string, v?: { items?: string }) => (v?.items ? `${key}|${v.items}` : key), i18n: { language: 'en' } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { act(() => root?.unmount()); host?.remove(); });
const render = async (view: PlanView) => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<PlanSummary view={view} />)); return host; };
const base: PlanView = { actions: [], requirements: [], residual: [] };

it('S4.0: a deferred and an unsupported residual are shown in their own line (the partial card never hides what it does not do)', async () => {
  const el = await render({ ...base, residual: [{ text: 'Duvarı maviye boyama', status: 'deferred' }, { text: 'in the corner', status: 'unsupported' }] });
  expect(el.querySelector('[data-testid="plan-deferred"]')?.textContent).toBe('assistant.design.plan.deferred|Duvarı maviye boyama');
  expect(el.querySelector('[data-testid="plan-unsupported"]')?.textContent).toBe('assistant.design.plan.unsupported|in the corner');
});
it('no residual, no line', async () => {
  const el = await render(base);
  expect(el.querySelector('[data-testid="plan-deferred"]')).toBeNull();
  expect(el.querySelector('[data-testid="plan-unsupported"]')).toBeNull();
});
