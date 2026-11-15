// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type * as AdminApi from '../../admin/api';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { testI18n } from '../../test-i18n';
import { AdminModelsPage } from './AdminModelsPage';

/**
 * OC-09 W5c (owner answer 1; OC-00 rules 11 and 21): the queue shows the AI note as a plain number or a state word,
 * and nothing in the list is sorted, filtered or coloured by it.
 */
const mocks = vi.hoisted(() => ({ items: [] as Record<string, unknown>[], calls: [] as { path: string; params: unknown }[] }));
vi.mock('../../admin/api', async (original) => ({
  ...(await original<typeof AdminApi>()),
  useAdminList: (_key: unknown, path: string, params?: unknown) => {
    mocks.calls.push({ path, params });
    return { query: { isPending: false, isError: false, isSuccess: true, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn() }, items: mocks.items, total: mocks.items.length };
  },
}));
vi.mock('../../admin/products.api', () => ({
  formatMb: () => '1 MB',
  useDeliverModel: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useModelRequestStatus: () => ({ mutate: vi.fn(), isPending: false }),
  useReviewQueueCounts: () => ({ data: { mode: 'on', open: 2, held: 1, waiting: 0 } }),
}));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('../../admin/components/AdminPage', () => ({ AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../../admin/components/SubNav', () => ({ SubNav: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, aiReview?: unknown) => ({
  id, version: 1, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', fileSize: 1, triangleCount: 10, createdAt: '2026-11-14T09:00:00.000Z',
  product: { id: 'p', name: `Ürün ${id}`, slug: id, width: 1, depth: 1, height: 1, vendor: { id: 'v', companyName: 'V' } },
  ...(aiReview === undefined ? {} : { aiReview }),
});
const review = (extra: Record<string, unknown>) => ({
  judgementId: 'j', status: 'DONE', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 1, waiting: null, nextAttemptAt: null,
  requestedAt: '2026-11-14T09:29:00.000Z', finishedAt: '2026-11-14T09:30:00.000Z', result: null, ...extra,
});
const result = (score: number | null) => ({ judgementId: 'j', trigger: 'AUTO', score, layout: 1, detail: 2, materials: 3, band: 'RESHOOT', flaws: [{ code: 'HOLE', view: 'back', severity: 'major' }], advice: [], noteTr: 'gizli not', model: 'judge-model-x', promptVersion: 'judge-v3', finishedAt: null });
/** The queue as the route sends it, oldest first: deliberately not in score order. */
const QUEUE = [
  row('a', review({ result: result(95) })),
  row('b', review({ result: result(5) })),
  row('c', review({ result: result(72) })),
  row('d', review({ result: result(null) })),
  row('e', review({ status: 'PENDING' })),
  row('f', review({ status: 'PENDING', waiting: 'BUDGET' })),
  row('g', review({ status: 'PENDING', waiting: 'OFF' })),
  row('h', review({ status: 'FAILED', failureCode: 'AI_TIMEOUT' })),
  row('i', review({ status: 'SKIPPED', skipReason: 'SUPERSEDED' })),
  row('j', null),
  row('k'),
  row('l', review({ status: 'REVOKED' })),
  row('m', review({ status: 'FAILED', result: result(88) })),
];

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const render = () => act(async () => root.render(<I18nextProvider i18n={i18n}><MemoryRouter><AdminModelsPage /></MemoryRouter></I18nextProvider>));
const headers = () => [...host.querySelectorAll('thead th')];
const column = () => headers().findIndex((th) => th.textContent === 'AI');
const cells = () => [...host.querySelectorAll('tbody tr')].map((tr) => tr.children[column()] as HTMLElement);

beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  mocks.items = QUEUE;
  mocks.calls.length = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('the AI column shows the score as a plain number, or one state word', async () => {
  await render();
  expect(column()).toBeGreaterThan(0);
  expect(cells().map((cell) => cell.textContent)).toEqual([
    // A PENDING row is "Waiting" whatever it waits for: the list cannot know whether it is being judged or will ever run.
    '95', '5', '72', 'No score', 'Waiting', 'Waiting', 'Waiting', 'Failed', 'Not judged', 'None', 'None', 'Unknown',
    // An older result under a newer failed row: the word of the newest row, not the old number.
    'Failed',
  ]);
});

it('the rows stay in the order the route sent them: nothing is sorted by the score', async () => {
  await render();
  expect([...host.querySelectorAll('tbody tr')].map((tr) => tr.children[0]!.textContent)).toEqual(QUEUE.map((item) => `Ürün ${item.id} · V`));
});

it('there is no sort control: no header is a button or a link, and none carries aria-sort', async () => {
  await render();
  for (const th of headers()) {
    expect(th.querySelector('button, a, [role="button"]'), th.textContent ?? '').toBeNull();
    expect(th.hasAttribute('aria-sort')).toBe(false);
    expect(th.getAttribute('tabindex')).toBeNull();
    expect((th as HTMLElement).onclick).toBeNull();
  }
  expect(host.querySelector('[aria-sort]')).toBeNull();
});

it('there is no filter for it: the page has no select, input or range, its only chips are the two tabs and the score gate\'s three queues, and the list request carries no score parameter', async () => {
  await render();
  expect(host.querySelectorAll('select, input, [role="slider"], [role="combobox"], [role="searchbox"]')).toHaveLength(0);
  // OC-11 A (plan rule 30 a, which replaces rule 11's "no automatic threshold" for this one use): the queues filter by the
  // gate's stored hold, never by a score the admin picks.
  expect([...host.querySelectorAll('[role="group"] button')].map((b) => b.textContent))
    .toEqual(['Models in review', 'Model requests (Tier 1)', 'In review (2)', 'Held by the AI check (1)', 'Being checked (0)']);
  const call = mocks.calls.find((c) => c.path === '/admin/assets')!;
  expect(call.params).toEqual({ queue: 'open' });
  expect(JSON.stringify(call.params ?? {})).not.toMatch(/score|band|sort|order|ai/i);
});

it('OC-11 A: the held queue asks the API for the held scans', async () => {
  await render();
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent?.startsWith('Held by the AI check'))!.click());
  expect(mocks.calls.some((c) => c.path === '/admin/assets' && (c.params as { queue?: string } | undefined)?.queue === 'held')).toBe(true);
});

it('no colour: every AI cell has the same classes and no style, whatever the score or state, and holds text only', async () => {
  await render();
  expect(new Set(cells().map((cell) => cell.className)).size).toBe(1);
  for (const cell of cells()) {
    expect(cell.getAttribute('style')).toBeNull();
    expect(cell.children).toHaveLength(0);
  }
  // And a row as a whole looks the same at 95 and at 5 apart from its own texts.
  const shape = (index: number) => [...host.querySelectorAll('tbody tr')][index]!.outerHTML.replace(/Ürün \w/g, 'Ürün').replace(/models\/\w/g, 'models/x').replace(/>(95|5)</, '>N<');
  expect(shape(0)).toBe(shape(1));
});

it('rule 12 has no bearing here but rule 11 does: nothing else of a judgement is in the list (no band, flaw, note or model)', async () => {
  await render();
  expect(host.textContent).not.toMatch(/Re-shoot|HOLE|Hole|gizli|judge-model-x|judge-v3|AI_TIMEOUT|SUPERSEDED/);
});

it('the column never says "being judged"', async () => {
  await render();
  expect(cells().map((cell) => cell.textContent).join(' ')).not.toMatch(/judged$|Being/);
});

it('the column\'s words exist in both languages', () => {
  const keys = ['header', 'waiting', 'failed', 'skipped', 'none', 'noScore', 'unknown'];
  for (const locale of [tr, en]) expect(Object.keys((locale as unknown as { admin: { models: { aiColumn: Record<string, string> } } }).admin.models.aiColumn).sort()).toEqual([...keys].sort());
});
