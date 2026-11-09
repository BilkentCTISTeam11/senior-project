import { api } from '../api/client';
import { useAllMapLocations } from '../catalog/catalog.api';

interface ReverseGeocodeResult {
  city: string | null;
  district: string | null;
}

export async function reverseGeocode(latitude: number, longitude: number): Promise<ReverseGeocodeResult> {
  return api<ReverseGeocodeResult>(
    `/geo/reverse?lat=${encodeURIComponent(latitude)}&lng=${encodeURIComponent(longitude)}`,
    { anonymous: true },
  );
}

/** Distinct cities with an active store location, for the manual location picker. */
export const useAvailableCities = () =>
  useAllMapLocations((rows) => {
    const cities = new Map<string, string>();
    for (const row of rows) {
      const key = row.city.trim().toLocaleLowerCase('tr');
      if (!cities.has(key)) cities.set(key, row.city);
    }
    return [...cities.values()].sort((a, b) => a.localeCompare(b, 'tr'));
  });
