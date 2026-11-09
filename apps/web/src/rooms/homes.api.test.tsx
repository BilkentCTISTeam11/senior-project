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
const { useHome, useHomes, handleHomeChanged, homeKey, homesListKey, invalidateAfterHomeRename, renameHome, renameHomeLevel } = await import('./homes.api');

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
