// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstance } from 'i18next';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as Client from '../api/client';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

const apiMock = vi.fn();
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof Client>()), api: (...args: unknown[]) => apiMock(...args) }));
const { homeRetry, useHome, useHomes, handleHomeChanged, homeKey, homesListKey, invalidateAfterHomeRename, renameHome, renameHomeLevel, addStair, updateStair, updateSpace, deleteStair, mapStairError, savePlacements, placementErrorKind, refetchHome } = await import('./homes.api');

beforeEach(() => apiMock.mockReset().mockResolvedValue({}));

it('uses the shared keys under the homes prefix', () => {
  expect(homesListKey).toEqual(['homes', 'list']);
  expect(homeKey('h1')).toEqual(['homes', 'h1']);
});
it('renames with the mobile routes and bodies', async () => {
  await renameHome('h1', 'Flat', '2026-11-09T00:00:00Z');
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1', { method: 'PATCH', body: { name: 'Flat', baseUpdatedAt: '2026-11-09T00:00:00Z' } });
  await renameHomeLevel('h1', 'l1', 'Ground');
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/levels/l1', { method: 'PATCH', body: { name: 'Ground' } });
  await renameHomeLevel('h1', 'l1', 'Ground', 'T');
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/levels/l1', { method: 'PATCH', body: { name: 'Ground', baseUpdatedAt: 'T' } });
});
it('HOME_CHANGED invalidates the home and is reported; other errors are not', () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  const conflict = new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' });
  expect(handleHomeChanged(qc, 'h1', conflict)).toBe(true);
  expect(spy).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  spy.mockClear();
  expect(handleHomeChanged(qc, 'h1', new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'x' }))).toBe(false);
  expect(handleHomeChanged(qc, 'h1', new Error('boom'))).toBe(false);
  expect(spy).not.toHaveBeenCalled();
});
it('a rename invalidates homes and rooms', async () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  await invalidateAfterHomeRename(qc);
  expect(spy.mock.calls.map(([f]) => f?.queryKey)).toEqual([['homes'], ['rooms']]);
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
async function mountHook(hook: () => void) {
  const element = document.createElement('div');
  const root = createRoot(element);
  const Probe = (): ReactNode => { hook(); return null; };
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Probe /></QueryClientProvider>); });
  act(() => root.unmount());
}
it('useHomes calls /homes, useHome(id) calls /homes/:id, useHome(id, false) does not fetch', async () => {
  await mountHook(() => { useHomes(); });
  expect(apiMock).toHaveBeenCalledWith('/homes');
  apiMock.mockClear();
  await mountHook(() => { useHome('h1'); });
  expect(apiMock).toHaveBeenCalledWith('/homes/h1');
  apiMock.mockClear();
  await mountHook(() => { useHome('h1', false); });
  expect(apiMock).not.toHaveBeenCalled();
});
it('homeRetry: one retry for a network error or a 5xx; none for 401, 403, 404, other 4xx or a second failure', () => {
  const e = (statusCode: number) => new ApiError({ statusCode, code: 'X', message: 'x' });
  expect(homeRetry(0, new TypeError('Failed to fetch'))).toBe(true);
  expect(homeRetry(0, e(500))).toBe(true);
  expect(homeRetry(0, e(503))).toBe(true);
  for (const status of [400, 401, 403, 404, 409]) expect(homeRetry(0, e(status))).toBe(false);
  expect(homeRetry(1, new TypeError('Failed to fetch'))).toBe(false);
  expect(homeRetry(1, e(500))).toBe(false);
});
it('a room write refreshes the homes prefix (the editor relies on it instead of refreshRoom)', async () => {
  const { useUpdateRoom } = await import('./rooms.api');
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  let mutate!: ReturnType<typeof useUpdateRoom>['mutateAsync'];
  const Probe = (): ReactNode => { mutate = useUpdateRoom().mutateAsync; return null; };
  const element = document.createElement('div');
  const root = createRoot(element);
  await act(async () => { root.render(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>); });
  await act(async () => { await mutate({ id: 'r1', input: { name: 'x' } }); });
  expect(spy.mock.calls.map(([f]) => f?.queryKey)).toContainEqual(['homes']);
  act(() => root.unmount());
});
it.each([['tr', tr, '1 oda', '3 oda', '1 oda · 2 kat'], ['en', en, '1 room', '3 rooms', '1 room · 2 levels']] as const)(
  'resolves the homes count and meta strings in %s',
  async (lng, resources, one, three, meta) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation: resources } }, interpolation: { escapeValue: false } });
    expect(i18n.t('homes.roomCount', { count: 1 })).toBe(one);
    expect(i18n.t('homes.roomCount', { count: 3 })).toBe(three);
    expect(i18n.t('homes.meta', { rooms: i18n.t('homes.roomCount', { count: 1 }), levels: i18n.t('homes.levelCount', { count: 2 }) })).toBe(meta);
  },
);

it('stair writes use the connection routes and invalidate the homes', async () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  const body = { params: { version: 1 }, spaceAId: 'a', spaceBId: 'b' };
  await addStair(qc, 'h1', body, 'T');
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/connections', { method: 'POST', body: { kind: 'STAIR', ...body, baseUpdatedAt: 'T' } });
  await updateStair(qc, 'h1', 'c1', body, 'T');
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/connections/c1', { method: 'PATCH', body: { ...body, baseUpdatedAt: 'T' } });
  // P3-6n: the acknowledgement of a solid conflict travels in the body
  await addStair(qc, 'h1', { ...body, acknowledgeConflicts: true });
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/connections', { method: 'POST', body: { kind: 'STAIR', ...body, acknowledgeConflicts: true } });
  await updateStair(qc, 'h1', 'c1', { ...body, acknowledgeConflicts: true }, 'T');
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/connections/c1', { method: 'PATCH', body: { ...body, acknowledgeConflicts: true, baseUpdatedAt: 'T' } });
  await deleteStair(qc, 'h1', 'c1');
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/connections/c1', { method: 'DELETE' });
  expect(spy.mock.calls.map(([f]) => f?.queryKey)).toEqual([['homes'], ['homes'], ['homes'], ['homes'], ['homes']]);
});

it('updateSpace PATCHes the space transform with the stale guard and invalidates the homes; a failure does not', async () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  await updateSpace(qc, 'h1', 's1', { elevation: 0.03, baseUpdatedAt: 'T' });
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/spaces/s1', { method: 'PATCH', body: { elevation: 0.03, baseUpdatedAt: 'T' } });
  expect(spy.mock.calls.map(([f]) => f?.queryKey)).toEqual([['homes']]);
  apiMock.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' }));
  await expect(updateSpace(qc, 'h1', 's1', { elevation: 0 })).rejects.toBeInstanceOf(ApiError);
  expect(spy).toHaveBeenCalledTimes(1);
});

it('a failed stair write does not invalidate', async () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  apiMock.mockRejectedValueOnce(new ApiError({ statusCode: 422, code: 'STAIR_PARAMS', message: 'x' }));
  await expect(addStair(qc, 'h1', { params: {}, spaceAId: 'a', spaceBId: 'b' })).rejects.toBeInstanceOf(ApiError);
  expect(spy).not.toHaveBeenCalled();
});

it('maps stair errors', () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  const e = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: 'x', details });
  expect(mapStairError(qc, 'h1', e(409, 'HOME_CHANGED'))).toEqual({ kind: 'changed' });
  expect(spy).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  spy.mockClear();
  expect(mapStairError(qc, 'h1', e(422, 'STAIR_FOOTPRINT_OUTSIDE_ROOM'))).toEqual({ kind: 'footprintOutside' });
  expect(mapStairError(qc, 'h1', e(404, 'NOT_FOUND'))).toEqual({ kind: 'gone' });
  expect(spy).toHaveBeenCalledWith({ queryKey: ['homes'] });
  expect(mapStairError(qc, 'h1', e(422, 'STAIR_PARAMS', { path: 'steps.2.rise' }))).toEqual({ kind: 'params', path: ['steps', 2, 'rise'] });
  expect(mapStairError(qc, 'h1', e(422, 'STAIR_PARAMS', { path: ['steps', 2, 'rise'] }))).toEqual({ kind: 'params', path: ['steps', 2, 'rise'] });
  expect(mapStairError(qc, 'h1', e(422, 'STAIR_PARAMS'))).toEqual({ kind: 'params', path: [] });
  expect(mapStairError(qc, 'h1', e(422, 'STAIR_FLOOR_HEIGHT'))).toEqual({ kind: 'floorHeight' });
  expect(mapStairError(qc, 'h1', e(400, 'CONNECTION_INVALID'))).toEqual({ kind: 'invalid' });
  expect(mapStairError(qc, 'h1', e(500, 'X'))).toEqual({ kind: 'other' });
  expect(mapStairError(qc, 'h1', new Error('boom'))).toEqual({ kind: 'other' });
});

it('P3-3d: savePlacements is one PUT with the base; errors map to what the panel does', async () => {
  const body = { baseUpdatedAt: 'T', spaces: [{ id: 's1', x: 1, z: 2, rotationY: 0.1 }] };
  await savePlacements('h1', body);
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/placements', { method: 'PUT', body });
  const err = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: 'x' });
  expect(placementErrorKind(err(409, 'HOME_CHANGED'))).toBe('changed');
  expect(placementErrorKind(err(409, 'STAIR_OVERLAP'))).toBe('stairOverlap');
  expect(placementErrorKind(err(409, 'STAIR_GEOMETRY_CONFLICT'))).toBe('stairSolid');
  expect(placementErrorKind(err(422, 'STAIR_GEOMETRY_UNRESOLVED'))).toBe('stairSolidUnresolved');
  expect(placementErrorKind(err(422, 'STAIR_PARAMS'))).toBe('stairParams');
  expect(placementErrorKind(err(404, 'NOT_FOUND'))).toBe('gone');
  expect(placementErrorKind(err(500, 'ERROR'))).toBe('other');
  expect(placementErrorKind(new Error('net'))).toBe('other');
  const client = new QueryClient();
  apiMock.mockResolvedValueOnce({ id: 'h1', updatedAt: 'T2' });
  await expect(refetchHome(client, 'h1')).resolves.toMatchObject({ updatedAt: 'T2' });
  expect(client.getQueryData(homeKey('h1'))).toMatchObject({ updatedAt: 'T2' });
});

it('a room update made without a connection fails at once; it does not wait and go out later (GENEL-11)', async () => {
  const { onlineManager } = await import('@tanstack/react-query');
  const { useUpdateRoom } = await import('./rooms.api');
  let mutate!: ReturnType<typeof useUpdateRoom>['mutateAsync'];
  const Probe = (): ReactNode => { mutate = useUpdateRoom().mutateAsync; return null; };
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><Probe /></QueryClientProvider>); });
  apiMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  onlineManager.setOnline(false);
  try {
    const answer = Promise.race([mutate({ id: 'r1', input: { name: 'x' } }).catch((e: unknown) => e), new Promise((done) => setTimeout(() => done('waiting'), 50))]);
    await act(async () => { expect(await answer).toBeInstanceOf(TypeError); });
  } finally {
    onlineManager.setOnline(true);
    act(() => root.unmount());
  }
});
