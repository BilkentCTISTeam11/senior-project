import { describe, expect, it } from 'vitest';
import { fromSearchParams, nextProductPage, toSearchParams, type ProductPage } from './catalog.api';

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
