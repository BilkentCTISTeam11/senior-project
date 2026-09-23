import { describe, expect, it } from 'vitest';
import { nextProductPage, type ProductPage } from './catalog.api';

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
