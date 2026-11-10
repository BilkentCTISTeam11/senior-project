import { useTranslation } from 'react-i18next';
import { toErrorText } from '../lib/errorText';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  requiredSceneCapabilities,
  SCENE_CAPABILITIES_HEADER,
  type ProductParamSpec,
  type RoomDocument,
  type SceneCapability,
  type SceneDocument,
} from '@keyif/scene-schema';
import {
  modularCatalogOf,
  templateCatalogOf,
  templateRevisionPairs,
  type CostSummary,
  type HeightMap,
  type ModularCatalog,
  type ModularSystemStatus,
  type ProductConfigTemplateRef,
  type TemplateCatalog,
  type TemplateCatalogSource,
  type ValidationResult,
  type ProxyTemplate,
} from '@keyif/scene-engine';
import { api, isApiError } from '../api/client';
import { useEditorStore } from './editor.store';
import { showToast } from '../components/ui/Toast';
import { type OpeningSpec, type SurfaceSpec } from './surfaceProducts';
import { type FamilyAxis, type ProductFamilyDetail } from '../catalog/family';

export interface EditorProduct {
  kind?: 'OBJECT' | 'SURFACE';
  surface?: SurfaceSpec | null;
  opening?: OpeningSpec | null;
  /** CV2-16e0b: the stretch spec of a resizable product (null/absent for an ordinary one). Inert until ITEM_PARAMS_ENABLED. */
  paramSpec?: ProductParamSpec | null;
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
  /** Task 63: guest category slugs this floor host accepts without carriesItems (cushions on a sofa), and the seat height fraction. Editor batch only. */
  softHostGuests?: string[];
  softHostSeatFraction?: number | null;
  /** CV2-09a1: the category may host recessed guests. Inert until 09a2/09b1 read it. */
  acceptsRecessed?: boolean;
  /** CV2-09a1: server-derived, 0/false/null while the API gate is off. Never client authority. */
  resolvedRecessDepth?: number;
  recessEligible?: boolean;
  recessPlacementReason?: 'recess-depth' | 'recess-shape' | null;
  fixtureType: string;
  categorySlug?: string;
  /** CV3-01b §6.4: template slots accept guests by category id. Absent on older payloads. */
  categoryId?: string;
  thumbnailUrl: string | null;
  available: boolean;
  /** CV3-01b §5: set for a configurable template product (its line, line status, module type and current revision). */
  configTemplate?: ProductConfigTemplateRef | null;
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
  /** CV3-01a: the gated features this environment offers (read and save; absent from an older API). */
  features?: { customFurniture: boolean; modular: boolean };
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

/**
 * CV2-04g: the server hides recessed ceiling spots from new placement while its recess flag is off (the default). Ids that
 * are already in a saved design (the editor load, a family swap of a placed item) pass `{ saved: true }` and always resolve.
 */
export async function fetchProductsBatch(ids: string[], options: { saved?: boolean } = {}): Promise<EditorProduct[]> {
  if (ids.length === 0) return [];
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += PRODUCTS_BATCH_LIMIT) chunks.push(unique.slice(i, i + PRODUCTS_BATCH_LIMIT));
  const pages = await Promise.all(
    chunks.map((chunk) =>
      api<EditorProduct[]>(`/products/batch?ids=${encodeURIComponent(chunk.join(','))}${options.saved ? '&placement=saved' : ''}`, { anonymous: true }),
    ),
  );
  return mapEditorAssetUrls(pages.flat());
}

/** The revisions read answers at most this many pairs per request (CV3-01b §5). */
export const REVISION_PAIRS_LIMIT = 100;

type RevisionRow = TemplateCatalogSource['revisions'][number];
type LineRow = TemplateCatalogSource['lines'][number];

/**
 * CV3-01b §6.1: the editor's template catalogue for a loaded scene, from the §5 reads: the batch's `configTemplate`, the
 * pinned and current revisions (`/config-templates/revisions`, immutable) and each line's option catalogue
 * (`/config-lines/:id/options`). Built with the engine's `templateCatalogOf`, exactly as the server builds its own. A
 * design without template products makes no request. A DRAFT line is never asked for (its reads answer nothing; review
 * C7). A failed read never stops the design from opening (review C4): the catalogue simply lacks those revisions or
 * options, so kept modules only warn, new ones block, and the server re-checks every save.
 */
export async function fetchTemplateCatalog(
  scene: Pick<SceneDocument, 'items'>,
  products: readonly EditorProduct[],
): Promise<TemplateCatalog> {
  const templates = new Map(
    products.flatMap((p) => (p.configTemplate && p.configTemplate.lineStatus !== 'DRAFT' ? [[p.id, p.configTemplate] as const] : [])),
  );
  if (!templates.size) return new Map();
  const pairs = templateRevisionPairs(scene.items, templates).map((pair) => `${pair.productId}:${pair.rev}`);
  const chunks: string[][] = [];
  for (let i = 0; i < pairs.length; i += REVISION_PAIRS_LIMIT) chunks.push(pairs.slice(i, i + REVISION_PAIRS_LIMIT));
  const lineIds = [...new Set([...templates.values()].map((t) => t.lineId))];
  const settled = <T>(results: PromiseSettledResult<T>[]) => results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const [revisions, lines] = await Promise.all([
    Promise.allSettled(chunks.map((chunk) => api<RevisionRow[]>(`/config-templates/revisions?pairs=${encodeURIComponent(chunk.join(','))}`))),
    Promise.allSettled(lineIds.map((id) => api<LineRow>(`/config-lines/${id}/options`))),
  ]);
  return templateCatalogOf({ products, revisions: settled(revisions).flat(), lines: settled(lines) });
}

/** CV3-05a: the palette read of an ACTIVE line (`GET /config-lines/:slug`, flag on only). */
interface KitchenPaletteRow {
  id: string;
  carcassDefaults?: unknown;
  options: unknown;
  templates: { productId: string; currentRev: number; payloadVersion: number; payload: unknown }[];
}

/**
 * CV3-05a §5.2 `loadKitchenCatalog` (C8): the kitchen line's palette, its template products (`/products/batch`) and its
 * option catalogue (`/config-lines/:id/options`, hidden entries included), as a catalogue built with the engine's
 * `templateCatalogOf` (the current revisions), plus the products. Any failed read rejects.
 */
export async function fetchKitchenCatalog(slug: string): Promise<{ lineId: string; products: EditorProduct[]; templates: TemplateCatalog }> {
  const palette = await api<KitchenPaletteRow>(`/config-lines/${encodeURIComponent(slug)}`);
  const [products, line] = await Promise.all([
    fetchProductsBatch(palette.templates.map((t) => t.productId)),
    api<LineRow>(`/config-lines/${palette.id}/options`),
  ]);
  const templates = templateCatalogOf({
    products,
    revisions: palette.templates.map((t) => ({ productId: t.productId, rev: t.currentRev, payloadVersion: t.payloadVersion, payload: t.payload })),
    lines: [{ id: palette.id, options: line.options, carcassDefaults: line.carcassDefaults ?? palette.carcassDefaults }],
  });
  return { lineId: palette.id, products, templates };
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

/**
 * CV3-01a Part D: the scene capabilities this editor saves without loss, declared on every design write. CV3-03c: this
 * build round-trips the CV3 scene fields as of 03 (runs in the frame-independent shape, `runOffset`), so it declares
 * `custom-furniture-v1`; the API refuses to let it overwrite a scene that needs a later key. CV3-04c: it also round-trips
 * `KitchenRun.worktop` (`custom-furniture-v2`). MOD-1a: MOD-3b: `modular-v1` is declared, so a design holding a composition
 * (record or member) opens for editing; the server still checks the flag on a change. CV2-04g: this build ships the ceiling-recess code (pin at the product depth,
 * geometry holes, the ceiling rules), so it declares `recess-ceiling-v1`; an older bundle never does, and cannot overwrite a
 * scene that holds a recessed ceiling spot.
 */
export const SUPPORTED_SCENE_CAPABILITIES: readonly SceneCapability[] = ['custom-furniture-v1', 'custom-furniture-v2', 'modular-v1', 'recess-ceiling-v1'];
export const sceneCapabilityHeaders = () => ({ [SCENE_CAPABILITIES_HEADER]: SUPPORTED_SCENE_CAPABILITIES.join(',') });
/** The capabilities `scene` needs that this build lacks: such a design opens read-only (review C-F10). */
export const missingSceneCapabilities = (scene: Pick<SceneDocument, 'items' | 'kitchenRuns' | 'compositions'>) =>
  requiredSceneCapabilities(scene).filter((key) => !SUPPORTED_SCENE_CAPABILITIES.includes(key));

export function useSaveDesign(id: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      scene: SceneDocument;
      baseVersion: number;
      name?: string;
      autosave?: boolean;
    }) => api<DesignWithEvaluation>(`/designs/${id}`, { method: 'PUT', body, headers: sceneCapabilityHeaders() }),
    onSuccess: (data) => {
      // Merged, so fields only the read carries (an older API's save had no `features`) stay in the cache.
      qc.setQueryData<DesignWithEvaluation>(['design', id], (previous) => ({ ...previous, ...data }));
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

// ───────────────────────────── MOD-3b: the design-scoped modular catalogue ─────────────────────────────

/** `GET /designs/:id/modular-catalogue` (MOD-3 §3.1): one system with the revisions the stored scene needs and its public mapping. */
export interface DesignModularSystem {
  id: string;
  status: ModularSystemStatus;
  currentRev: number;
  revisions: Record<string, unknown>;
  mapping: {
    moduleKey: string;
    finishKey: string;
    product: { id: string };
    variant: { id: string; available?: boolean } | null;
  }[];
}

export interface DesignModularCatalogue {
  systems: DesignModularSystem[];
  visibleProductIds: string[];
}

export const fetchDesignModularCatalogue = (designId: string, signal?: AbortSignal) =>
  api<DesignModularCatalogue>(`/designs/${designId}/modular-catalogue`, signal ? { signal } : undefined);

/** The engine catalogue of a read. A revision whose payload does not parse is left out, so a group pinned to it is read-only. */
export function modularCatalogueOf(read: DesignModularCatalogue): { catalog: ModularCatalog; visibleProductIds: ReadonlySet<string> } {
  return {
    catalog: modularCatalogOf({
      systems: read.systems.map((system) => ({ id: system.id, status: system.status, vendorId: '', currentRev: system.currentRev })),
      revisions: read.systems.flatMap((system) =>
        Object.entries(system.revisions).map(([rev, payload]) => ({ systemId: system.id, rev: Number(rev), payload })),
      ),
      mapping: read.systems.flatMap((system) =>
        system.mapping.map((row) => ({
          systemId: system.id,
          moduleKey: row.moduleKey,
          finishKey: row.finishKey,
          productId: row.product.id,
          variantId: row.variant?.id ?? null,
        })),
      ),
    }),
    visibleProductIds: new Set(read.visibleProductIds),
  };
}

/**
 * The editor's catalogue for a stored scene. No request when the scene holds no composition (a new group brings its own
 * ACTIVE system through `addComposition`). A failed read or a flag-off 404 yields null (never stops the design opening): the
 * groups are then read-only (only Dağıt and Kanepeyi sil), and the server still checks every save.
 */
export async function fetchModularCatalogueForScene(
  designId: string,
  scene: Pick<SceneDocument, 'compositions'>,
): Promise<{ catalog: ModularCatalog; visibleProductIds: ReadonlySet<string> } | null> {
  if (!scene.compositions?.length) return null;
  try {
    return modularCatalogueOf(await fetchDesignModularCatalogue(designId));
  } catch {
    return null;
  }
}
