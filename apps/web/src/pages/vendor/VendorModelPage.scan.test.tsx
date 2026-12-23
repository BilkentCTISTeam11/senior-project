// @vitest-environment jsdom
import { act } from 'react';
import type * as ReactI18next from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VendorModelPage } from './VendorModelPage';

const id = '0f8c3a52-1b2d-4c3e-9f00-a1b2c3d4e5f6';
const mocks = vi.hoisted(() => ({ embedded: false, kind: undefined as string | undefined, post: vi.fn() }));
vi.mock('../../embed/host', () => ({ isEmbedded: () => mocks.embedded, postToHost: mocks.post }));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ canPublish: true, canWrite: true }) }));
vi.mock('../../vendor/products.api', () => ({
  useVendorProduct: () => ({ data: { id, name: 'Sandalye', kind: mocks.kind, width: 0.5, depth: 0.5, height: 0.9 }, isPending: false, isError: false }),
  useVendorAssets: () => ({ data: { budget: { maxTriangles: 50000, maxFileBytes: 5e6, maxTexturePx: 2048 }, assets: [] }, isPending: false, isError: false }),
  useUploadAsset: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMakeAssetCurrent: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
  useRecheckAssetSize: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
}));
vi.mock('../../vendor/model.api', () => ({ useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }) }));
// OC-10a part 11: the link asks the API whether the photo model is open; it has its own tests.
vi.mock('./photoModel/PhotoModelLink', () => ({ PhotoModelLink: () => null }));
vi.mock('./photoModel/VendorModelStatus', () => ({ VendorModelLine: () => null }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const render = () => act(() => root.render(<MemoryRouter><VendorModelPage /></MemoryRouter>));
const scanButton = () => [...host.querySelectorAll('button')].find((button) => button.textContent === 'vendorModel.scanWithPhone');

beforeEach(() => {
  // OC-19: the scan buttons are behind their build flag (off by default); these tests run the test stack's build with it on.
  vi.stubEnv('VITE_OBJECT_CAPTURE_SCAN', '1');
  mocks.embedded = false;
  mocks.kind = undefined;
  mocks.post.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  vi.unstubAllEnvs();
  act(() => root.unmount());
  host.remove();
});

it('never shows the phone scan button in a normal browser', () => {
  render();
  expect(scanButton()).toBeUndefined();
});

it.each([undefined, 'OBJECT'])('inside the app, a %s product posts a scan request for itself', (kind) => {
  mocks.embedded = true;
  mocks.kind = kind;
  render();
  act(() => scanButton()!.click());
  expect(mocks.post).toHaveBeenCalledWith({ type: 'scan', productId: id });
});

it('inside the app, a SURFACE product gets no scan button', () => {
  mocks.embedded = true;
  mocks.kind = 'SURFACE';
  render();
  expect(scanButton()).toBeUndefined();
});

it.each([undefined, '', '0', 'true'])('OC-19: inside the app, no scan button while the build flag is %s', (flag) => {
  if (flag === undefined) vi.stubEnv('VITE_OBJECT_CAPTURE_SCAN', undefined as unknown as string); else vi.stubEnv('VITE_OBJECT_CAPTURE_SCAN', flag);
  mocks.embedded = true;
  mocks.kind = 'OBJECT';
  render();
  expect(scanButton()).toBeUndefined();
  expect(mocks.post).not.toHaveBeenCalled();
});
