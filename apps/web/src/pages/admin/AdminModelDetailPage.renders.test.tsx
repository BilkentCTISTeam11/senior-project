// @vitest-environment jsdom
import type * as ReactQuery from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type * as ProductsApi from '../../admin/products.api';
import { testI18n } from '../../test-i18n';
import { AdminModelDetailPage } from './AdminModelDetailPage';

/** OC-09 W6: the admin before/after section, and D3: a refetch of the detail reloads neither the model nor a render. */
const mocks = vi.hoisted(() => ({ asset: {} as Record<string, unknown>, refetch: vi.fn(), loads: [] as string[] }));
vi.mock('../../api/client', () => ({ api: vi.fn(), isApiError: () => false }));
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<typeof ReactQuery>()), useMutation: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock('../../admin/products.api', async (original) => ({
  ...(await original<typeof ProductsApi>()),
  useAssetDetail: () => ({ data: mocks.asset, isPending: false, isError: false, isRefetching: false, refetch: mocks.refetch }),
  useAssetDecision: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, variables: undefined }),
  useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }),
}));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: 'a1' }) }));
vi.mock('../../admin/components/AdminPage', () => ({ AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
// The real canvas loads the GLB once per mount and again whenever `url` changes; the stand-in records both.
vi.mock('../../components/catalog/ModelCanvas', () => ({
  default: function CanvasStandIn({ url }: { url: string }) {
    useEffect(() => {
      mocks.loads.push(url);
    }, [url]);
    return <div data-canvas data-url={url} />;
  },
}));
// The photo and pre-check cards load their own data (their tests: model/EvidencePhotosCard.test.tsx, model/PrecheckHistoryCard.test.tsx).
vi.mock('./model/EvidencePhotosCard', () => ({ EvidencePhotosCard: () => <div data-testid="evidence-card" /> }));
vi.mock('./model/PrecheckHistoryCard', () => ({ PrecheckHistoryCard: () => <div data-testid="precheck-card" /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
const previews = (n: number, phases: readonly string[]) =>
  Object.fromEntries(phases.map((phase) => [phase, VIEWS.map((view) => ({ view, width: 256, height: 256, contentType: 'image/webp', url: `https://storage.test/review/${phase}/${view}.webp?X-Amz-Signature=${n}` }))]));
/** One response of `GET admin/assets/:id`: every link in it is signed anew (`n`). */
const response = (n: number, phases: readonly string[] | null = ['before', 'after'], extra: Record<string, unknown> = {}) => ({
  id: 'a1', productId: 'p', version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', fileSize: 1, triangleCount: 1, createdAt: '2026-11-14T09:00:00.000Z',
  updatedAt: '2026-11-14T09:00:00.000Z', isCurrent: false, boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.3, rejectionReason: null, recessDepth: null,
  recessShape: null, modelRequest: null, comparison: null, versions: [],
  previewUrl: `https://storage.test/models/a1.glb?X-Amz-Signature=${n}`,
  product: { id: 'p', name: 'Sandalye', slug: 'sandalye', width: 0.6, depth: 0.5, height: 0.3, anchorType: 'FLOOR', fixtureType: 'NONE', vendor: { id: 'v', companyName: 'V' } },
  ...(phases ? { repairReview: { sourceAssetId: 'root', state: 'DONE', analysis: null, previews: previews(n, phases) } } : {}),
  ...extra,
});
const judged = {
  judgementId: 'j1', status: 'DONE', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 1, waiting: null, nextAttemptAt: null,
  requestedAt: '2026-11-14T09:29:00.000Z', finishedAt: '2026-11-14T09:30:00.000Z',
  result: {
    judgementId: 'j1', trigger: 'AUTO', score: 61, layout: 70, detail: 55, materials: 60, band: null, flaws: [{ code: 'HOLE', view: 'back', severity: 'major' }],
    advice: [], noteTr: 'Arka yüzde delik var.', model: 'judge-model-x', promptVersion: 'judge-v3', finishedAt: '2026-11-14T09:30:00.000Z',
  },
};

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const render = (asset: Record<string, unknown>) => {
  mocks.asset = asset;
  return act(async () => root.render(<I18nextProvider i18n={i18n}><MemoryRouter><AdminModelDetailPage /></MemoryRouter></I18nextProvider>));
};
const images = () => [...host.querySelectorAll('img')];
const section = () => host.querySelector('#review-renders')!;

beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  mocks.loads.length = 0;
  mocks.refetch.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('D3: two more responses with different links cause no second load of the model or of any image', async () => {
  await render(response(1));
  const first = images();
  expect(first).toHaveLength(12);
  await render(response(2));
  await render(response(3, ['before', 'after'], { aiReview: judged }));
  expect(mocks.loads).toEqual(['https://storage.test/models/a1.glb?X-Amz-Signature=1']);
  expect(images()).toEqual(first);
  expect(images().every((img) => img.src.endsWith('X-Amz-Signature=1'))).toBe(true);
});

it('a changed version (updatedAt) takes the new links for the model and the renders', async () => {
  await render(response(1));
  await render(response(2, ['before', 'after'], { updatedAt: '2026-11-14T09:20:00.000Z' }));
  expect(mocks.loads).toEqual(['https://storage.test/models/a1.glb?X-Amz-Signature=1', 'https://storage.test/models/a1.glb?X-Amz-Signature=2']);
  expect(images().every((img) => img.src.endsWith('X-Amz-Signature=2'))).toBe(true);
});

it('a repair child: "Before repair" and "After repair"; the section stands between the grid and the decision bar', async () => {
  await render(response(1));
  expect([...section().querySelectorAll('figcaption')].map((c) => c.textContent)).toEqual(['Before repair', 'After repair']);
  const card = section().closest('section')!;
  expect(card.getAttribute('aria-label')).toBe('Renders');
  const decision = host.querySelector('#a20-note')!.closest('section')!;
  expect(card.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.querySelector('[data-canvas]')!.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('a root with only a before manifest: one pane, "Renders of the scan"', async () => {
  await render(response(1, ['before']));
  expect([...section().querySelectorAll('figcaption')].map((c) => c.textContent)).toEqual(['Renders of the scan']);
  expect(images()).toHaveLength(6);
});

it('no manifest, or no repairReview at all: "No renders for this version", never an empty box', async () => {
  for (const asset of [response(1, null), response(1, []), response(1, null, { repairReview: null })]) {
    await render(asset);
    // OC-07 07e: a root vendor scan also states what the phone said it shot (here nothing: unknown).
    // Review m5: with the phone's fact unknown and nothing flagged, the admin is told that no flag is no all-clear.
    expect(section().textContent).toBe('Capture facts · pass completed: unknownNo flag here does not mean that every side was shot.No renders for this version.');
    expect(images()).toHaveLength(0);
  }
});

it('choosing a flaw in the AI note selects its view in the viewer', async () => {
  await render(response(1, ['before', 'after'], { aiReview: judged }));
  const shown = () => images().filter((img) => !img.hidden).map((img) => img.alt);
  expect(shown()).toEqual(['Before repair, Front view', 'After repair, Front view']);
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'view: Back')!.click());
  expect(shown()).toEqual(['Before repair, Back view', 'After repair, Back view']);
  expect(section().querySelector('[role="radio"][aria-checked="true"]')!.textContent).toBe('Back');
});

it('the retry of a failed render refetches the detail', async () => {
  await render(response(1));
  await act(async () => { images()[0]!.dispatchEvent(new Event('error')); });
  expect(mocks.refetch).not.toHaveBeenCalled();
  await act(async () => section().querySelector<HTMLButtonElement>('[data-review-image-failed] button')!.click());
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
  await render(response(2));
  expect(images()).toHaveLength(12);
  expect(images().filter((img) => img.src.endsWith('X-Amz-Signature=2'))).toHaveLength(1);
});
