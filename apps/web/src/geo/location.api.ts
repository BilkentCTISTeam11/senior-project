import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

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
  useQuery({
    queryKey: ['geo', 'cities'],
    queryFn: async () => {
      const rows = await api<{ city: string }[]>('/map/locations', { anonymous: true });
      return Array.from(new Set(rows.map((r) => r.city))).sort((a, b) => a.localeCompare(b, 'tr'));
    },
    staleTime: 5 * 60 * 1000,
  });
