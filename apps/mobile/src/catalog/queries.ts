import { unwrap, type MapLocation, type ProductCard, type ProductDetail, type VendorProfile } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import { useSession } from '../auth/session';

export function useProduct(slug?: string) {
  return useQuery({ queryKey: ['product', slug], enabled: !!slug, queryFn: () => unwrap<ProductDetail>(client.GET('/api/v1/products/{slug}', { params: { path: { slug: slug ?? '' } } })) });
}
export function useVendor(slug?: string) {
  return useQuery({ queryKey: ['vendor', slug], enabled: !!slug, queryFn: () => unwrap<VendorProfile>(client.GET('/api/v1/vendors/{slug}', { params: { path: { slug: slug ?? '' } } })) });
}
export function useMapLocations(filters: { city?: string; category?: string; vendor?: string }) {
  return useQuery({ queryKey: ['map-locations', filters], queryFn: () => unwrap<MapLocation[]>(client.GET('/api/v1/map/locations', { params: { query: filters } })) });
}
export function useFavorites() {
  const authenticated = useSession((state) => state.status === 'authenticated');
  return useQuery({ queryKey: ['favorites', 'list'], enabled: authenticated, queryFn: () => unwrap<ProductCard[]>(client.GET('/api/v1/favorites')) });
}
