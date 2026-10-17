import { useTranslation } from 'react-i18next';
import { toErrorText } from '../lib/errorText';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type CostSummary, type HeightMap, type ValidationResult, type ProxyTemplate } from '@keyif/scene-engine';
import { api, isApiError } from '../api/client';
import { useEditorStore } from './editor.store';
import { showToast } from '../components/ui/Toast';
import { deviceTier } from '../lib/device';

export interface EditorProduct {
  id: string;
  slug: string;
  name: string;
  price: number;
  currency: string;
  width: number;
  depth: number;
  height: number;
  anchorType: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  fixtureType: string;
  categorySlug?: string;
  thumbnailUrl: string | null;
  available: boolean;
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
  } | null;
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

export async function fetchProductsBatch(ids: string[]): Promise<EditorProduct[]> {
  if (ids.length === 0) return [];
  const products = await api<EditorProduct[]>(`/products/batch?ids=${encodeURIComponent(ids.join(','))}`, {
    anonymous: true,
  });
  return mapMobileAssetUrls(products, deviceTier());
}

export function mapMobileAssetUrls(products: EditorProduct[], tier: 'touch' | 'desktop'): EditorProduct[] {
  if (tier === 'desktop') return products;
  return products.map((product) => ({
    ...product,
    asset: product.asset ? { ...product.asset, glbUrl: product.asset.mobileGlbUrl ?? product.asset.glbUrl } : null,
    assetVersions: product.assetVersions.map((asset) => ({
      ...asset,
      glbUrl: asset.mobileGlbUrl ?? asset.glbUrl,
    })),
  }));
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
