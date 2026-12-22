// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import type * as Host from '../../embed/host';
import { VendorPhotoModelPreviewPage } from './VendorPhotoModelPreviewPage';

const mocks = vi.hoisted(() => ({
  api: vi.fn(), apiBlob: vi.fn(), post: vi.fn(), canvas: null as { onReady?: () => void; onError?: (error: unknown) => void } | null,
}));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api, apiBlob: mocks.apiBlob }));
vi.mock('../../embed/host', async (original) => ({ ...(await original<typeof Host>()), postToHost: mocks.post }));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: (props: NonNullable<typeof mocks.canvas>) => { mocks.canvas = props; return <canvas />; } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const V1 = '55555555-5555-4555-8555-555555555555';
const V2 = '66666666-6666-4666-8666-666666666666';
const version = (id: string, n: number, glb = true) => ({
  id, n, parentVersionId: null, origin: 'FIRST', layer: null, createdAt: '2026-12-22T09:00:00.000Z', band: 'NEEDS_WORK', checks: [], uncheckedLayers: [], renders: [],
  glbPath: glb ? `/api/v1/vendor/products/${P}/photo-model/versions/${id}/glb` : null, accepted: false,
});
const state = (versions: unknown[]) => ({
  run: { id: 'run-1', status: 'READY', step: null, reason: null, resumeAt: null, createdAt: '2026-12-22T09:00:00.000Z', finishedAt: null, expiresAt: null, filesPurged: false, canCancel: true, versions, questions: [], rounds: [] },
  roundsLeft: 4, canStart: false, limits: null,
});
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const mount = async (search: string) => {
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter initialEntries={[`/vendor/products/${P}/photo-model/preview${search}`]}>
      <Routes><Route path="/vendor/products/:id/photo-model/preview" element={<VendorPhotoModelPreviewPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>,
  ));
  await act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const posted = () => mocks.post.mock.calls.map((call) => (call[0] as { state?: string }).state);

beforeEach(() => {
  mocks.api.mockReset().mockResolvedValue(state([version(V2, 2), version(V1, 1)]));
  mocks.apiBlob.mockReset().mockResolvedValue(new Blob(['glb']));
  mocks.post.mockReset();
  mocks.canvas = null;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:test/1', revokeObjectURL: () => undefined }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); vi.unstubAllGlobals(); });

it('shows the version it was asked for and says so once it stands on screen', async () => {
  await mount(`?v=${V1}`);
  expect(mocks.apiBlob.mock.calls[0]![0]).toContain(`/versions/${V1}/glb`);
  expect(posted()).toEqual([]);
  await act(async () => { mocks.canvas!.onReady!(); await new Promise((resolve) => requestAnimationFrame(() => resolve(null))); });
  expect(posted()).toEqual(['shown']);
  // A phone short of memory takes the context away: the app goes back to its picture.
  await act(async () => { host.querySelector('canvas')!.dispatchEvent(new Event('webglcontextlost')); });
  expect(posted()).toEqual(['shown', 'failed']);
});

it('without a version shows the newest', async () => {
  await mount('');
  expect(mocks.apiBlob.mock.calls[0]![0]).toContain(`/versions/${V2}/glb`);
});

it.each([
  ['a version the run has not got', () => undefined, '?v=nope'],
  ['a version without a model file', () => mocks.api.mockResolvedValue(state([version(V1, 1, false)])), ''],
  ['no run', () => mocks.api.mockResolvedValue({ ...state([]), run: null }), ''],
  ['a refused read', () => mocks.api.mockRejectedValue(new ApiError({ statusCode: 403, code: 'PHOTO_MODEL_NOT_OPEN', message: '' })), ''],
  ['a file that cannot be read', () => mocks.apiBlob.mockRejectedValue(new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: '' })), ''],
])('says failed for %s', async (_name, arrange, search) => {
  arrange();
  await mount(search);
  expect(posted()).toEqual(['failed']);
});

it('says failed for a model that does not load', async () => {
  await mount('');
  await act(async () => mocks.canvas!.onError!(new Error('bad glb')));
  expect(posted()).toEqual(['failed']);
});
