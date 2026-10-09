import { unwrap } from '@keyif/api-client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import type { ScanAsset, ScanProductPage } from './model';

export function useScanProducts(vendorId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['object-capture-products', vendorId],
    enabled,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => unwrap<ScanProductPage>(client.GET('/api/v1/vendor/products', {
      params: { query: { page: pageParam, pageSize: 30 } }, signal,
    })),
    getNextPageParam: (page) => page.page * page.pageSize < page.total ? page.page + 1 : undefined,
  });
}

// This route exists in VendorAssetsController: never poll the list's current/newest asset instead.
export function loadScanAsset(productId: string, assetId: string, signal: AbortSignal): Promise<ScanAsset> {
  return unwrap<ScanAsset>(client.GET('/api/v1/vendor/products/{productId}/assets/{assetId}', {
    params: { path: { productId, assetId } }, signal,
  }));
}

export async function findSentScanAsset(productId: string, bytes: number, startedAt: number): Promise<ScanAsset | null> {
  const result = await unwrap<{ assets: Array<ScanAsset & { fileSize: number | null; createdAt: string }> }>(
    client.GET('/api/v1/vendor/products/{productId}/assets', { params: { path: { productId } } }));
  return result.assets.find((asset) => asset.fileSize === bytes && Date.parse(asset.createdAt) >= startedAt) ?? null;
}
