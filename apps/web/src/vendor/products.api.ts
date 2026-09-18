import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload } from '../api/client';

export type ProductStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE';
export type AssetStatus = 'PENDING' | 'VALIDATED' | 'REJECTED';
export type AnchorType = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
export type FixtureType =
  'NONE' | 'CHANDELIER' | 'PENDANT' | 'SPOT' | 'LED_STRIP' | 'FLOOR_LAMP' | 'TABLE_LAMP' | 'SCONCE';
export type VariantType = 'MATERIAL' | 'COLOUR' | 'FINISH';

export interface ProductVariantInput {
  id?: string;
  name: string;
  type: VariantType;
  value: string;
  priceDelta?: number;
  available?: boolean;
}

export interface ProductVariant extends ProductVariantInput {
  id: string;
  priceDelta: number;
  available: boolean;
}

export interface ProductInput {
  name: string;
  description?: string;
  categoryId: string;
  price: number;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
  fixtureType?: FixtureType;
  materials?: string[];
  colours?: string[];
  styleTags?: string[];
  externalUrl?: string;
  variants?: ProductVariantInput[];
}

export interface ProductImage {
  id: string;
  url: string;
  width: number | null;
  height: number | null;
  sortOrder: number;
}

export interface VendorProduct extends ProductInput {
  id: string;
  slug: string;
  currency: string;
  status: ProductStatus;
  images: ProductImage[];
  variants: ProductVariant[];
  createdAt: string;
  updatedAt: string;
}

export interface VendorProductListItem {
  id: string;
  slug: string;
  name: string;
  status: ProductStatus;
  price: number;
  currency: string;
  category: { id: string; slug: string; name: string };
  thumbnailUrl: string | null;
  asset: { id: string; status: AssetStatus; tier: string; rejectionReason: string | null } | null;
  variantCount: number;
  inquiryCount: number;
  viewCount: number;
  placeCount: number;
  updatedAt: string;
}

export interface VendorEntitlements {
  activeListings: { used: number; limit: number | null };
  plan: { id: string; code: string; name: string };
}

export interface VendorProductsPage {
  items: VendorProductListItem[];
  page: number;
  pageSize: number;
  total: number;
  entitlements: VendorEntitlements;
}

export interface VendorProductQuery {
  status?: ProductStatus;
  page?: number;
  pageSize?: number;
}

const productsKey = ['vendor', 'products'] as const;
const productKey = (id: string) => [...productsKey, id] as const;

function queryString(query: VendorProductQuery): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined) params.set(key, String(value));
  });
  const value = params.toString();
  return value ? `?${value}` : '';
}

export function useVendorProducts(query: VendorProductQuery) {
  return useQuery({
    queryKey: [...productsKey, query],
    queryFn: () => api<VendorProductsPage>(`/vendor/products${queryString(query)}`),
    placeholderData: keepPreviousData,
  });
}

export function useVendorProduct(id: string | undefined) {
  return useQuery({
    queryKey: productKey(id ?? ''),
    queryFn: () => api<VendorProduct>(`/vendor/products/${id}`),
    enabled: Boolean(id),
  });
}

function useProductMutation<TData, TVariables>(
  mutationFn: (variables: TVariables) => Promise<TData>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: productsKey }),
  });
}

export function useCreateProduct() {
  return useProductMutation((input: ProductInput) =>
    api<VendorProduct>('/vendor/products', { method: 'POST', body: input }),
  );
}

export function useUpdateProduct() {
  return useProductMutation(({ id, input }: { id: string; input: Partial<ProductInput> }) =>
    api<VendorProduct>(`/vendor/products/${id}`, { method: 'PATCH', body: input }),
  );
}

export function useActivateProduct() {
  return useProductMutation((id: string) =>
    api<VendorProduct>(`/vendor/products/${id}/activate`, { method: 'POST', body: {} }),
  );
}

export function useDeactivateProduct() {
  return useProductMutation((id: string) =>
    api<VendorProduct>(`/vendor/products/${id}/deactivate`, { method: 'POST', body: {} }),
  );
}

export function useDeleteProduct() {
  return useProductMutation((id: string) =>
    api<void>(`/vendor/products/${id}`, { method: 'DELETE' }),
  );
}

export function useUploadProductImage() {
  return useProductMutation(({ id, file }: { id: string; file: File }) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiUpload<ProductImage>(`/vendor/products/${id}/images`, formData);
  });
}

export function useReorderImages() {
  return useProductMutation(({ id, imageIds }: { id: string; imageIds: string[] }) =>
    api<ProductImage[]>(`/vendor/products/${id}/images/order`, {
      method: 'PUT',
      body: { imageIds },
    }),
  );
}

export function useDeleteImage() {
  return useProductMutation(({ id, imageId }: { id: string; imageId: string }) =>
    api<void>(`/vendor/products/${id}/images/${imageId}`, { method: 'DELETE' }),
  );
}
