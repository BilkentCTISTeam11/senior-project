// @vitest-environment jsdom
import { act, useEffect } from 'react';
import type * as ReactQuery from '@tanstack/react-query';
import type * as ReactRouter from 'react-router';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ProductsApi from '../../admin/products.api';
import { AdminModelDetailPage } from './AdminModelDetailPage';

const mocks = vi.hoisted(() => ({
  asset: {} as Record<string, unknown>,
  refetch: vi.fn(),
  /** Every URL a canvas was mounted with: one entry per model load. */
  loads: [] as string[],
  fail: null as null | ((error: unknown) => void),
}));
vi.mock('../../api/client', () => ({ api: vi.fn(), isApiError: () => false }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof ReactQuery>()),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../admin/products.api', async (original) => ({
  ...(await original<typeof ProductsApi>()),
  useAssetDetail: () => ({ data: mocks.asset, isPending: false, isError: false, refetch: mocks.refetch }),
  useAssetDecision: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, variables: undefined }),
  useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }),
}));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: 'a1' }) }));
vi.mock('../../admin/components/AdminPage', () => ({ AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
// `i18n` is what the capture components read (OC-09 D7); with a `t` that echoes keys they find no text and render no label.
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: 'tr', exists: () => true, t } }) };
});
// The real canvas loads the GLB by `url` once per mount and again whenever `url` changes; the stand-in records both.
vi.mock('../../components/catalog/ModelCanvas', () => ({
  default: function CanvasStandIn({ url, onError }: { url: string; onError?: (error: unknown) => void }) {
    useEffect(() => {
      mocks.loads.push(url);
    }, [url]);
    mocks.fail = onError ?? null;
    return <div data-canvas data-url={url} />;
  },
}));
// The photo and pre-check cards load their own data (their tests: model/EvidencePhotosCard.test.tsx, model/PrecheckHistoryCard.test.tsx).
vi.mock('./model/EvidencePhotosCard', () => ({ EvidencePhotosCard: () => <div data-testid="evidence-card" /> }));
vi.mock('./model/PrecheckHistoryCard', () => ({ PrecheckHistoryCard: () => <div data-testid="precheck-card" /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The body of `GET admin/assets/:id` as the controller builds it (admin-assets.controller.ts `detail`): the Asset3D row
 * without `rawObjectKey`, `glbObjectKey`, `glbUrl`, `mobileGlbUrl` and `repairMetadata`, plus `previewUrl`.
 */
const response = (previewUrl: string | null, extra: Record<string, unknown> = {}) => ({
  id: 'a1', productId: 'p', version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', sourceFormat: 'GLB', usdzUrl: null, thumbnailUrl: null,
  fileSize: 1, triangleCount: 1, createdAt: '2026-10-27T10:00:00.000Z', updatedAt: '2026-10-27T10:00:00.000Z', isCurrent: false,
  boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.3, rejectionReason: null, recessDepth: null, recessShape: null,
  previewUrl, versions: [], modelRequest: null, comparison: null,
  product: { id: 'p', name: 'Evye', slug: 'evye', width: 0.6, depth: 0.5, height: 0.3, anchorType: 'SURFACE', fixtureType: 'NONE', vendor: { id: 'v', companyName: 'V' } },
  ...extra,
});
const signed = (n: number) => `https://storage.test/models/a1.glb?X-Amz-Signature=${n}`;

let root: Root;
let host: HTMLDivElement;
// Async act: the canvas is a lazy import, and the retry settles on a promise.
const render = () => act(async () => root.render(<MemoryRouter><AdminModelDetailPage /></MemoryRouter>));
const canvas = () => host.querySelector<HTMLElement>('[data-canvas]');

beforeEach(() => {
  mocks.loads.length = 0;
  mocks.fail = null;
  mocks.refetch.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('shows the model from previewUrl: the route returns no glbUrl', async () => {
  mocks.asset = response(signed(1));
  expect(mocks.asset).not.toHaveProperty('glbUrl');
  await render();
  expect(canvas()?.dataset.url).toBe(signed(1));
  expect(host.textContent).not.toContain('admin.models.noGlb');
});

it('B1: a refetch of the same version with a new link causes no second load', async () => {
  mocks.asset = response(signed(1));
  await render();
  mocks.asset = response(signed(2));
  await render();
  mocks.asset = response(signed(3));
  await render();
  expect(canvas()?.dataset.url).toBe(signed(1));
  expect(mocks.loads).toEqual([signed(1)]);
});

it('takes the new link when the version changed (updatedAt or id)', async () => {
  mocks.asset = response(signed(1));
  await render();
  mocks.asset = response(signed(2), { updatedAt: '2026-10-27T10:05:00.000Z' });
  await render();
  expect(canvas()?.dataset.url).toBe(signed(2));
  mocks.asset = response(signed(3), { id: 'a2', updatedAt: '2026-10-27T10:05:00.000Z' });
  await render();
  expect(canvas()?.dataset.url).toBe(signed(3));
  expect(mocks.loads).toEqual([signed(1), signed(2), signed(3)]);
});

it('a null previewUrl shows the "no model" text and no canvas', async () => {
  mocks.asset = response(null);
  await render();
  expect(canvas()).toBeNull();
  expect(host.textContent).toContain('admin.models.noGlb');
});

it('a load error (expired link) refetches once and retries with the fresh link; a second error is reported, not "no model"', async () => {
  mocks.asset = response(signed(1));
  mocks.refetch.mockImplementation(async () => {
    mocks.asset = response(signed(2));
    return { data: mocks.asset, isError: false };
  });
  await render();
  await act(async () => mocks.fail!(new Error('403')));
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
  expect(canvas()?.dataset.url).toBe(signed(2));
  expect(mocks.loads).toEqual([signed(1), signed(2)]);
  expect(host.textContent).not.toContain('admin.models.noGlb');

  await act(async () => mocks.fail!(new Error('403')));
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
  expect(canvas()).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('admin.models.loadFailed');
  expect(host.textContent).not.toContain('admin.models.noGlb');
});

it('a load error whose refetch fails is reported', async () => {
  mocks.asset = response(signed(1));
  mocks.refetch.mockResolvedValue({ data: mocks.asset, isError: true });
  await render();
  await act(async () => mocks.fail!(new Error('403')));
  expect(canvas()).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('admin.models.loadFailed');
});
