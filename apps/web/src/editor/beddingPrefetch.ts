import { beddingLayerOf } from '@keyif/scene-engine';
import { fetchFamily, fetchProductsBatch, type EditorProduct } from './editor.api';
import { cacheFamilyMembers, familyGeneration, isFamilyCached } from './beddingFit';
import { useEditorStore } from './editor.store';

/**
 * Task 66-D (part 2): the async half of the bedding size pick. The store's actions are synchronous, so the callers that already
 * await a product batch (the catalogue's add, the bed replace and the family swap) read the size family of a bedding product here
 * first. The members (available, with a 3D model, SIZE axis) become editor products in the store and a cache entry keyed by
 * `familyId`. A failed read leaves the family uncached: the chosen member is then placed as it is.
 */

/** Whether `product` is one of the four bedding categories and belongs to a size family. */
export const isBeddingFamilyProduct = (product: Pick<EditorProduct, 'categorySlug' | 'familyId'> | undefined): product is Pick<EditorProduct, 'categorySlug' | 'familyId'> & { familyId: string } =>
  Boolean(product?.familyId) && beddingLayerOf(product?.categorySlug) !== null;

/** Reads and caches the usable members of `product`'s family (once per family). Never throws. */
export async function prefetchBeddingFamily(product: EditorProduct | undefined): Promise<void> {
  // Cached means an entry whose member products are all in the store: otherwise the read is retried.
  if (!product || !isBeddingFamilyProduct(product) || isFamilyCached(product.familyId, useEditorStore.getState().products)) return;
  const started = familyGeneration();
  try {
    const family = await fetchFamily(product.id);
    if (!family) return;
    // Only SIZE members are alternatives for the pick: a colour or material member must never replace the chosen one.
    const ids = family.members.filter((member) => member.available && member.has3d && member.axis === 'SIZE').map((member) => member.productId);
    if (!ids.includes(product.id)) ids.push(product.id);
    const fetched = await fetchProductsBatch(ids);
    const members = fetched.filter((member) => member.asset?.glbUrl);
    if (members.length === 0) return;
    // A design was loaded meanwhile: this family belongs to the previous one.
    if (familyGeneration() !== started) return;
    // The products go in first: a cache entry whose product is missing from the store is treated as uncached.
    useEditorStore.getState().addProducts(members);
    cacheFamilyMembers(product.familyId, members);
  } catch {
    // Uncached: the placement falls back to the chosen member and the support rule.
  }
}

/** Prefetches the size families of the bedding guests on `hostId` (before the bed is replaced or swapped for another size). */
export async function prefetchGuestFamilies(hostId: string): Promise<void> {
  const { scene, products } = useEditorStore.getState();
  if (!scene) return;
  const seen = new Set<string>();
  const reads: Promise<void>[] = [];
  for (const item of scene.items) {
    if (item.parentItemId !== hostId) continue;
    const product = products[item.productId];
    if (!isBeddingFamilyProduct(product) || seen.has(product.familyId)) continue;
    seen.add(product.familyId);
    reads.push(prefetchBeddingFamily(product));
  }
  await Promise.all(reads);
}
