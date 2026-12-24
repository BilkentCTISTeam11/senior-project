import { useQuery } from '@tanstack/react-query';
import { EXTERNAL_KIND_CATEGORY, isExternalItem, withExternalDims } from '@keyif/scene-engine';
import { externalProductId, type SceneDocument } from '@keyif/scene-schema';
import { api } from '../../api/client';
import type { ExternalProduct } from '../../projects/externalProducts.api';
import type { EditorProduct } from '../editor.api';

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md §9): off-platform products in the editor. They are not catalogue products, so
 * they never go through `/products/batch`; this file is the one place that turns a row, or an item without one, into an `EditorProduct`.
 */
export interface ExternalProductInfo {
  /** The owner's row; null in a shared view, in a copy, for a deleted product and while the rows could not be read. */
  row: ExternalProduct | null;
}

/** `GET /designs/:id/external-products` (shape: `DesignExternalProductsResponse` in packages/api-client). */
export interface DesignExternalProducts {
  project: { id: string; name: string } | null;
  placeable: ExternalProduct[];
  placed: ExternalProduct[];
}

export const designExternalKey = (designId: string | null | undefined) => ['design', designId, 'external-products'] as const;

export const useDesignExternalProducts = (designId: string | undefined, enabled: boolean) =>
  useQuery({
    queryKey: designExternalKey(designId),
    queryFn: () => api<DesignExternalProducts>(`/designs/${designId}/external-products`),
    enabled: enabled && Boolean(designId),
    retry: 1,
  });

export const holdsExternalItems = (scene: Pick<SceneDocument, 'items'>): boolean => scene.items.some(isExternalItem);

/** What every off-platform product has in common: no model, no price, no vendor and no page. Its price is only read from `external.row`. */
const BASE = {
  kind: 'OBJECT', slug: '', price: 0, currency: 'TRY', displayOnly: false, fixtureType: 'NONE', available: true,
  vendor: { id: '', slug: '', companyName: '' }, variants: [], asset: null, assetVersions: [],
} as const satisfies Partial<EditorProduct>;

export function externalEditorProduct(row: ExternalProduct): EditorProduct {
  return {
    ...BASE,
    variants: [],
    assetVersions: [],
    id: externalProductId(row.id),
    name: row.name,
    width: row.width,
    depth: row.depth,
    height: row.height,
    anchorType: row.anchor,
    allowedAnchors: [row.anchor],
    categorySlug: EXTERNAL_KIND_CATEGORY[row.kind],
    // The box texture needs a CORS answer. The card shows the same photo as a plain image first, and the browser would answer the texture from
    // that cached copy without CORS headers, so the box would never show the photo: the query keeps the two apart.
    thumbnailUrl: row.photoUrl && `${row.photoUrl}?texture`,
    external: { row },
  };
}

/** The off-platform products `scene` holds: from the rows, else from the items' own size blocks under the name `nameless`. */
export function externalEditorProducts(scene: Pick<SceneDocument, 'items'>, rows: readonly ExternalProduct[], nameless: string): EditorProduct[] {
  const byId = new Map(rows.map((row) => [externalProductId(row.id), row]));
  const dims = withExternalDims(new Map(), scene.items);
  const out = new Map<string, EditorProduct>();
  for (const item of scene.items) {
    if (!isExternalItem(item) || out.has(item.productId)) continue;
    const row = byId.get(item.productId);
    if (row) {
      out.set(item.productId, externalEditorProduct(row));
      continue;
    }
    const size = dims.get(item.productId);
    if (!size) continue;
    out.set(item.productId, {
      ...BASE,
      variants: [],
      assetVersions: [],
      id: item.productId,
      name: nameless,
      width: size.width,
      depth: size.depth,
      height: size.height,
      anchorType: size.anchorType,
      allowedAnchors: size.allowedAnchors,
      categorySlug: size.categorySlug,
      thumbnailUrl: null,
      external: { row: null },
    });
  }
  return [...out.values()];
}

/** The products of `rows` the editor knows but `scene` does not hold now (removed in this session): an undo brings them back as they are now. */
export function removedExternalProducts(scene: Pick<SceneDocument, 'items'>, rows: readonly ExternalProduct[], known: Readonly<Record<string, EditorProduct>>): EditorProduct[] {
  const placed = new Set(scene.items.map((item) => item.productId));
  return rows.map(externalEditorProduct).filter((product) => product.id in known && !placed.has(product.id));
}
