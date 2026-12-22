// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminReviewHold } from '../../../admin/products.api';
import type * as Client from '../../../api/client';
import { ApiError } from '../../../api/client';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';
import { testI18n } from '../../../test-i18n';
import { ReviewHoldCard } from './ReviewHoldCard';

/** OC-11 A: the score gate's box on the admin's review page. */
const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hold = (over: Partial<AdminReviewHold> = {}): AdminReviewHold => ({
  holdId: 'h1', state: 'HELD', mode: 'ENFORCED', ruleVersion: 'gate-v1', score: 48, confirmScore: 46, flaws: ['HOLE', 'MELTED_SURFACE'],
  judgementId: 'j1', confirmJudgementId: 'j2', createdAt: '2026-11-16T10:00:00.000Z', releasedAt: null, releaseReason: null, ...over,
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const mount = (value: AdminReviewHold | null, status = 'ADMIN_REVIEW') =>
  act(async () => root.render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <ReviewHoldCard assetId="a1" status={status} hold={value} />
      </QueryClientProvider>
    </I18nextProvider>,
  ));
const body = () => host.textContent ?? '';
const pullIn = () => [...host.querySelectorAll('button')].find((b) => b.textContent === en.admin.models.hold.pullIn);

beforeAll(async () => { i18n = await testI18n('en'); });
beforeEach(() => {
  mocks.api.mockReset();
  mocks.api.mockImplementation(async (path: string) => (path === '/admin/me' ? { readOnly: false } : { reviewHold: hold({ state: 'RELEASED' }) }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('ReviewHoldCard', () => {
  it('nothing for a lineage that was never held', async () => {
    await mount(null);
    expect(body()).toBe('');
  });

  it('a held scan: the state, both scores, the flaws that counted, the rule, and "Pull into review", which posts once', async () => {
    await mount(hold());
    expect(body()).toContain(en.admin.models.hold.state.HELD);
    expect(body()).toContain('Scores: 48 and 46 (second check)');
    expect(body()).toContain(`${en.admin.models.ai.flaw.HOLE}, ${en.admin.models.ai.flaw.MELTED_SURFACE}`);
    expect(body()).toContain('gate-v1');
    await act(async () => pullIn()!.click());
    expect(mocks.api).toHaveBeenCalledWith('/admin/assets/a1/release-hold', { method: 'POST', body: {} });
  });

  it('a refused pull-in says why', async () => {
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/admin/me') return { readOnly: false };
      throw new ApiError({ statusCode: 409, code: 'REVIEW_HOLD_NOT_FOUND', message: 'x' });
    });
    await mount(hold());
    await act(async () => pullIn()!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(en.admin.models.hold.errors.REVIEW_HOLD_NOT_FOUND);
  });

  it('watch mode, ended and inactive holds: their own line, and nothing to pull in', async () => {
    await mount(hold({ state: 'WATCH', mode: 'WATCH', confirmScore: null }));
    expect(body()).toContain(en.admin.models.hold.state.WATCH);
    expect(body()).toContain('Score: 48');
    expect(pullIn()).toBeUndefined();
    await mount(hold({ state: 'RELEASED', releasedAt: '2026-11-16T11:00:00.000Z', releaseReason: 'ADMIN_PULLED_IN' }));
    expect(body()).toContain(en.admin.models.hold.released.ADMIN_PULLED_IN);
    expect(pullIn()).toBeUndefined();
    await mount(hold({ state: 'INACTIVE' }));
    expect(body()).toContain(en.admin.models.hold.state.INACTIVE);
    expect(pullIn()).toBeUndefined();
    // A held scan an admin decided meanwhile.
    await mount(hold(), 'VALIDATED');
    expect(pullIn()).toBeUndefined();
  });

  it('every admin line exists in both languages', () => {
    for (const locale of [en, tr]) {
      const h = locale.admin.models.hold;
      for (const value of [...Object.values(h.state), ...Object.values(h.released), h.score, h.scores, h.flaws, h.rule, h.pullIn, h.pullInHint, ...Object.values(h.errors)]) expect(value).toBeTruthy();
      expect(Object.values(locale.admin.models.queues).every(Boolean)).toBe(true);
    }
  });
});
