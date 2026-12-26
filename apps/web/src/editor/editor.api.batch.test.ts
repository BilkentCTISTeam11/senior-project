import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock('../api/client', () => ({ api, isApiError: () => false }));
vi.mock('./editor.store', () => ({ useEditorStore: { getState: () => ({}) } }));
vi.mock('../components/ui/Toast', () => ({ showToast: vi.fn() }));

import { fetchProductsBatch } from './editor.api';

beforeEach(() => api.mockClear());

/** CV2-04g §9.1: the server hides recessed ceiling spots from new placement by default; saved-design ids ask for `placement=saved`. */
it('new placement (default) sends no placement parameter; the saved-design load sends placement=saved', async () => {
  await fetchProductsBatch(['a', 'b']);
  expect((api.mock.calls[0] as unknown[])[0]).toBe('/products/batch?ids=a%2Cb');
  await fetchProductsBatch(['a', 'b'], { saved: true });
  expect((api.mock.calls[1] as unknown[])[0]).toBe('/products/batch?ids=a%2Cb&placement=saved');
});

/** GENEL-25: a withdrawn product is given to the account whose design holds it, so only the saved-design load sends the session. */
it('the saved-design load asks as the signed-in person, new placement as a visitor', async () => {
  await fetchProductsBatch(['a']);
  expect((api.mock.calls[0] as unknown[])[1]).toEqual({ anonymous: true });
  await fetchProductsBatch(['a'], { saved: true });
  expect((api.mock.calls[1] as unknown[])[1]).toEqual({});
});
