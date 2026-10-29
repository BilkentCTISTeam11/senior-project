import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { fetchProductsBatch, PRODUCTS_BATCH_LIMIT } from './editor.api';

vi.mock('../api/client', () => ({ api: vi.fn() }));

describe('fetchProductsBatch', () => {
  beforeEach(() => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      const ids = decodeURIComponent(path.split('ids=')[1] ?? '').split(',');
      return ids.map((id) => ({ id, asset: null, assetVersions: [] })) as never;
    });
  });

  it('splits more ids than the endpoint answers into several requests and keeps every product', async () => {
    const ids = Array.from({ length: PRODUCTS_BATCH_LIMIT * 2 + 63 }, (_, i) => `p${i}`);
    const products = await fetchProductsBatch(ids);
    expect(api).toHaveBeenCalledTimes(3);
    expect(products.map((p) => p.id)).toEqual(ids);
  });

  it('makes no request for an empty list', async () => {
    vi.mocked(api).mockClear();
    expect(await fetchProductsBatch([])).toEqual([]);
    expect(api).not.toHaveBeenCalled();
  });
});
