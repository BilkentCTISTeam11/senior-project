import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload } from '../api/client';
import { aiReviewPollInterval } from './aiReview';
import { type SetPiecePrice } from './setOfferPreview';

export type ProductStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE';
export type AssetStatus =
  | 'PENDING'
  | 'CONVERTING'
  | 'VALIDATING'
  | 'ADMIN_REVIEW'
  | 'VALIDATED'
  | 'REJECTED'
  | 'FAILED';

/** Statuses the worker is still moving through; the UI polls while any asset is in one. */
export const ASSET_IN_PROGRESS: AssetStatus[] = ['PENDING', 'CONVERTING', 'VALIDATING'];
export type AnchorType = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
export type FixtureType =
  | 'NONE'
  | 'CHANDELIER'
  | 'PENDANT'
  | 'SPOT'
  | 'LED_STRIP'
  | 'FLOOR_LAMP'
  | 'TABLE_LAMP'
  | 'SCONCE'
  | 'PANEL'
  | 'LINEAR';
export type VariantType = 'MATERIAL' | 'COLOUR' | 'FINISH';

export interface ProductVariantInput {
  id?: string;
  name: string;
  type: VariantType;
  value: string;
  priceDelta?: number;
  available?: boolean;
  sku?: string | null;
  stock?: number | null;
  minStock?: number | null;
  leadTimeDays?: number | null;
}

export interface ProductVariant extends ProductVariantInput {
  id: string;
  priceDelta: number;
  available: boolean;
}

/** One member's fixed placement inside a bundle (task 19) — offsets in metres, rotation in radians. */
export interface BundleMemberInput {
  productId: string;
  offsetX?: number;
  offsetY?: number;
  offsetZ?: number;
  rotationDelta?: number;
}

export interface BundleMember extends Required<BundleMemberInput> {
  product: { id: string; slug: string; name: string; thumbnailUrl: string | null };
}

export interface SurfaceSpec {
  targets: ('FLOOR' | 'WALL' | 'CEILING')[];
  priceUnit: 'M2' | 'LITRE';
  repeatWidth: number;
  repeatHeight: number;
  paintHex?: string | null;
  paintCode?: string | null;
  coverageM2PerLitre?: number | null;
  coats?: number;
  wastePct?: number | null;
  packM2?: number | null;
  colorMapUrl?: string | null;
  normalMapUrl?: string | null;
  roughnessMapUrl?: string | null;
}
export interface OpeningSpec {
  openingType: 'DOOR' | 'WINDOW';
  operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING' | 'FIXED' | 'TILT_TURN';
  /** CV2-16d0a: optional (null = as before). Metres. */
  clearWidth?: number | null;
  clearHeight?: number | null;
  sillHeight?: number | null;
  slideDepth?: number | null;
  stackHint?: 'LEFT' | 'RIGHT' | null;
  /**
   * CV2-16g1b-1a-i: how a SLIDING product moves (importer-only; the vendor form never sends it and the API refuses it). Read-only here.
   * For SURFACE `clearWidth/clearHeight` are the hole the leaf overhangs.
   */
  slideMode?: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null;
}
import { type ProductLightSpec } from '../editor/lightProfiles.api';
export type { ProductLightSpec };

export interface ProductLightSpecInput {
  lightType?: string | null;
  profileId?: string | null;
  lumens?: number | null;
  cct?: number | null;
}

/** CV2-21 21a0: the curtain type of a perde listing (Tül / Fon / Karartma). */
export type CurtainType = 'SHEER' | 'DRAPE' | 'BLACKOUT';
export const CURTAIN_TYPES: readonly CurtainType[] = ['SHEER', 'DRAPE', 'BLACKOUT'];
export const defaultSurface = (): SurfaceSpec => ({
  targets: ['FLOOR'],
  priceUnit: 'M2',
  repeatWidth: 1,
  repeatHeight: 1,
  coats: 2,
});
export interface ProductInput {
  kind?: 'OBJECT' | 'SURFACE';
  surface?: SurfaceSpec | null;
  opening?: OpeningSpec | null;
  /** CV2-21: only for OBJECT listings in the perde leaf; null removes the type. The response is null outside perde. */
  curtain?: { curtainType: CurtainType } | null;
  /** S7-02 (Işık-2): photometric profile settings of a lighting OBJECT product. */
  lightSpec?: ProductLightSpecInput | null;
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
  brand?: string | null;
  sku?: string | null;
  variants?: ProductVariantInput[];
  isBundle?: boolean;
  bundleMembers?: BundleMemberInput[];
  /** PRO-V1-25: the seller sends samples of it. The API refuses to turn it on while the feature is off. */
  offersSamples?: boolean;
}

export interface ProductImage {
  id: string;
  url: string;
  width: number | null;
  height: number | null;
  sortOrder: number;
}

/** CV2-05v-3c: read-only family context of a listing (the Renoda team manages the options). */
export interface VendorFamilyContext {
  id: string;
  label: string;
  memberCount: number;
}

export interface VendorProduct extends Omit<ProductInput, 'bundleMembers' | 'lightSpec'> {
  id: string;
  slug: string;
  currency: string;
  status: ProductStatus;
  lightSpec?: ProductLightSpec | null;
  images: ProductImage[];
  variants: ProductVariant[];
  isBundle: boolean;
  bundleMembers: BundleMember[];
  createdAt: string;
  updatedAt: string;
  takenDownAt: string | null;
  takedownReason: string | null;
  /** Present on the detail response; null when the listing is not a family member. */
  family?: VendorFamilyContext | null;
  /** OC-43, detail response only: `setPiecePrice` of each member of a set, by product id. */
  setPiecePrices?: Record<string, SetPiecePrice>;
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
  isBundle: boolean;
  /** OC-43: what it counts for as a piece of a set. Absent from an older API. */
  setPiecePrice?: SetPiecePrice;
  sku: string | null;
  brand: string | null;
  imageCount: number;
  variantCount: number;
  inquiryCount: number;
  viewCount: number;
  placeCount: number;
  updatedAt: string;
  /** A11: taken down by the Renoda team; hidden from customers until the team restores it. */
  takenDownAt: string | null;
  takedownReason: string | null;
  family?: VendorFamilyContext | null;
}

/**
 * The API's `AssetTier` enum (`schema.prisma`). This read 'TIER1_MISSING' until OC-10a part 10: a typo for TIER1_TEAM
 * (no code compared against it, so nothing changes behaviour). TIER3_PHOTO_MODEL is a version a vendor accepted from a
 * model built from their photos.
 */
export type AssetTier = 'TIER1_TEAM' | 'TIER2_PARAMETRIC' | 'TIER3_VENDOR_SCAN' | 'TIER3_PHOTO_MODEL';
export type AssetSourceFormat = 'GLB' | 'GLTF' | 'OBJ' | 'FBX' | 'USDZ' | 'GENERATED';

export interface VendorAsset {
  id: string;
  productId: string;
  tier: AssetTier;
  sourceFormat: AssetSourceFormat;
  glbUrl: string | null;
  usdzUrl: string | null;
  thumbnailUrl: string | null;
  triangleCount: number | null;
  fileSize: number | null;
  boundsWidth: number | null;
  boundsDepth: number | null;
  boundsHeight: number | null;
  reviewedAt: string | null;
  /** CV2-09a1: revision for the recess edit and the raw moderated fields. */
  updatedAt: string;
  recessDepth: number | null;
  recessShape: string | null;
  version: number;
  status: AssetStatus;
  rejectionReason: string | null;
  isCurrent: boolean;
  createdAt: string;
  /**
   * OC-08: what a vendor gets of the AI judge (`vendorAiReview`): null, `{ status: 'PENDING' }` or `{ status: 'DONE',
   * advice, band? }`. Kept `unknown` and read through `vendorAiReviewOf` (`./aiReview`), so that nothing else a response might carry
   * (a score, a flaw, a note, a model name) has a field to be read from (OC-00 rule 12).
   */
  aiReview?: unknown;
  /** OC-07: the repair's review renders, signed anew on every response; parsed where shown (`components/capture/repairPanes`). */
  repairReview?: unknown;
  /** OC-00 rule 28 (b): this rejected scan can be checked again against the current listed size (`useRecheckAssetSize`). Absent from an older API. */
  sizeRecheck?: boolean;
  /** The root this version was made from (a repair or refined child), or null. Absent from an older API. */
  repairSourceAssetId?: string | null;
  /** OC-11 slice 2b: a refined child's state (codes only), read through `refinementOf` (`./refinement`). */
  refinement?: unknown;
}

/**
 * How often the vendor's asset list is refetched: every 2.5 s while the worker moves a version. With `tips` (the
 * model page, which shows the AI's tips; OC-09 D6) also while a version's tips are PENDING, at the pace of
 * `aiReviewPollInterval`. Without `tips` a page never polls for them.
 */
export function vendorAssetsPollInterval(assets: readonly Pick<VendorAsset, 'status' | 'aiReview' | 'createdAt'>[] | undefined, now: number, tips = false): number | false {
  if (!assets) return false;
  if (assets.some((asset) => ASSET_IN_PROGRESS.includes(asset.status))) return 2500;
  return tips ? aiReviewPollInterval(assets, now) : false;
}

export interface AssetBudget {
  maxTriangles: number;
  maxFileBytes: number;
  maxTexturePx: number;
}

export interface VendorAssetsResponse {
  budget: AssetBudget;
  assets: VendorAsset[];
}

export interface VendorEntitlements {
  activeListings: { used: number; limit: number | null };
  plan: { id: string; code: string; name: string };
  /** S4-01: the panel shows no plan name or price (the panel demo store). */
  planHidden?: boolean;
}

export interface VendorProductsPage {
  items: VendorProductListItem[];
  page: number;
  pageSize: number;
  total: number;
  counts: { all: number; DRAFT: number; ACTIVE: number; INACTIVE: number };
  entitlements: VendorEntitlements;
  /** What this environment has switched on; optional for older API builds. PRO-V1-25: sample requests. */
  features?: { sampleRequests?: boolean };
}

export interface VendorProductQuery {
  status?: ProductStatus;
  page?: number;
  pageSize?: number;
  /** Words of the product name; absent or empty = no filter. */
  q?: string;
}

const productsKey = ['vendor', 'products'] as const;
export const productKey = (id: string) => [...productsKey, id] as const;

function queryString(query: VendorProductQuery): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== '') params.set(key, String(value));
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

export const assetsKey = (productId: string) => [...productKey(productId), 'assets'] as const;

/**
 * The versions of a product. `tips: true` is for the page that shows the AI's tips: it also polls while tips are
 * PENDING and refetches when the tab becomes visible again (the app's queries do not refetch on focus by default), so
 * tips that come late appear without a reload. Background tabs do not poll (react-query's default).
 */
export function useVendorAssets(productId: string | undefined, options: { tips?: boolean } = {}) {
  const tips = options.tips === true;
  return useQuery({
    queryKey: assetsKey(productId ?? ''),
    queryFn: () => api<VendorAssetsResponse>(`/vendor/products/${productId}/assets`),
    enabled: Boolean(productId),
    refetchInterval: (query) => vendorAssetsPollInterval(query.state.data?.assets, Date.now(), tips),
    refetchOnWindowFocus: (query) => (tips && aiReviewPollInterval(query.state.data?.assets ?? [], Date.now()) !== false ? 'always' : false),
  });
}

export function useUploadAsset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, file }: { id: string; file: File }) => {
      const formData = new FormData();
      formData.append('file', file);
      return apiUpload<VendorAsset>(`/vendor/products/${id}/assets/upload`, formData);
    },
    onSuccess: (_data, { id }) =>
      void queryClient.invalidateQueries({ queryKey: assetsKey(id) }),
  });
}

export function useMakeAssetCurrent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, assetId }: { id: string; assetId: string }) =>
      api<VendorAsset>(`/vendor/products/${id}/assets/${assetId}/make-current`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: (_data, { id }) =>
      void queryClient.invalidateQueries({ queryKey: assetsKey(id) }),
  });
}

/**
 * OC-00 rule 28 (b): checks a scan turned down for its size alone again, against the product's current listed size, from
 * the file stored with it (no new scan). The answer is the new version (or, for a repeat, the one still on its way); the
 * list is read again either way, so the page follows the newest version.
 */
export function useRecheckAssetSize() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, assetId }: { id: string; assetId: string }) =>
      api<VendorAsset & { created?: boolean }>(`/vendor/products/${id}/assets/${assetId}/size-recheck`, { method: 'POST', body: {} }),
    onSettled: (_data, _error, { id }) => void queryClient.invalidateQueries({ queryKey: assetsKey(id) }),
  });
}

export function useUploadSurfaceTexture() {
  return useProductMutation(({ id, slot, file }: { id: string; slot: string; file: File }) => {
    const body = new FormData();
    body.append('file', file);
    return apiUpload<SurfaceSpec>(`/vendor/products/${id}/surface-textures/${slot}`, body);
  });
}
export function useDeleteSurfaceTexture() {
  return useProductMutation(({ id, slot }: { id: string; slot: string }) =>
    api<SurfaceSpec>(`/vendor/products/${id}/surface-textures/${slot}`, { method: 'DELETE' }),
  );
}

export function useUploadProductLightIes() {
  return useProductMutation(
    ({
      id,
      file,
      sourceUrl,
      licenceTerms,
    }: {
      id: string;
      file: File;
      sourceUrl: string;
      licenceTerms: string;
    }) => {
      const body = new FormData();
      body.append('file', file);
      body.append('sourceUrl', sourceUrl);
      body.append('licenceTerms', licenceTerms);
      return apiUpload<ProductLightSpec>(`/vendor/products/${id}/light-ies`, body);
    },
  );
}

export function useDeleteProductLightIes() {
  return useProductMutation(({ id }: { id: string }) =>
    api<ProductLightSpec | null>(`/vendor/products/${id}/light-ies`, { method: 'DELETE' }),
  );
}
