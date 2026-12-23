import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import type { CategoryNode } from '../catalog/categories.api';
import {
  acceptedCategories,
  type CatalogFilters,
  filterChips,
  filterQuery,
  loosenedFilters,
  numbersFromDraft,
} from './catalogFilters';

const t = ((key: string, params?: Record<string, unknown>) => (params ? `${key}${JSON.stringify(params)}` : key)) as unknown as TFunction;
const node = (slug: string, children: CategoryNode[] = [], productCount = 1): CategoryNode => ({
  id: slug, slug, name: slug, nameEn: null, depth: 0, productCount, children,
});

describe('filterQuery', () => {
  it('maps the filters to the API parameters and leaves unset ones out', () => {
    expect(filterQuery({ priceMax: 500, colour: ['yeşil'], maxWidthCm: 90 })).toEqual({
      priceMin: undefined, priceMax: 500, colour: ['yeşil'], maxWidthCm: 90, maxDepthCm: undefined, maxHeightCm: undefined,
    });
  });
  it('"fits" caps each side at the space, never above a smaller typed maximum', () => {
    const space = { width: 1.15, depth: 0.6237, height: 0.75 };
    expect(filterQuery({ fits: true, maxWidthCm: 100 }, space)).toMatchObject({ maxWidthCm: 100, maxDepthCm: 62.4, maxHeightCm: 75 });
    expect(filterQuery({ fits: true, maxWidthCm: 200 }, space)).toMatchObject({ maxWidthCm: 115 });
    // A host surface has no height limit, and without a space the choice does nothing.
    expect(filterQuery({ fits: true }, { width: 1, depth: 0.5 }).maxHeightCm).toBeUndefined();
    expect(filterQuery({ fits: true })).toMatchObject({ maxWidthCm: undefined });
  });
});

describe('filterChips', () => {
  const filters: CatalogFilters = { priceMin: 100, colour: ['bej', 'yeşil'], maxWidthCm: 90, maxHeightCm: 75, fits: true };
  it('has one removable chip per active filter; removing one keeps the rest', () => {
    const chips = filterChips(filters, { width: 1, depth: 1 }, t);
    expect(chips.map((chip) => chip.key)).toEqual(['fits', 'price', 'maxWidthCm', 'maxHeightCm', 'colour:bej', 'colour:yeşil']);
    expect(chips.find((chip) => chip.key === 'colour:bej')!.remove(filters)).toEqual({ ...filters, colour: ['yeşil'] });
    expect(chips.find((chip) => chip.key === 'maxWidthCm')!.remove(filters).maxWidthCm).toBeUndefined();
  });
  it('shows no "fits" chip where the space is not known', () => {
    expect(filterChips({ fits: true }, undefined, t)).toEqual([]);
  });
});

it('loosenedFilters gives one alternative per filter group, colours together', () => {
  const filters: CatalogFilters = { priceMax: 100, colour: ['bej', 'yeşil'], maxWidthCm: 90 };
  const options = loosenedFilters(filters, undefined, t);
  expect(options.map((option) => option.key)).toEqual(['price', 'maxWidthCm', 'colour']);
  expect(options[2]!.filters).toEqual({ ...filters, colour: undefined });
  expect(options[2]!.label).toBe('bej, yeşil');
});

describe('numbersFromDraft', () => {
  it('ignores empty, invalid and non-positive sizes and orders the price range', () => {
    expect(numbersFromDraft({ priceMin: '900', priceMax: '100', maxWidthCm: '', maxDepthCm: '0', maxHeightCm: 'x' })).toEqual({
      priceMin: 100, priceMax: 900, maxWidthCm: undefined, maxDepthCm: undefined, maxHeightCm: undefined,
    });
    expect(numbersFromDraft({ priceMin: '0', priceMax: '', maxWidthCm: '62.5', maxDepthCm: '', maxHeightCm: '' })).toMatchObject({ priceMin: 0, maxWidthCm: 62.5 });
  });
});

describe('acceptedCategories', () => {
  const tree = [node('oturma', [node('kanepe')]), node('dekor', [node('vazo'), node('yastik')], 2), node('bedding', [node('yorgan')])];
  const accepts = (slug: string) => !['yastik', 'yorgan'].includes(slug);
  it('keeps whole branches and opens only the ones with a refused category', () => {
    expect(acceptedCategories(tree, accepts)).toEqual({ slugs: ['oturma', 'vazo'], narrowed: true });
    expect(acceptedCategories([tree[0]!], accepts)).toEqual({ slugs: ['oturma'], narrowed: false });
    expect(acceptedCategories([tree[2]!], accepts)).toEqual({ slugs: [], narrowed: true });
  });
  it('does not narrow when an opened branch holds products of its own (they would be lost)', () => {
    expect(acceptedCategories([node('dekor', [node('vazo'), node('yastik')], 5)], accepts)).toEqual({ slugs: ['dekor'], narrowed: false });
  });
});
