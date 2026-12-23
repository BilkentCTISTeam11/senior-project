// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pendingStorageKey, readPendingEntries, writePendingEntries } from '../editor/pendingPlacements';
import { addToSampleList, readSampleList } from '../projects/sampleList.store';
import { readRoomDraft, writeRoomDraft } from '../rooms/roomDraft';
import { useLogout } from './auth.api';

vi.mock('../api/client', () => ({ api: vi.fn(async () => undefined) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const product = '0192f0a1-7c3e-7000-8000-000000000001';
const held: { logout?: ReturnType<typeof useLogout> } = {};
function Harness() {
  const logout = useLogout();
  useEffect(() => { held.logout = logout; });
  return null;
}

beforeEach(() => { window.localStorage.clear(); held.logout = undefined; });
afterEach(() => { document.body.innerHTML = ''; });

it('M9-1f N5: logging out clears every per-design tray record (product ids of the previous user)', async () => {
  writePendingEntries('d1', [{ id: 'a', productId: product, source: 'capture' }]);
  writePendingEntries('d2', [{ id: 'b', productId: product, source: 'home' }]);
  expect(window.localStorage.getItem(pendingStorageKey('d1'))).not.toBeNull();
  const element = document.createElement('div'); document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><Harness /></QueryClientProvider>); });
  await act(async () => { await held.logout!.mutateAsync(); });
  expect(window.localStorage.getItem(pendingStorageKey('d1'))).toBeNull();
  expect(window.localStorage.getItem(pendingStorageKey('d2'))).toBeNull();
  expect(readPendingEntries('d1')).toEqual([]);
  await act(async () => root.unmount());
});

it('GENEL-02: logging out removes the room drawing kept after a full quota', async () => {
  writeRoomDraft('u1', { mode: 'quick', name: 'Salon', ceilingCm: '270', widthCm: '420', depthCm: '360', quickOpenings: [], points: [], closed: false, freeformOpenings: [], structures: null });
  const element = document.createElement('div'); document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><Harness /></QueryClientProvider>); });
  await act(async () => { await held.logout!.mutateAsync(); });
  expect(readRoomDraft('u1')).toBeNull();
  await act(async () => root.unmount());
});

it('PRO-V1-25: logging out removes the sample lists', async () => {
  addToSampleList('u1', 'p1', [{ productId: product, variantId: null, productName: 'Kumaş', variantName: null }]);
  const element = document.createElement('div'); document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><Harness /></QueryClientProvider>); });
  await act(async () => { await held.logout!.mutateAsync(); });
  expect(readSampleList('u1', 'p1')).toEqual([]);
  await act(async () => root.unmount());
});
