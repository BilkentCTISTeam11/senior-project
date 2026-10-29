// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { assetsKey } from './products.api';
import { useSetAssetRecess } from './model.api';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({
  api: mocks.api,
  apiUpload: vi.fn(),
  isApiError: (e: unknown) => e instanceof Error && 'statusCode' in e,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const probe: { mutate?: ReturnType<typeof useSetAssetRecess>['mutate'] } = {};
const Probe = () => {
  const { mutate } = useSetAssetRecess();
  useEffect(() => {
    probe.mutate = mutate;
  }, [mutate]);
  return null;
};
const mutate = (edit: Parameters<ReturnType<typeof useSetAssetRecess>['mutate']>[0]) => probe.mutate!(edit);
const edit = { productId: 'p', assetId: 'a', recessDepth: 0.2, recessShape: 'RECTANGLE' as const, expectedUpdatedAt: '2026-10-27T10:00:00.000Z' };
const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  vi.mocked(api).mockReset();
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('PATCHes the placement endpoint and refreshes the versions on success', async () => {
  vi.mocked(api).mockResolvedValue({ id: 'a' });
  const spy = vi.spyOn(client, 'invalidateQueries');
  act(() => mutate(edit));
  await flush();
  expect(api).toHaveBeenCalledWith('/vendor/products/p/assets/a/placement', {
    method: 'PATCH',
    body: { recessDepth: 0.2, recessShape: 'RECTANGLE', expectedUpdatedAt: '2026-10-27T10:00:00.000Z' },
  });
  expect(spy).toHaveBeenCalledWith({ queryKey: assetsKey('p') });
});

it('on a 409 (stale revision or changed status) it re-reads the versions; other errors do not', async () => {
  const spy = vi.spyOn(client, 'invalidateQueries');
  vi.mocked(api).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ASSET_REVISION_STALE', statusCode: 409 }));
  act(() => mutate(edit));
  await flush();
  expect(spy).toHaveBeenCalledWith({ queryKey: assetsKey('p') });
  spy.mockClear();
  vi.mocked(api).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'RECESS_INVALID', statusCode: 400 }));
  act(() => mutate(edit));
  await flush();
  expect(spy).not.toHaveBeenCalled();
});
