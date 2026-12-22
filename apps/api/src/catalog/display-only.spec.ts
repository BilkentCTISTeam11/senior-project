import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  assertPurchasable,
  assertVendorSells,
  DISPLAY_ONLY_VENDOR_SLUGS,
  displayOnlyIds,
  isDisplayOnly,
  isPurchasable,
  type DisplayOnlyInput,
} from './display-only';

const product = (over: Partial<DisplayOnlyInput> = {}): DisplayOnlyInput => ({
  vendor: { slug: 'some-vendor' },
  catalogSourceProduct: null,
  catalogSourceModel: null,
  ...over,
});

const code = (fn: () => void): unknown => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConflictException);
    return ((err as ConflictException).getResponse() as { code: string }).code;
  }
  return undefined;
};

describe('S5 display-only predicate', () => {
  it('an ordinary vendor product is purchasable', () => {
    expect(isDisplayOnly(product())).toBe(false);
    expect(isPurchasable(product())).toBe(true);
    expect(code(() => assertPurchasable(product()))).toBeUndefined();
  });

  it('every product of the Açık Katalog vendor is display-only, whatever its source', () => {
    expect(DISPLAY_ONLY_VENDOR_SLUGS).toEqual(['renoda-acik-katalog']);
    const p = product({ vendor: { slug: 'renoda-acik-katalog' } });
    expect(isDisplayOnly(p)).toBe(true);
    expect(isPurchasable(p)).toBe(false);
  });

  it('an ABO anchor is display-only under any vendor (the licence follows the asset)', () => {
    expect(isDisplayOnly(product({ catalogSourceProduct: { source: 'abo' } }))).toBe(true);
  });

  it('an attached family sibling of an ABO anchor is display-only under a non-ABO vendor', () => {
    expect(isDisplayOnly(product({ catalogSourceModel: { sourceProduct: { source: 'abo' } } }))).toBe(true);
  });

  it('other import sources stay purchasable (Renoda Stüdyo paints and fixtures)', () => {
    const p = product({
      vendor: { slug: 'renoda-studyo' },
      catalogSourceProduct: { source: 'renoda-fixture' },
      catalogSourceModel: { sourceProduct: { source: 'renoda-sam3d' } },
    });
    expect(isDisplayOnly(p)).toBe(false);
  });

  it('fails closed when the provenance was not loaded (undefined, as distinct from null)', () => {
    expect(isDisplayOnly({ vendor: { slug: 'some-vendor' } } as unknown as DisplayOnlyInput)).toBe(true);
    expect(isDisplayOnly({ catalogSourceProduct: null, catalogSourceModel: null } as unknown as DisplayOnlyInput)).toBe(true);
  });

  it('displayOnlyIds returns the display-only subset in one query', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: 'a', ...product({ catalogSourceProduct: { source: 'abo' } }) },
      { id: 'b', ...product() },
    ]);
    expect(await displayOnlyIds({ product: { findMany } }, ['a', 'b', 'a'])).toEqual(new Set(['a']));
    expect(findMany).toHaveBeenCalledOnce();
    expect(await displayOnlyIds({ product: { findMany } }, [])).toEqual(new Set());
    expect(findMany).toHaveBeenCalledOnce();
  });

  it('assertPurchasable refuses a display-only product with 409 PRODUCT_DISPLAY_ONLY', () => {
    expect(code(() => assertPurchasable(product({ catalogSourceProduct: { source: 'abo' } })))).toBe('PRODUCT_DISPLAY_ONLY');
  });

  it('assertVendorSells refuses the display-only vendor with 409 VENDOR_DISPLAY_ONLY', () => {
    expect(code(() => assertVendorSells({ slug: 'renoda-acik-katalog' }))).toBe('VENDOR_DISPLAY_ONLY');
    expect(code(() => assertVendorSells({ slug: 'renoda-studyo' }))).toBeUndefined();
  });
});
