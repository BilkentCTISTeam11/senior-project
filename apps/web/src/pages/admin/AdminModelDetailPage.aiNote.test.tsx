// @vitest-environment jsdom
import type * as ReactQuery from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type * as ProductsApi from '../../admin/products.api';
import { testI18n } from '../../test-i18n';
import { AdminModelDetailPage } from './AdminModelDetailPage';

/**
 * OC-09 D1 (OC-00 rule 11): an AI note decides nothing. The decision controls are the same DOM, in the same enabled
 * state, whatever the note says, and nothing of a judgement is copied into a decision field.
 */
const mocks = vi.hoisted(() => ({ asset: {} as Record<string, unknown> | undefined, decide: vi.fn(), refetch: vi.fn(), readOnly: false, isError: false }));
vi.mock('../../api/client', () => ({ api: vi.fn(), isApiError: () => false }));
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<typeof ReactQuery>()), useMutation: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock('../../admin/products.api', async (original) => ({
  ...(await original<typeof ProductsApi>()),
  useAssetDetail: () => ({ data: mocks.asset, isPending: false, isError: mocks.isError, error: mocks.isError ? new Error('offline') : null, isRefetching: false, refetch: mocks.refetch }),
  useAssetDecision: () => ({ mutate: mocks.decide, isPending: false, isError: false, error: null, variables: undefined }),
  useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }),
}));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: 'a1' }) }));
vi.mock('../../admin/components/AdminPage', () => ({ AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
// The photo and pre-check cards load their own data (their tests: model/EvidencePhotosCard.test.tsx, model/PrecheckHistoryCard.test.tsx).
vi.mock('./model/EvidencePhotosCard', () => ({ EvidencePhotosCard: () => <div data-testid="evidence-card" /> }));
vi.mock('./model/PrecheckHistoryCard', () => ({ PrecheckHistoryCard: () => <div data-testid="precheck-card" /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = 'Model kullanılamaz, reddedilmeli.';
const judged = (score: number) => ({
  judgementId: 'j1', status: 'DONE', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 1, waiting: null, nextAttemptAt: null,
  requestedAt: '2026-11-14T09:29:00.000Z', finishedAt: '2026-11-14T09:30:00.000Z',
  result: {
    judgementId: 'j1', trigger: 'AUTO', score, layout: score, detail: score, materials: score, band: score < 50 ? 'RESHOOT' : 'GOOD',
    flaws: score < 50 ? [{ code: 'HOLE', view: 'back', severity: 'major' }] : [], advice: score < 50 ? [{ code: 'RESHOOT_SLOWER', params: {} }] : [],
    noteTr: NOTE, model: 'judge-model-x', promptVersion: 'judge-v3', finishedAt: '2026-11-14T09:30:00.000Z',
  },
});
/** `GET admin/assets/:id` as the controller builds it; `aiReview` is absent when `extra` does not carry it. */
const response = (extra: Record<string, unknown> = {}) => ({
  id: 'a1', productId: 'p', version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', fileSize: 1, triangleCount: 1, createdAt: '2026-11-14T09:00:00.000Z',
  updatedAt: '2026-11-14T09:00:00.000Z', isCurrent: false, boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.3, rejectionReason: null, recessDepth: null,
  recessShape: null, previewUrl: null, modelRequest: null, comparison: null,
  versions: [{ id: 'a1', version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', isCurrent: false, rejectionReason: null, createdAt: '2026-11-14T09:00:00.000Z' }],
  product: { id: 'p', name: 'Sandalye', slug: 'sandalye', width: 0.6, depth: 0.5, height: 0.3, anchorType: 'FLOOR', fixtureType: 'NONE', vendor: { id: 'v', companyName: 'V' } },
  ...extra,
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const render = (asset: Record<string, unknown> | undefined) => {
  mocks.asset = asset;
  return act(async () => root.render(<I18nextProvider i18n={i18n}><MemoryRouter><AdminModelDetailPage /></MemoryRouter></I18nextProvider>));
};
/** The decision card: the section that holds the note field and both buttons. */
const decisionBar = () => host.querySelector('#a20-note')!.closest('section')!;
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;

beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  mocks.readOnly = false;
  mocks.isError = false;
  mocks.decide.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('the decision controls are the same DOM and equally enabled at score 5, at score 95 and without a judgement', async () => {
  const snapshots: string[] = [];
  for (const extra of [{ aiReview: judged(5) }, { aiReview: judged(95) }, { aiReview: null }, {}]) {
    await render(response(extra));
    snapshots.push(decisionBar().outerHTML);
    for (const label of ['Approve model', 'Reject']) {
      expect(button(label).disabled, label).toBe(false);
      expect(button(label).matches(':disabled'), label).toBe(false);
    }
  }
  expect(new Set(snapshots).size).toBe(1);
  // And the card did show three different things beside them.
  await render(response({ aiReview: judged(5) }));
  expect(host.textContent).toContain('5 / 100');
  await render(response({ aiReview: null }));
  expect(host.textContent).toContain('No AI note.');
});

it('the same holds in the other AI states: pending, waiting, failed, skipped', async () => {
  await render(response());
  const none = decisionBar().outerHTML;
  const row = { judgementId: 'j', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 1, waiting: null, nextAttemptAt: null, requestedAt: '2026-11-14T09:29:00.000Z', finishedAt: null, result: null };
  for (const state of [{ status: 'PENDING' }, { status: 'PENDING', waiting: 'BUDGET' }, { status: 'PENDING', waiting: 'OFF' }, { status: 'FAILED', failureCode: 'AI_TIMEOUT' }, { status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' }]) {
    await render(response({ aiReview: { ...row, ...state } }));
    expect(decisionBar().outerHTML, JSON.stringify(state)).toBe(none);
  }
});

it('nothing of a judgement is prefilled: the note field, the reject reason and the reject note start empty', async () => {
  await render(response({ aiReview: judged(5) }));
  expect(host.querySelector<HTMLInputElement>('#a20-note')!.value).toBe('');
  await act(async () => button('Reject').click());
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('select')!.value).toBe('');
  expect(dialog.querySelector('textarea')!.value).toBe('');
  expect(dialog.textContent).not.toContain(NOTE);
  expect(dialog.textContent).not.toMatch(/5 \/ 100|Hole/);
  // Confirming without typing sends nothing: a judgement never supplies the reason.
  await act(async () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Reject')!.click());
  expect(mocks.decide).not.toHaveBeenCalled();
});

it('approving sends the same request at score 5 and 95: nothing of the judgement travels with it', async () => {
  const sent: unknown[] = [];
  for (const score of [5, 95]) {
    await render(response({ aiReview: judged(score) }));
    await act(async () => button('Approve model').click());
    sent.push(mocks.decide.mock.calls.at(-1)![0]);
  }
  expect(sent[0]).toEqual({ id: 'a1', action: 'approve', expectedUpdatedAt: '2026-11-14T09:00:00.000Z' });
  expect(sent[1]).toEqual(sent[0]);
});

it('both decision buttons point to the "decides nothing" sentence, which is on the page in every state', async () => {
  for (const extra of [{}, { aiReview: judged(95) }]) {
    await render(response(extra));
    for (const label of ['Approve model', 'Reject']) {
      const id = button(label).getAttribute('aria-describedby')!;
      expect(document.getElementById(id)?.textContent, label).toBe("This note is the AI's opinion and decides nothing. Approving or rejecting is your decision.");
    }
  }
});

it('the AI card holds no control that decides, and a read-only admin still reads it', async () => {
  mocks.readOnly = true;
  await render(response({ aiReview: judged(5) }));
  const card = document.getElementById('ai-note-disclaimer')!.closest('section')!;
  // "Refresh" and the flaw's link to its render; nothing that approves, rejects or judges again.
  expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Refresh', 'view: Back', 'Judge again']);
  expect(card.querySelectorAll('input, select, textarea')).toHaveLength(0);
  // A read-only role cannot ask for a new judgement.
  expect([...card.querySelectorAll('button')].find((b) => b.textContent === 'Judge again')!.matches(':disabled')).toBe(true);
  expect(card.querySelector('button')!.matches(':disabled')).toBe(false);
  expect(card.textContent).toContain('5 / 100');
  act(() => card.querySelector('button')!.click());
  expect(mocks.refetch).toHaveBeenCalled();
});

it('rule 21: the versions list never carries a judgement, even if a response held one per version', async () => {
  const versions = [
    { id: 'a1', version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', isCurrent: false, rejectionReason: null, createdAt: '2026-11-14T09:00:00.000Z', aiReview: judged(91), score: 91 },
    { id: 'a0', version: 1, tier: 'TIER3_VENDOR_SCAN', status: 'REJECTED', isCurrent: false, rejectionReason: null, createdAt: '2026-11-13T09:00:00.000Z', aiReview: judged(13), score: 13 },
  ];
  await render(response({ versions }));
  const list = [...host.querySelectorAll('h3')].find((h) => h.textContent === 'Versions')!.nextElementSibling!;
  expect(list.children).toHaveLength(2);
  expect(list.textContent).not.toMatch(/91|13 \/|\/ 100|Good|Re-shoot/);
});

it('a failed refetch (Refresh, a render\'s retry) keeps the page and the typed note, and says that it failed', async () => {
  await render(response({ aiReview: judged(95) }));
  const note = host.querySelector<HTMLInputElement>('#a20-note')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, 'Arka yüz eksik');
    note.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const bar = decisionBar();
  // The refetch failed: react-query keeps the last data and sets isError.
  mocks.isError = true;
  await render(mocks.asset);
  expect(decisionBar()).toBe(bar);
  expect(host.querySelector<HTMLInputElement>('#a20-note')!.value).toBe('Arka yüz eksik');
  expect(host.textContent).toContain('95 / 100');
  expect([...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent)).toContain('The page could not be refreshed; what is shown may be out of date.');
  for (const label of ['Approve model', 'Reject']) expect(button(label).disabled).toBe(false);
  // The next successful refetch removes the notice and still keeps the note.
  mocks.isError = false;
  await render(mocks.asset);
  expect(host.textContent).not.toContain('could not be refreshed');
  expect(host.querySelector<HTMLInputElement>('#a20-note')!.value).toBe('Arka yüz eksik');
});

it('a detail that never loaded still shows the error state in place of the page', async () => {
  mocks.isError = true;
  await render(undefined);
  expect(host.querySelector('#a20-note')).toBeNull();
  expect(host.querySelector('#ai-note-disclaimer')).toBeNull();
  expect([...host.querySelectorAll('button')].length).toBeGreaterThan(0); // the error state's retry
});
