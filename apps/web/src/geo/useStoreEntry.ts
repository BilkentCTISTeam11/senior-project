import { useAllMapLocations } from '../catalog/catalog.api';
import { cityWithStores } from './locationForCity';
import { useLocationStore } from './location.store';

/**
 * The header's "Mağazalar" entry: the chosen city's map and store count when that city has stores, else every store.
 * `count` is 0 while the list loads or after it fails.
 */
export function useStoreEntry(): { href: string; count: number } {
  const city = useLocationStore((state) => state.city);
  const stores = useAllMapLocations();
  const rows = stores.isError ? [] : (stores.data ?? []);
  const mapCity = cityWithStores(city, Array.from(new Set(rows.map((row) => row.city))));
  if (!mapCity) return { href: '/map', count: rows.length };
  const count = rows.filter(
    (row) => row.city.trim().localeCompare(mapCity.trim(), 'tr', { sensitivity: 'base' }) === 0,
  ).length;
  return { href: `/map?city=${encodeURIComponent(mapCity)}`, count };
}
