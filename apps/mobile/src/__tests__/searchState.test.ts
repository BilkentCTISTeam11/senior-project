import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ProductCard } from '@keyif/api-client';
import { activeFilterCount, addSearchHistory, clearSearchHistory, filtersFromParams, getRecentlyViewed, getSearchHistory, paramsFromFilters, recordRecentlyViewed, removeSearchHistory } from '../catalog/searchState';

beforeEach(async () => { await AsyncStorage.clear(); });

test('history deduplicates, keeps eight newest terms, removes and clears', async () => {
  for (let index = 0; index < 9; index++) await addSearchHistory(`term${index}`);
  expect(await getSearchHistory()).toEqual(['term8', 'term7', 'term6', 'term5', 'term4', 'term3', 'term2', 'term1']);
  await addSearchHistory(' term4 ');
  expect((await getSearchHistory())[0]).toBe('term4');
  expect((await getSearchHistory()).filter((item) => item === 'term4')).toHaveLength(1);
  await removeSearchHistory('term4');
  expect(await getSearchHistory()).not.toContain('term4');
  await clearSearchHistory();
  expect(await getSearchHistory()).toEqual([]);
});

test('recent products deduplicate by id and keep twelve', async () => {
  for (let index = 0; index < 13; index++) await recordRecentlyViewed({ id: String(index) } as ProductCard);
  await recordRecentlyViewed({ id: '4', name: 'Updated' } as ProductCard);
  const recent = await getRecentlyViewed();
  expect(recent).toHaveLength(12);
  expect(recent[0]).toMatchObject({ id: '4', name: 'Updated' });
  expect(recent.filter((item) => item.id === '4')).toHaveLength(1);
});

test('filter params round trip including arrays, zero and boolean', () => {
  const filters = { q: 'kirmizi', category: 'chairs', colour: ['red', 'blue'], material: ['wood'], style: ['modern'], city: 'İstanbul', priceMin: 0, priceMax: 5000, has3d: true, sort: 'price_asc' as const };
  expect(filtersFromParams(paramsFromFilters(filters))).toEqual(filters);
  expect(activeFilterCount(filters)).toBe(9);
});
