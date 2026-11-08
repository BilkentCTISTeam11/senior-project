import { unwrap, type ReverseGeocode } from '@keyif/api-client';
import { useMemo } from 'react';
import { client } from '../api/client';
import { useMapLocations } from '../catalog/queries';

export function reverseGeocode(latitude: number, longitude: number): Promise<ReverseGeocode> {
  return unwrap<ReverseGeocode>(
    client.GET('/api/v1/geo/reverse', {
      params: {
        query: { lat: String(latitude), lng: String(longitude) },
      },
    }),
  );
}

export function useAvailableCities() {
  const locations = useMapLocations({});
  const cities = useMemo(
    () =>
      Array.from(new Set(locations.data?.map((location) => location.city) ?? [])).sort((a, b) =>
        a.localeCompare(b, 'tr'),
      ),
    [locations.data],
  );
  return { ...locations, data: cities };
}
