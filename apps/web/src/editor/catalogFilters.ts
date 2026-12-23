import { useQueries } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { SURFACE_OVERHANG } from '@keyif/scene-engine';
import { api } from '../api/client';
import { type ProductCard, type ProductPage, type ProductQuery, productsPath } from '../catalog/catalog.api';
import type { CategoryNode } from '../catalog/categories.api';
import { activeFilterChips } from '../components/catalog/FilteredListing';

/**
 * GENEL-05: the filters of the editor catalogue. Every one is a parameter of `GET /products`, so the count, the paging and
 * the filter options are the server's; nothing is filtered on the loaded pages.
 */
export interface CatalogFilters {
  priceMin?: number;
  priceMax?: number;
  colour?: string[];
  maxWidthCm?: number;
  maxDepthCm?: number;
  maxHeightCm?: number;
  /** Only what fits the known space (`CatalogSpace`). */
  fits?: boolean;
}

/** A space the editor knows, in metres: what is being replaced, or the surface of a host (no height limit). */
export interface CatalogSpace {
  width: number;
  depth: number;
  height?: number;
  kind?: 'replace' | 'host';
}

export const SIZE_FIELDS = ['maxWidthCm', 'maxDepthCm', 'maxHeightCm'] as const;
/** The filters that are typed as a number. */
export const NUMBER_FIELDS = ['priceMin', 'priceMax', ...SIZE_FIELDS] as const;
export type NumberField = (typeof NUMBER_FIELDS)[number];

/** Centimetres to one decimal, rounded up. */
const cm = (metres: number): number => Math.ceil(metres * 1000 - 1e-6) / 10;

/**
 * The limit for `metres`, so the space's own size always passes: the API divides by 100, and for some sizes (0.7 cm) the result
 * is a hair below the stored one.
 */
const limitCm = (metres: number): number => {
  const value = cm(metres);
  return value / 100 < metres ? value + 0.01 : value;
};

export const spaceSizeCm = (space: CatalogSpace) => ({
  width: cm(space.width),
  depth: cm(space.depth),
  height: space.height === undefined ? undefined : cm(space.height),
});

const smaller = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);

/** The API parameters of the filters. */
export function filterQuery(
  filters: CatalogFilters,
  space?: CatalogSpace,
): Pick<ProductQuery, 'priceMin' | 'priceMax' | 'colour' | 'maxWidthCm' | 'maxDepthCm' | 'maxHeightCm'> {
  // The placement rule lets something stand 2 cm over each edge of its host.
  const over = space?.kind === 'host' ? 2 * SURFACE_OVERHANG : 0;
  const limit = filters.fits ? space : undefined;
  return {
    priceMin: filters.priceMin,
    priceMax: filters.priceMax,
    colour: filters.colour,
    maxWidthCm: smaller(filters.maxWidthCm, limit && limitCm(limit.width + over)),
    maxDepthCm: smaller(filters.maxDepthCm, limit && limitCm(limit.depth + over)),
    maxHeightCm: smaller(filters.maxHeightCm, limit?.height === undefined ? undefined : limitCm(limit.height)),
  };
}

/** "Fits here" in words, with the size it stands for. */
export function fitsLabel(space: CatalogSpace, t: TFunction): string {
  const { width, depth, height } = spaceSizeCm(space);
  return t(space.kind === 'host' ? 'catalog.filters.fitsOn' : 'catalog.filters.fitsPlace', {
    size: [width, depth, ...(height === undefined ? [] : [height])].map(Math.round).join('×'),
  });
}

export interface CatalogFilterChip {
  key: string;
  label: string;
  remove: (filters: CatalogFilters) => CatalogFilters;
}

/** One removable chip per active filter; price and colour are the consumer listing's own. */
export function filterChips(filters: CatalogFilters, space: CatalogSpace | undefined, t: TFunction): CatalogFilterChip[] {
  const { priceMin, priceMax, colour } = filters;
  const shared: CatalogFilterChip[] = activeFilterChips({ priceMin, priceMax, colour }, t).map((chip) => ({
    key: chip.key,
    label: chip.label,
    remove: (f) => ({ ...f, ...chip.remove({ priceMin: f.priceMin, priceMax: f.priceMax, colour: f.colour }) }),
  }));
  const isPrice = (chip: CatalogFilterChip) => chip.key === 'price';
  return [
    ...(filters.fits && space
      ? [{ key: 'fits', label: fitsLabel(space, t), remove: (f: CatalogFilters) => ({ ...f, fits: undefined }) }]
      : []),
    ...shared.filter(isPrice),
    ...SIZE_FIELDS.filter((field) => filters[field] !== undefined).map((field) => ({
      key: field,
      label: t(`catalog.filters.${field}`, { cm: filters[field] }),
      remove: (f: CatalogFilters) => ({ ...f, [field]: undefined }),
    })),
    ...shared.filter((chip) => !isPrice(chip)),
  ];
}

/** What to offer when nothing is found: the filters without one group each (all colours are one group). */
export function loosenedFilters(
  filters: CatalogFilters,
  space: CatalogSpace | undefined,
  t: TFunction,
): { key: string; label: string; filters: CatalogFilters }[] {
  const single = filterChips({ ...filters, colour: undefined }, space, t).map((chip) => ({
    key: chip.key,
    label: chip.label,
    filters: chip.remove(filters),
  }));
  return filters.colour?.length
    ? [...single, { key: 'colour', label: filters.colour.join(', '), filters: { ...filters, colour: undefined } }]
    : single;
}

/** A number as people write it: a dot or a comma, three digits after it are thousands ("15.000"), fewer are decimals ("62,5"). */
const readNumber = (value: string): number => {
  const compact = value.replace(/\s/g, '');
  const plain = (/^0[.,]/.test(compact) ? compact : compact.replace(/[.,](?=\d{3}(?!\d))/g, '')).replace(',', '.');
  return plain === '' ? NaN : Number(plain);
};

/** The typed fields of the filter form as numbers (an empty, invalid or non-positive size is no limit). */
export function numbersFromDraft(draft: Record<NumberField, string>): Record<NumberField, number | undefined> {
  const parse = (value: string, min: number) => {
    // Two decimals at most: a third would read as thousands when the form shows the number again.
    const number = Math.round(readNumber(value) * 100) / 100;
    return Number.isFinite(number) && number >= min ? number : undefined;
  };
  let priceMin = parse(draft.priceMin, 0);
  let priceMax = parse(draft.priceMax, 0);
  if (priceMin !== undefined && priceMax !== undefined && priceMin > priceMax) [priceMin, priceMax] = [priceMax, priceMin];
  return {
    priceMin,
    priceMax,
    maxWidthCm: parse(draft.maxWidthCm, 0.1),
    maxDepthCm: parse(draft.maxDepthCm, 0.1),
    maxHeightCm: parse(draft.maxHeightCm, 0.1),
  };
}

/**
 * The branches of `nodes` a host accepts, as few slugs as possible (the API includes descendants): a branch without a refused
 * category stays whole, one with a refused category is opened. A branch that also holds products of its own is never opened,
 * because a list of its children would lose them (the client filter then still hides the refused ones).
 */
export function acceptedCategories(
  nodes: readonly CategoryNode[],
  accepts: (slug: string) => boolean,
): { slugs: string[]; narrowed: boolean } {
  const slugs: string[] = [];
  let narrowed = false;
  for (const node of nodes) {
    if (node.children.length === 0) {
      if (accepts(node.slug)) slugs.push(node.slug);
      else narrowed = true;
      continue;
    }
    const below = acceptedCategories(node.children, accepts);
    const ownProducts = node.productCount > node.children.reduce((sum, child) => sum + child.productCount, 0);
    if (!below.narrowed || ownProducts) slugs.push(node.slug);
    else {
      slugs.push(...below.slugs);
      narrowed = true;
    }
  }
  return { slugs, narrowed };
}

export interface ProductTotals {
  /** Result count per query; `undefined` while loading, when it failed, or for a `null` query. */
  totals: (number | undefined)[];
  /** Per query: no answer yet. A count that failed once is not waited for (its retry may still correct it). */
  pending: boolean[];
}

/**
 * Result counts only (one product per request, kept like the catalogue's own pages). Pass `null` to skip one. With `listable` the
 * products the list hides itself are left out of the count, as far as the query's own `pageSize` shows them.
 */
export function useProductTotals(
  queries: readonly (ProductQuery | null)[],
  { collapseSeries = false, listable }: { collapseSeries?: boolean; listable?: (card: ProductCard) => boolean } = {},
): ProductTotals {
  return useQueries({
    queries: queries.map((query) => ({
      queryKey: ['products', 'total', query, { collapseSeries }],
      queryFn: () => api<ProductPage>(productsPath({ pageSize: 1, ...query }, collapseSeries)),
      select: (page: ProductPage) => page.total - (listable ? page.items.filter((card) => !listable(card)).length : 0),
      enabled: query !== null,
      staleTime: 5 * 60_000,
    })),
    combine: (results) => ({
      totals: results.map((result) => result.data),
      pending: results.map((result, index) => queries[index] !== null && result.isPending && result.failureCount === 0),
    }),
  });
}
