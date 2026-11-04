import { useTranslation } from 'react-i18next';
import { toErrorText } from '../lib/errorText';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type CostSummary, type HeightMap, type ValidationResult, type ProxyTemplate } from '@keyif/scene-engine';
import { api, isApiError } from '../api/client';
import { useEditorStore } from './editor.store';
import { showToast } from '../components/ui/Toast';
import { type OpeningSpec, type SurfaceSpec } from './surfaceProducts';
import { type FamilyAxis, type ProductFamilyDetail } from '../catalog/family';

export interface EditorProduct {
  kind?: 'OBJECT' | 'SURFACE';
  surface?: SurfaceSpec | null;
  opening?: OpeningSpec | null;
  id: string;
  slug: string;
  name: string;
  price: number;
  currency: string;
  /** CV2-16b1a: an importer's estimate ("Tahmini"); absent on older payloads. */
  priceIndicative?: boolean;
  width: number;
  depth: number;
  height: number;
  anchorType: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  allowedAnchors?: EditorProduct['anchorType'][];
  mountable?: boolean;
  carriesItems?: boolean;
  /** CV2-09a1: the category may host recessed guests. Inert until 09a2/09b1 read it. */
  acceptsRecessed?: boolean;
  /** CV2-09a1: server-derived, 0/false/null while the API gate is off. Never client authority. */
  resolvedRecessDepth?: number;
  recessEligible?: boolean;
  recessPlacementReason?: 'recess-depth' | 'recess-shape' | null;
  fixtureType: string;
  categorySlug?: string;
  thumbnailUrl: string | null;
  available: boolean;
  /** CV2-05v-2a: the family of this product (also set for a withdrawn placed sibling), the member's own axis and how many
   *  visible picker members the family has (0 without one). Absent on older payloads. */
  familyId?: string | null;
  familyAxis?: FamilyAxis | null;
  familyMemberCount?: number;
  vendor: { id: string; slug: string; companyName: string };
  variants: {
    id: string;
    name: string;
    type: 'MATERIAL' | 'COLOUR' | 'FINISH';
    value: string;
    priceDelta: number;
    available: boolean;
  }[];
  asset: {
    id: string;
    version: number;
    tier: string;
    glbUrl: string | null;
    mobileGlbUrl?: string | null;
    heightMap?: HeightMap | null;
    boundsWidth?: number | null;
    boundsDepth?: number | null;
    boundsHeight?: number | null;
    /** Null on a non-current fallback `asset` (the API masks it), so null here does NOT mean "inherit":
     *  recess consumers read `currentValidatedAsset` and the resolved fields, never these two on `asset`. */
    recessDepth?: number | null;
    recessShape?: string | null;
  } | null;
  /** CV2-09a1: the strict isCurrent && VALIDATED asset (never the legacy fallback above); null when none. */
  currentValidatedAsset?: NonNullable<EditorProduct['asset']> | null;
  assetVersions: { version: number; glbUrl: string | null; mobileGlbUrl?: string | null }[];
  /** task 19: a set of other products placed together with one click (`addBundle`), each a fully
   *  independent `PlacedItem` afterwards — this product itself is never placed. */
  isBundle?: boolean;
  bundleMembers?: {
    offsetX: number;
    offsetY: number;
    offsetZ: number;
    rotationDelta: number;
    product: EditorProduct;
  }[];
}

export interface DesignView {
  id: string;
  roomId: string;
  name: string;
  version: number;
  itemCount: number;
  thumbnailUrl: string | null;
  scene: SceneDocument;
  createdAt: string;
  updatedAt: string;
}

export interface DesignWithEvaluation extends DesignView {
  validation: ValidationResult;
  cost: CostSummary;
}

export interface RoomView {
  id: string;
  name: string;
  source: string;
  area: number;
  ceilingHeight: number;
  designCount: number;
  document: RoomDocument;
  updatedAt: string;
}

export const useDesign = (id: string | undefined) =>
  useQuery({
    queryKey: ['design', id],
    queryFn: () => api<DesignWithEvaluation>(`/designs/${id}`),
    enabled: Boolean(id),
    staleTime: Infinity,
  });

export const useRoom = (id: string | undefined) =>
  useQuery({
    queryKey: ['room', id],
    queryFn: () => api<RoomView>(`/rooms/${id}`),
    enabled: Boolean(id),
    staleTime: Infinity,
  });

/** The batch endpoint answers at most this many ids per request (products.controller `batch`). */
export const PRODUCTS_BATCH_LIMIT = 100;

export async function fetchProductsBatch(ids: string[]): Promise<EditorProduct[]> {
  if (ids.length === 0) return [];
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += PRODUCTS_BATCH_LIMIT) chunks.push(unique.slice(i, i + PRODUCTS_BATCH_LIMIT));
  const pages = await Promise.all(
    chunks.map((chunk) =>
      api<EditorProduct[]>(`/products/batch?ids=${encodeURIComponent(chunk.join(','))}`, { anonymous: true }),
    ),
  );
  return mapEditorAssetUrls(pages.flat());
}

/**
 * CV2-15: every device tier gets the lighter 1024 derivative (`mobileGlbUrl`) for ordinary items. CV2-09b1:
 * `currentValidatedAsset.glbUrl` (the primary model recess participants use) is never replaced by `mobileGlbUrl`,
 * because derivative geometry equivalence is not established; a positive-depth recessed guest also keeps its primary
 * url in `asset`/`assetVersions`, so it never falls back to a legacy or pinned derivative. Roots and every ordinary
 * product are mapped. The gate-aware guest signal is `resolvedRecessDepth`, which is 0 while the API gate is off.
 * Bundle members (`bundleMembers[].product`) get the same rule, one level deep.
 */
export function mapEditorAssetUrls(products: EditorProduct[]): EditorProduct[] {
  return products.map((product) => {
    const mapped = mapEditorProductAsset(product);
    return product.bundleMembers
      ? {
          ...mapped,
          bundleMembers: product.bundleMembers.map((member) => ({
            ...member,
            product: mapEditorProductAsset(member.product),
          })),
        }
      : mapped;
  });
}

function mapEditorProductAsset(product: EditorProduct): EditorProduct {
  return (product.resolvedRecessDepth ?? 0) > 0
    ? product
    : {
        ...product,
        asset: product.asset ? { ...product.asset, glbUrl: product.asset.mobileGlbUrl ?? product.asset.glbUrl } : null,
        assetVersions: product.assetVersions.map((asset) => ({
          ...asset,
          glbUrl: asset.mobileGlbUrl ?? asset.glbUrl,
        })),
      };
}

export function useSaveDesign(id: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      scene: SceneDocument;
      baseVersion: number;
      name?: string;
      autosave?: boolean;
    }) => api<DesignWithEvaluation>(`/designs/${id}`, { method: 'PUT', body }),
    onSuccess: (data) => {
      qc.setQueryData(['design', id], data);
      void qc.invalidateQueries({ queryKey: ['designs'] });
    },
  });
}

/** CV2-05v-3b: the lazy family read behind the editor's "Model seçenekleri" (never fetched at design load). */
export const fetchFamily = (productId: string) =>
  api<ProductFamilyDetail | null>(`/products/${productId}/family`, { anonymous: true });

export const useProductFamily = (productId: string | undefined, enabled = true) =>
  useQuery({
    queryKey: ['productFamily', productId],
    queryFn: () => fetchFamily(productId!),
    enabled: enabled && Boolean(productId),
    staleTime: 30_000,
    refetchOnMount: 'always',
  });

export const useProxyTemplates = () => useQuery({
  queryKey: ['editor', 'proxy-meshes'],
  queryFn: () => api<ProxyTemplate[]>('/proxy-meshes', { anonymous: true }),
  staleTime: Infinity,
});

/** A room mutation deliberately stays outside design undo/redo. */
export function useRetypeCapturedObject(roomId: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const apply = (view: RoomView) => {
    qc.setQueryData(['room', roomId], view);
    if (useEditorStore.getState().roomId === roomId)
      useEditorStore.getState().setRoom(view.document);
  };
  return useMutation({
    mutationFn: ({ objectId, category }: { objectId: string; category: string }) =>
      api<RoomView>(`/rooms/${roomId}/captured-objects/${objectId}`, {
        method: 'PATCH',
        body: { category },
      }),
    onSuccess: apply,
    onError: async (error) => {
      if (isApiError(error) && error.statusCode === 409) {
        try {
          apply(await api<RoomView>(`/rooms/${roomId}`));
        } catch {
          // Keep one localized toast for the original conflict, even if reload fails.
        }
      }
      showToast(toErrorText(t, error));
    },
  });
}
