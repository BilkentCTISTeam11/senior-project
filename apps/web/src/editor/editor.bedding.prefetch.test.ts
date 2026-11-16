import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductFamilyDetail } from '../catalog/family';
import { cacheFamilyMembers, isFamilyCached, clearFamilyMembers } from './beddingFit';
import { isBeddingFamilyProduct, prefetchBeddingFamily, prefetchGuestFamilies } from './beddingPrefetch';
import { allBeddingProducts, bedItem, duvetOf, duvets, guestOf, loadBedding, pillow1, placed, SEAT_Y, state } from './bedding.fixtures';

const mocks = vi.hoisted(() => ({ fetchFamily: vi.fn(), fetchProductsBatch: vi.fn() }));
vi.mock('./editor.api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchFamily: mocks.fetchFamily,
  fetchProductsBatch: mocks.fetchProductsBatch,
}));

const member = (id: string, patch: Record<string, unknown> = {}) => ({ productId: id, available: true, has3d: true, axis: 'SIZE', label: id, ...patch });
const detail = (members: unknown[]) => ({ familyId: 'duvet-fam', members }) as unknown as ProductFamilyDetail;
const batchOf = (ids: string[]) => allBeddingProducts.filter((p) => ids.includes(p.id));

describe('task 66-D part 2: the family prefetch', () => {
  beforeEach(() => {
    mocks.fetchFamily.mockReset();
    mocks.fetchProductsBatch.mockReset();
    mocks.fetchProductsBatch.mockImplementation(async (ids: string[]) => batchOf(ids));
    loadBedding([bedItem(120)], false);
  });

  it('reads the family once, keeps available + 3D + picker-axis members and caches them with their products', async () => {
    mocks.fetchFamily.mockResolvedValue(detail([
      member('duvet-90'), member('duvet-100'), member('duvet-120'), member('duvet-140', { available: false }),
      member('duvet-160', { has3d: false }), member('duvet-180', { axis: 'MOUNT' }),
    ]));
    await prefetchBeddingFamily(duvetOf(120));
    expect(mocks.fetchFamily).toHaveBeenCalledWith('duvet-120');
    expect(mocks.fetchProductsBatch).toHaveBeenCalledWith(['duvet-90', 'duvet-100', 'duvet-120']);
    expect(isFamilyCached('duvet-fam', state().products)).toBe(true);
    // the unavailable, no-3D and non-picker members are never picked: on a 180 bed the widest cached duvet is the 120
    state().commit((scene) => ({ ...scene, items: [...scene.items, placed('big', 'bed-180', { position: { x: 6, y: 0, z: 3 } })] }));
    expect(state().addOnTop('big', duvetOf(100)).ok).toBe(true);
    expect(state().scene!.items.find((item) => item.parentItemId === 'big')!.productId).toBe('duvet-120');
    await prefetchBeddingFamily(duvetOf(120));
    expect(mocks.fetchFamily).toHaveBeenCalledTimes(1); // cached: no second read
  });

  it('after the prefetch a 120 bed takes the 120 duvet and an oversize choice is replaced by it', async () => {
    mocks.fetchFamily.mockResolvedValue(detail(duvets.map((d) => member(d.id))));
    await prefetchBeddingFamily(duvetOf(160));
    expect(state().products['duvet-120']).toBeDefined();
    expect(state().addOnTop('bed', duvetOf(160)).ok).toBe(true);
    expect(state().scene!.items.find((i) => i.parentItemId === 'bed')!.productId).toBe('duvet-120');
  });

  it('a failed family read leaves the family uncached and never throws; the chosen member is placed as it is', async () => {
    mocks.fetchFamily.mockRejectedValue(new Error('offline'));
    await expect(prefetchBeddingFamily(duvetOf(160))).resolves.toBeUndefined();
    expect(isFamilyCached('duvet-fam', state().products)).toBe(false);
    expect(state().addOnTop('bed', duvetOf(160))).toEqual({ ok: false, reason: 'editor.guests.noSpot' });
    expect(state().addOnTop('bed', duvetOf(120)).ok).toBe(true);
    // a failed batch read is the same
    mocks.fetchFamily.mockResolvedValue(detail([member('duvet-120')]));
    mocks.fetchProductsBatch.mockRejectedValue(new Error('offline'));
    await prefetchBeddingFamily(duvetOf(120));
    expect(isFamilyCached('duvet-fam', state().products)).toBe(false);
  });

  it('a product without a family, a null family and a non-bedding product are not read', async () => {
    mocks.fetchFamily.mockResolvedValue(null);
    await prefetchBeddingFamily({ ...duvetOf(120), familyId: null });
    await prefetchBeddingFamily(duvetOf(120));
    await prefetchBeddingFamily({ ...duvetOf(120), categorySlug: 'vazo-obje' });
    await prefetchBeddingFamily(undefined);
    expect(mocks.fetchFamily).toHaveBeenCalledTimes(1);
    expect(isFamilyCached('duvet-fam', state().products)).toBe(false);
    expect(isBeddingFamilyProduct(pillow1)).toBe(true);
    expect(isBeddingFamilyProduct({ categorySlug: 'kirlent', familyId: 'x' })).toBe(false);
  });

  it('prefetchGuestFamilies reads one family per bedding guest product of the bed', async () => {
    loadBedding([bedItem(160), guestOf('d1', 'duvet-160', 'bed', 3, SEAT_Y, 3.2), guestOf('d2', 'duvet-160', 'bed', 3, SEAT_Y, 3.3), guestOf('p1', 'pillow-1', 'bed', 3, SEAT_Y, 2.3)], false);
    mocks.fetchFamily.mockImplementation(async (id: string) => detail((id.startsWith('duvet') ? ['duvet-160', 'duvet-120'] : ['pillow-1', 'pillow-2']).map((m) => member(m))));
    await prefetchGuestFamilies('bed');
    expect(mocks.fetchFamily.mock.calls.map((c) => c[0]).sort()).toEqual(['duvet-160', 'pillow-1']);
    expect(isFamilyCached('duvet-fam', state().products) && isFamilyCached('pillow-fam', state().products)).toBe(true);
    clearFamilyMembers();
    expect(isFamilyCached('duvet-fam', state().products)).toBe(false);
  });
});

describe('task 66-D part 2: size axis, retry and a design load in flight', () => {
  beforeEach(() => {
    mocks.fetchFamily.mockReset();
    mocks.fetchProductsBatch.mockReset();
    mocks.fetchProductsBatch.mockImplementation(async (ids: string[]) => batchOf(ids));
    loadBedding([bedItem(120)], false);
  });

  it('a family with colour members keeps only the SIZE members: a colour is never swapped by the pick', async () => {
    mocks.fetchFamily.mockResolvedValue(detail([
      member('duvet-90'), member('duvet-120'), member('grey-120', { axis: 'COLOUR' }), member('grey-160', { axis: 'COLOUR_SIZE' }), member('duvet-100', { axis: 'MATERIAL' }),
    ]));
    await prefetchBeddingFamily(duvetOf(120));
    expect(mocks.fetchProductsBatch).toHaveBeenCalledWith(['duvet-90', 'duvet-120']);
  });

  it('retries the read when a cached family lost a product from the store', async () => {
    mocks.fetchFamily.mockResolvedValue(detail([member('duvet-120'), member('duvet-100')]));
    cacheFamilyMembers('duvet-fam', [duvetOf(120), { ...duvetOf(100), id: 'gone' }]);
    expect(isFamilyCached('duvet-fam', state().products)).toBe(false);
    await prefetchBeddingFamily(duvetOf(120));
    expect(mocks.fetchFamily).toHaveBeenCalledTimes(1);
    expect(isFamilyCached('duvet-fam', state().products)).toBe(true);
  });

  it('a design load clears the cache, and a prefetch that was in flight across the load does not re-insert its family', async () => {
    mocks.fetchFamily.mockResolvedValue(detail([member('duvet-120'), member('duvet-100')]));
    await prefetchBeddingFamily(duvetOf(120));
    expect(isFamilyCached('duvet-fam', state().products)).toBe(true);
    loadBedding([bedItem(120)], false);
    expect(isFamilyCached('duvet-fam', state().products)).toBe(false);
    let release: (value: unknown[]) => void = () => undefined;
    mocks.fetchProductsBatch.mockImplementation(() => new Promise((resolve) => { release = resolve as typeof release; }));
    const pending = prefetchBeddingFamily(duvetOf(120));
    await vi.waitFor(() => expect(mocks.fetchProductsBatch).toHaveBeenCalled());
    loadBedding([bedItem(120)], false); // the next design opens while the read is running
    release(batchOf(['duvet-120', 'duvet-100']));
    await pending;
    expect(isFamilyCached('duvet-fam', state().products)).toBe(false);
  });
});
