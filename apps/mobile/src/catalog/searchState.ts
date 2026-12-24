import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ProductCard, ProductDetail } from '@keyif/api-client';
import type { ProductFilters } from './catalog';
import { cardFamilyFromDetail } from './family';

const HISTORY_KEY = 'keyif.searchHistory';
const RECENT_KEY = 'keyif.recentlyViewed';
export type SearchParams = Record<string, string | string[] | undefined>;
const fields = ['q', 'category', 'city', 'vendor', 'sort'] as const;
const lists = ['colour', 'material', 'style'] as const;
const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;

export function filtersFromParams(params: SearchParams): ProductFilters {
  const result: ProductFilters = {};
  for (const field of fields) {
    const value = first(params[field]);
    if (value) Object.assign(result, { [field]: value });
  }
  for (const field of lists) {
    const value = first(params[field]);
    if (value) result[field] = value.split(',').filter(Boolean);
  }
  for (const field of ['priceMin', 'priceMax'] as const) {
    const value = first(params[field]);
    if (value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0) result[field] = Number(value);
  }
  if (first(params.has3d) === 'true') result.has3d = true;
  if (!['relevance', 'price_asc', 'price_desc', 'newest'].includes(result.sort ?? '')) delete result.sort;
  return result;
}

export function paramsFromFilters(filters: ProductFilters): SearchParams {
  const result: SearchParams = {};
  for (const field of fields) if (filters[field]) result[field] = filters[field];
  for (const field of lists) if (filters[field]?.length) result[field] = filters[field]!.join(',');
  for (const field of ['priceMin', 'priceMax'] as const) if (filters[field] !== undefined) result[field] = String(filters[field]);
  if (filters.has3d) result.has3d = 'true';
  return result;
}

export function activeFilterCount(filters: ProductFilters) {
  return [filters.category, filters.priceMin, filters.priceMax, filters.city, filters.has3d,
    ...(filters.colour ?? []), ...(filters.material ?? []), ...(filters.style ?? [])]
    .filter((value) => value !== undefined && value !== '').length;
}

async function readArray<T>(key: string): Promise<T[]> {
  try { const value: unknown = JSON.parse(await AsyncStorage.getItem(key) ?? '[]'); return Array.isArray(value) ? value as T[] : []; }
  catch { return []; }
}
export const getSearchHistory = () => readArray<string>(HISTORY_KEY);
export async function addSearchHistory(term: string) {
  const value = term.trim();
  if (!value) return getSearchHistory();
  const next = [value, ...(await getSearchHistory()).filter((item) => item !== value)].slice(0, 8);
  await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  return next;
}
export async function removeSearchHistory(term: string) {
  const next = (await getSearchHistory()).filter((item) => item !== term);
  await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  return next;
}
export async function clearSearchHistory() { await AsyncStorage.removeItem(HISTORY_KEY); }

export const getRecentlyViewed = () => readArray<ProductCard>(RECENT_KEY);
export async function recordRecentlyViewed(card: ProductCard) {
  const next = [card, ...(await getRecentlyViewed()).filter((item) => item.id !== card.id)].slice(0, 12);
  await AsyncStorage.setItem(RECENT_KEY, JSON.stringify(next));
  return next;
}
export function cardFromDetail(detail: ProductDetail): ProductCard {
  return { kind: detail.kind, id: detail.id, slug: detail.slug, name: detail.name, price: detail.price,
    currency: detail.currency, priceIndicative: detail.priceIndicative, displayOnly: detail.displayOnly,
    priceUnit: detail.kind === 'SURFACE' ? (detail.surface?.priceUnit ?? null) : null, category: { id: detail.category.id, slug: detail.category.slug, name: detail.category.name },
    vendor: { id: detail.vendor.id, slug: detail.vendor.slug, companyName: detail.vendor.companyName },
    images: detail.images.map(({ url, width, height }) => ({ url, width, height })),
    thumbnailUrl: detail.images[0]?.url ?? null, has3d: !!detail.asset, anchorType: detail.anchorType,
    allowedAnchors: detail.allowedAnchors, mountable: detail.mountable, carriesItems: detail.carriesItems, acceptsRecessed: detail.acceptsRecessed,
    // The detail contract does not expose bundle fields yet; the app does not show bundles.
    isBundle: false, bundleItemCount: 0,
    // OC-43: this card is kept on the device, where a saving would go stale when a piece changes its price.
    setOffer: null,
    averageScore: detail.averageScore, reviewCount: detail.reviewCount,
    family: cardFamilyFromDetail(detail),
    // MOD-8: the series block exists on list cards only; a card rebuilt from a detail never carries one.
    modular: detail.modular ? { ...detail.modular, series: null } : null,
    width: detail.width, height: detail.height, depth: detail.depth };
}
