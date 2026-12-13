import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ID, rev } from './modularStore.fixtures';

const api = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ api, isApiError: () => false }));

import { fetchDesignModularCatalogue, fetchModularCatalogueForScene, modularCatalogueOf } from './editor.api';

const read = {
  systems: [
    {
      id: SYSTEM_ID,
      status: 'HIDDEN' as const,
      kind: 'STORAGE' as const,
      currentRev: 2,
      revisions: { '1': rev, '2': { not: 'a payload' } },
      mapping: [
        { moduleKey: 'armless-chair', finishKey: 'dove', product: { id: 'p1' }, variant: { id: 'v1' } },
        { moduleKey: 'laf-loveseat', finishKey: 'dove', product: { id: 'p2' }, variant: null },
      ],
    },
  ],
  visibleProductIds: ['p1', 'p2'],
};

beforeEach(() => api.mockReset());

describe('the design-scoped modular catalogue read (MOD-3 §3.1)', () => {
  it('calls GET /designs/:id/modular-catalogue', async () => {
    api.mockResolvedValue(read);
    await fetchDesignModularCatalogue('d1');
    expect(api).toHaveBeenCalledWith('/designs/d1/modular-catalogue', undefined);
  });

  it('builds the engine catalogue: status, pinned revisions (an unparsed payload is left out), mapping and visible ids', () => {
    const { catalog, visibleProductIds } = modularCatalogueOf(read);
    const entry = catalog.get(SYSTEM_ID)!;
    expect(entry.status).toBe('HIDDEN');
    // MOD-9a: the kind of the read reaches the engine entry.
    expect(entry.kind).toBe('STORAGE');
    expect(entry.currentRev).toBe(2);
    expect([...entry.revisions.keys()]).toEqual([1]);
    expect(entry.mapping.get('armless-chair|dove')).toEqual({ productId: 'p1', variantId: 'v1' });
    expect(entry.mapping.get('laf-loveseat|dove')).toEqual({ productId: 'p2', variantId: null });
    expect([...visibleProductIds]).toEqual(['p1', 'p2']);
  });

  const scene = { compositions: [{}] } as never;

  it('asks only for a scene that holds a composition', async () => {
    expect(await fetchModularCatalogueForScene('d1', {})).toBeNull();
    expect(api).not.toHaveBeenCalled();
    api.mockResolvedValue(read);
    expect((await fetchModularCatalogueForScene('d1', scene))?.catalog.has(SYSTEM_ID)).toBe(true);
  });

  it('a failed read (or a flag-off 404) yields null instead of failing the load', async () => {
    api.mockRejectedValueOnce(new Error('404'));
    expect(await fetchModularCatalogueForScene('d1', scene)).toBeNull();
  });
});
