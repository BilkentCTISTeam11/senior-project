import { describe, expect, it } from 'vitest';
import {
  fromSearchParams,
  nextProductPage,
  priceUnitSuffix,
  productsPath,
  toSearchParams,
  withDefaultKind,
  type ProductPage,
} from './catalog.api';

const page = (over: Partial<ProductPage>): ProductPage => ({
  items: [],
  page: 1,
  pageSize: 40,
  total: 0,
  facets: { colours: [], materials: [], styles: [], cities: [] },
  ...over,
});

describe('nextProductPage', () => {
  it('asks for the next page while items already fetched fall short of the total', () => {
    expect(nextProductPage(page({ page: 1, pageSize: 40, total: 90 }))).toBe(2);
    expect(nextProductPage(page({ page: 2, pageSize: 40, total: 90 }))).toBe(3);
  });

  it('stops once the fetched pages exactly cover the total', () => {
    expect(nextProductPage(page({ page: 3, pageSize: 40, total: 90 }))).toBeUndefined();
  });

  it('stops on the first page when the whole result set already fit in it', () => {
    expect(nextProductPage(page({ page: 1, pageSize: 40, total: 12 }))).toBeUndefined();
  });

  it('stops on an empty result set', () => {
    expect(nextProductPage(page({ page: 1, pageSize: 40, total: 0 }))).toBeUndefined();
  });
});

describe('anchorType query param (§10)', () => {
  it('round-trips through the URL like the other scalar filters', () => {
    const params = toSearchParams({ anchorType: 'WALL', has3d: true });
    expect(params.get('anchorType')).toBe('WALL');
    expect(fromSearchParams(params).anchorType).toBe('WALL');
  });

  it('is omitted from the URL when unset', () => {
    expect(toSearchParams({ q: 'lamba' }).has('anchorType')).toBe(false);
    expect(fromSearchParams(new URLSearchParams('q=lamba')).anchorType).toBeUndefined();
  });
});

describe('mountable / allowsAnchor query params (CV2-07b)', () => {
  it('round-trip through the URL', () => {
    const params = toSearchParams({ mountable: true, allowsAnchor: 'WALL', category: 'televizyon' });
    expect(params.get('mountable')).toBe('true');
    expect(params.get('allowsAnchor')).toBe('WALL');
    expect(fromSearchParams(params)).toMatchObject({ mountable: true, allowsAnchor: 'WALL', category: 'televizyon' });
  });

  it('are absent when unset', () => {
    const parsed = fromSearchParams(toSearchParams({ q: 'tv' }));
    expect(parsed.mountable).toBeUndefined();
    expect(parsed.allowsAnchor).toBeUndefined();
  });
});

describe('default listing kind (CV2-16b1a)', () => {
  it('asks for objects only without a category and without search text', () => {
    expect(withDefaultKind({}).kind).toBe('OBJECT');
    expect(withDefaultKind({ q: '   ', sort: 'newest' }).kind).toBe('OBJECT');
    expect(withDefaultKind({ mountable: true, page: 2 })).toEqual({ mountable: true, page: 2, kind: 'OBJECT' });
  });

  it('leaves a category, a search or an explicit kind alone', () => {
    expect(withDefaultKind({ category: 'boya' }).kind).toBeUndefined();
    expect(withDefaultKind({ q: 'boya' }).kind).toBeUndefined();
    expect(withDefaultKind({ kind: 'SURFACE', surfaceTarget: 'WALL' }).kind).toBe('SURFACE');
  });

  it("leaves a vendor's listing with both kinds", () => {
    expect(withDefaultKind({ vendor: 'renoda-studyo' }).kind).toBeUndefined();
    expect(withDefaultKind({ vendor: '  ' }).kind).toBe('OBJECT');
  });

  it('keeps an explicit kind from the URL state', () => {
    expect(fromSearchParams(new URLSearchParams('kind=SURFACE')).kind).toBe('SURFACE');
    expect(withDefaultKind(fromSearchParams(new URLSearchParams('kind=SURFACE'))).kind).toBe('SURFACE');
    expect(fromSearchParams(toSearchParams({ kind: 'OBJECT', q: 'x' })).kind).toBe('OBJECT');
    expect(fromSearchParams(new URLSearchParams('kind=bogus')).kind).toBeUndefined();
    expect(fromSearchParams(new URLSearchParams('q=x')).kind).toBeUndefined();
  });

  it('never writes the default into the URL state', () => {
    expect(toSearchParams({}).has('kind')).toBe(false);
    expect(toSearchParams(withDefaultKind({})).get('kind')).toBe('OBJECT');
  });
});

describe('priceUnitSuffix (CV2-16b1a)', () => {
  it('names litres and square metres; objects have none', () => {
    expect(priceUnitSuffix('LITRE')).toBe('/L');
    expect(priceUnitSuffix('M2')).toBe('/m²');
    expect(priceUnitSuffix(null)).toBe('');
    expect(priceUnitSuffix(undefined)).toBe('');
  });
});

describe('productsPath (MOD-8)', () => {
  it('adds collapseSeries=true only when the caller opts in', () => {
    expect(productsPath({ category: 'kanepe', pageSize: 24 })).toBe('/products?category=kanepe&pageSize=24');
    expect(productsPath({ category: 'kanepe', pageSize: 24 }, true)).toBe(
      '/products?category=kanepe&pageSize=24&collapseSeries=true',
    );
  });

  it('keeps the default listing kind', () => {
    expect(productsPath({ pageSize: 24 }, true)).toBe('/products?pageSize=24&kind=OBJECT&collapseSeries=true');
  });

  it('is not a ProductQuery field, so a page URL never carries it', () => {
    expect(fromSearchParams(new URLSearchParams('collapseSeries=true&q=x'))).not.toHaveProperty('collapseSeries');
  });
});
