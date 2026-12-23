// @vitest-environment jsdom
import { act } from 'react';
import type * as ReactI18next from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VendorModelPage } from './VendorModelPage';

const mocks = vi.hoisted(() => ({
  canPublish: true,
  pending: false,
  save: vi.fn(),
  makeCurrentError: null as Error | null,
  saveError: null as Error | null,
  assets: [] as Record<string, unknown>[],
}));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ canPublish: mocks.canPublish, canWrite: true }) }));
vi.mock('../../vendor/products.api', () => ({
  useVendorProduct: () => ({ data: { id: 'p', name: 'Evye', width: 0.6, depth: 0.5, height: 0.3 }, isPending: false, isError: false }),
  useVendorAssets: () => ({ data: { budget: { maxTriangles: 50000, maxFileBytes: 5e6, maxTexturePx: 2048 }, assets: mocks.assets }, isPending: false, isError: false }),
  useUploadAsset: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMakeAssetCurrent: () => ({ mutate: vi.fn(), isPending: false, isError: mocks.makeCurrentError !== null, error: mocks.makeCurrentError }),
  useRecheckAssetSize: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
}));
vi.mock('../../vendor/model.api', () => ({
  useSetAssetRecess: () => ({ mutate: mocks.save, isPending: mocks.pending, isError: mocks.saveError !== null, error: mocks.saveError, isSuccess: false }),
}));
// OC-10a part 11: the link asks the API whether the photo model is open; it has its own tests.
vi.mock('./photoModel/PhotoModelLink', () => ({ PhotoModelLink: () => null }));
vi.mock('./photoModel/VendorModelStatus', () => ({ VendorModelLine: () => null }));
vi.mock('../../api/client', () => ({ isApiError: (e: unknown) => e instanceof Error && 'code' in e }));
const apiError = (code: string, statusCode: number) => Object.assign(new Error(code), { code, statusCode });
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: 'p' }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asset = (extra: Record<string, unknown> = {}) => ({
  id: 'a1', productId: 'p', tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', glbUrl: null, usdzUrl: null, thumbnailUrl: null, triangleCount: 10, fileSize: 100,
  boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.3, reviewedAt: null, updatedAt: '2026-10-27T10:00:00.000Z', recessDepth: null, recessShape: null,
  version: 1, status: 'ADMIN_REVIEW', rejectionReason: null, isCurrent: false, createdAt: '2026-10-27T09:00:00.000Z', ...extra,
});
let root: Root;
let host: HTMLDivElement;
const render = () => act(() => root.render(<MemoryRouter><VendorModelPage /></MemoryRouter>));
const panel = () => host.querySelector('[data-testid="asset-recess"]');
const radio = (mode: string) => host.querySelector<HTMLInputElement>(`input[type="radio"][value="${mode}"]`)!;
const save = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="asset-recess"] button')].find((b) => b.textContent === 'common.save')!;

beforeEach(() => {
  mocks.canPublish = true;
  mocks.pending = false;
  mocks.makeCurrentError = mocks.saveError = null;
  mocks.save.mockClear();
  mocks.assets = [asset()];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('lets the vendor edit depth while the version waits for review and sends product, asset and revision', () => {
  render();
  expect(panel()).not.toBeNull();
  expect(radio('ordinary').matches(':disabled')).toBe(false);
  act(() => radio('ordinary').click());
  act(() => save().click());
  expect(mocks.save).toHaveBeenCalledWith({ productId: 'p', assetId: 'a1', recessDepth: 0, recessShape: null, expectedUpdatedAt: '2026-10-27T10:00:00.000Z' });
});

it('is read-only for a validated version (admin-only) and for a vendor that cannot publish', () => {
  mocks.assets = [asset({ status: 'VALIDATED', isCurrent: true, recessDepth: 0.2, recessShape: 'RECTANGLE' })];
  render();
  expect(panel()?.textContent).toContain('assetRecess.adminOnly');
  expect(panel()?.querySelector('input')).toBeNull();
  mocks.assets = [asset()];
  mocks.canPublish = false;
  render();
  expect(panel()?.textContent).toContain('assetRecess.noPermission');
  expect(panel()?.querySelector('input')).toBeNull();
});

it('R-05: a vendor that cannot edit gets a permission message, not the admin-only one; a validated version keeps the admin-only copy', () => {
  mocks.canPublish = false;
  render();
  expect(panel()?.textContent).toContain('assetRecess.noPermission');
  expect(panel()?.textContent).not.toContain('assetRecess.adminOnly');
  mocks.canPublish = true;
  mocks.assets = [asset({ status: 'VALIDATED', isCurrent: true })];
  render();
  expect(panel()?.textContent).toContain('assetRecess.adminOnly');
});

it('R-01: a refused make-current shows its real reason (RECESS_INVALID)', () => {
  mocks.assets = [asset({ status: 'VALIDATED', isCurrent: true, id: 'cur', version: 2 }), asset({ status: 'VALIDATED', isCurrent: false, version: 1 })];
  mocks.makeCurrentError = apiError('RECESS_INVALID', 400);
  render();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('apiErrors.RECESS_INVALID');
});

it('T-4: a stale-revision save shows its reason', () => {
  mocks.saveError = apiError('ASSET_REVISION_STALE', 409);
  render();
  expect(panel()?.querySelector('[role="alert"]')?.textContent).toBe('apiErrors.ASSET_REVISION_STALE');
});

it.each(['PENDING', 'CONVERTING', 'VALIDATING', 'FAILED', 'REJECTED'])('shows no recess panel for a %s version', (status) => {
  mocks.assets = [asset({ status })];
  render();
  expect(panel()).toBeNull();
});

it('disables the controls while saving', () => {
  mocks.pending = true;
  render();
  expect(radio('ordinary').matches(':disabled')).toBe(true);
  expect(save().disabled).toBe(true);
});
