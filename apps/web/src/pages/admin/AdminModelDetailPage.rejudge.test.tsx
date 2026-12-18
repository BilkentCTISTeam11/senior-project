// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type * as ProductsApi from '../../admin/products.api';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import { testI18n } from '../../test-i18n';
import { AdminModelDetailPage } from './AdminModelDetailPage';

/**
 * OC-09 W5b on the page: "judge again" and the detail's polling. Polling brings a new signed link for the model and
 * for every render with each response; nothing is loaded twice, and the decision bar is the same in every state.
 */
const mocks = vi.hoisted(() => ({
  asset: {} as Record<string, unknown>, refetch: vi.fn(), loads: [] as string[], judge: vi.fn(), pending: false, judgeError: null as unknown, judged: false,
  interval: undefined as undefined | ((asset: unknown) => number | false), routeId: 'a1',
}));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: vi.fn() }));
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<Record<string, unknown>>()), useMutation: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock('../../admin/products.api', async (original) => ({
  ...(await original<typeof ProductsApi>()),
  useAssetDetail: (_id: string, interval?: (asset: unknown) => number | false) => {
    mocks.interval = interval;
    return { data: mocks.asset, isPending: false, isError: false, isRefetching: false, refetch: mocks.refetch };
  },
  useAssetDecision: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, variables: undefined }),
  useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }),
}));
vi.mock('../../admin/judge.api', () => ({
  useRejudge: (onRequested?: () => void) => ({
    mutate: (id: string) => {
      mocks.judge(id);
      if (!mocks.judgeError) onRequested?.();
    },
    isPending: mocks.pending, isError: mocks.judgeError !== null, error: mocks.judgeError, isSuccess: mocks.judged,
  }),
}));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: mocks.routeId }) }));
vi.mock('../../admin/components/AdminPage', () => ({ AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('./model/EvidencePhotosCard', () => ({ EvidencePhotosCard: () => <div data-testid="evidence-card" /> }));
vi.mock('./model/PrecheckHistoryCard', () => ({ PrecheckHistoryCard: () => <div data-testid="precheck-card" /> }));
vi.mock('../../components/catalog/ModelCanvas', () => ({
  default: function CanvasStandIn({ url }: { url: string }) {
    useEffect(() => {
      mocks.loads.push(url);
    }, [url]);
    return <div data-canvas data-url={url} />;
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
const row = (extra: Record<string, unknown> = {}) => ({
  judgementId: 'j', status: 'PENDING', trigger: 'ADMIN', skipReason: null, failureCode: null, attempts: 0, waiting: null, nextAttemptAt: null,
  requestedAt: '2026-11-15T12:00:00.000Z', finishedAt: null, result: null, ...extra,
});
const done = (score: number) => row({
  status: 'DONE', finishedAt: '2026-11-15T12:01:00.000Z',
  result: { judgementId: 'j', trigger: 'ADMIN', score, layout: score, detail: score, materials: score, band: null, flaws: [], advice: [], noteTr: 'Not.', model: 'm', promptVersion: 'judge-v1', finishedAt: '2026-11-15T12:01:00.000Z' },
});
const expected = { state: 'EXPECTED', reason: 'QUEUED', gate: 'ON', failureCode: null, skipReason: null, judgedAssetId: null, nextAttemptAt: null };
/** One response of the detail route: every link in it is signed anew (`n`). */
const response = (n: number, extra: Record<string, unknown> = {}) => ({
  id: 'a1', productId: 'p', version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', fileSize: 1, triangleCount: 1, createdAt: '2026-11-14T09:00:00.000Z',
  updatedAt: '2026-11-14T09:00:00.000Z', isCurrent: false, boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.3, rejectionReason: null, recessDepth: null,
  recessShape: null, modelRequest: null, comparison: null, versions: [], previewUrl: `https://storage.test/models/a1.glb?X-Amz-Signature=${n}`,
  product: { id: 'p', name: 'Sandalye', slug: 'sandalye', width: 0.6, depth: 0.5, height: 0.3, anchorType: 'FLOOR', fixtureType: 'NONE', vendor: { id: 'v', companyName: 'V' } },
  repairReview: {
    sourceAssetId: 'root', state: 'DONE', analysis: null,
    previews: Object.fromEntries(['before', 'after'].map((phase) => [phase, VIEWS.map((view) => ({ view, width: 256, height: 256, contentType: 'image/webp', url: `https://storage.test/review/${phase}/${view}.webp?X-Amz-Signature=${n}` }))])),
  },
  aiReview: null, aiReviewInfo: null,
  ...extra,
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const render = (asset: Record<string, unknown>) => {
  mocks.asset = asset;
  return act(async () => root.render(<I18nextProvider i18n={i18n}><MemoryRouter><AdminModelDetailPage /></MemoryRouter></I18nextProvider>));
};
const decisionBar = () => host.querySelector('#a20-note')!.closest('section')!;
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
const images = () => [...host.querySelectorAll('img')];
const type = (value: string) => act(async () => {
  const note = host.querySelector<HTMLInputElement>('#a20-note')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, value);
  note.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeAll(async () => {
  i18n = await testI18n('en');
});
const consoleError = vi.spyOn(console, 'error');
beforeEach(() => {
  consoleError.mockClear();
  mocks.loads.length = 0;
  mocks.refetch.mockReset();
  mocks.judge.mockReset();
  mocks.pending = mocks.judged = false;
  mocks.judgeError = null;
  mocks.routeId = 'a1';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  // Keyed siblings on this page (the photo card, the decision bar) must not share a key: no React error at all.
  expect(consoleError.mock.calls.map((call) => String(call[0]))).toEqual([]);
});

it('polling a waiting judgement until its note arrives reloads neither the model nor any render', async () => {
  await render(response(1, { aiReview: row(), aiReviewInfo: expected }));
  const first = images();
  expect(first).toHaveLength(12);
  // Six polls with new links each, then the response that carries the note.
  for (const n of [2, 3, 4, 5, 6, 7]) await render(response(n, { aiReview: row(), aiReviewInfo: expected }));
  expect(host.textContent).toContain('Being judged.');
  await render(response(8, { aiReview: done(72), aiReviewInfo: null }));
  expect(host.querySelector('[data-testid="ai-score"]')!.textContent).toBe('72 / 100');
  expect(mocks.loads).toEqual(['https://storage.test/models/a1.glb?X-Amz-Signature=1']);
  expect(images()).toEqual(first);
  expect(images().every((img) => img.src.endsWith('X-Amz-Signature=1'))).toBe(true);
});

it('the page hands the detail its polling rule: on while a judgement is expected soon, off otherwise', async () => {
  await render(response(1));
  expect(typeof mocks.interval).toBe('function');
  expect(mocks.interval!(response(1, { aiReview: row(), aiReviewInfo: expected }))).toBe(5_000);
  expect(mocks.interval!(response(1, { aiReview: done(50), aiReviewInfo: null }))).toBe(false);
  expect(mocks.interval!(response(1, { aiReview: row({ waiting: 'BUDGET' }), aiReviewInfo: { ...expected, reason: 'VENDOR_BUDGET' } }))).toBe(false);
  expect(mocks.interval!(response(1, { aiReview: row(), aiReviewInfo: { ...expected, state: 'NONE', reason: 'NO_EVIDENCE' } }))).toBe(false);
});

it('"Judge again" asks for a judgement of this version, then refetches the detail', async () => {
  await render(response(1, { aiReview: done(40) }));
  await act(async () => button('Judge again')!.click());
  expect(mocks.judge.mock.calls).toEqual([['a1']]);
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
});

it('a refused request refetches nothing and shows its sentence in the AI card, not in the decision bar', async () => {
  mocks.judgeError = new ApiError({ statusCode: 429, code: 'JUDGE_LIMIT', message: 'x' });
  await render(response(1, { aiReview: done(40) }));
  await act(async () => button('Judge again')!.click());
  expect(mocks.refetch).not.toHaveBeenCalled();
  const alert = host.querySelector('[data-testid="ai-rejudge"] [role="alert"]')!;
  expect(alert.textContent).toContain("Today's limit of new judgements");
  expect(decisionBar().contains(alert)).toBe(false);
});

it('the button exists only while the version is under review', async () => {
  await render(response(1, { status: 'VALIDATED', aiReview: done(90) }));
  expect(button('Judge again')).toBeUndefined();
  await render(response(1, { status: 'REJECTED' }));
  expect(button('Judge again')).toBeUndefined();
});

it('the decision bar is the same DOM, equally enabled, in every re-judge and polling state', async () => {
  await render(response(1));
  const plain = decisionBar().outerHTML;
  const states: [string, () => void, Record<string, unknown>][] = [
    ['request under way', () => { mocks.pending = true; }, { aiReview: done(5) }],
    ['requested', () => { mocks.judged = true; }, { aiReview: row(), aiReviewInfo: expected }],
    ['refused', () => { mocks.judgeError = new ApiError({ statusCode: 409, code: 'JUDGE_NOT_ELIGIBLE', message: 'x', details: { reason: 'EVIDENCE_GONE' } }); }, { aiReview: done(95) }],
    ['judge off', () => { mocks.judgeError = new ApiError({ statusCode: 503, code: 'CAPTURE_JUDGE_OFF', message: 'x' }); }, {}],
    ['note arrived, low', () => {}, { aiReview: done(5) }],
    ['note arrived, high', () => {}, { aiReview: done(95) }],
  ];
  for (const [name, set, extra] of states) {
    mocks.pending = mocks.judged = false;
    mocks.judgeError = null;
    set();
    await render(response(2, extra));
    expect(decisionBar().outerHTML, name).toBe(plain);
    for (const label of ['Approve model', 'Reject']) expect(button(label)!.disabled, `${name}: ${label}`).toBe(false);
  }
});

it('"Judge again" is not inside the decision bar and the decision bar has no judge control', async () => {
  await render(response(1, { aiReview: done(40) }));
  expect(decisionBar().contains(button('Judge again')!)).toBe(false);
  expect([...decisionBar().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Approve model', 'Reject']);
});

it('a note typed for one version never carries over to another version (the "repaired version" link)', async () => {
  await render(response(1));
  await type('Arka yüz eksik');
  expect(host.querySelector<HTMLInputElement>('#a20-note')!.value).toBe('Arka yüz eksik');
  // The same version refetched keeps it.
  await render(response(2));
  expect(host.querySelector<HTMLInputElement>('#a20-note')!.value).toBe('Arka yüz eksik');
  // Following the link to the repaired version: the page stays mounted, the route's id and the data change.
  mocks.routeId = 'child-1';
  await render(response(3, { id: 'child-1', version: 3 }));
  expect(host.querySelector<HTMLInputElement>('#a20-note')!.value).toBe('');
  // And an open reject dialog does not survive either.
  await act(async () => button('Reject')!.click());
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  mocks.routeId = 'a1';
  await render(response(4));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it('the photo card and the pre-check history stand between the renders and the decision bar; a team or parametric model has neither', async () => {
  await render(response(1));
  const photos = host.querySelector('[data-testid="evidence-card"]')!;
  const prechecks = host.querySelector('[data-testid="precheck-card"]')!;
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(follows(host.querySelector('#review-renders')!, photos)).toBe(true);
  expect(follows(photos, prechecks)).toBe(true);
  expect(follows(prechecks, decisionBar())).toBe(true);
  for (const tier of ['TIER1_TEAM', 'TIER2_PARAMETRIC']) {
    await render(response(1, { tier }));
    expect(host.querySelector('[data-testid="evidence-card"]'), tier).toBeNull();
    expect(host.querySelector('[data-testid="precheck-card"]'), tier).toBeNull();
  }
});
