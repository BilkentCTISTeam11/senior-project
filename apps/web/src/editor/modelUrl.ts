import { foldedAssetOf } from '@keyif/scene-engine';
import { type PlacedItem } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';

/**
 * The model drawn for an item, or null for the proxy box: a recess participant's strict-current model, else the
 * placed asset version's. CV3-01a-2 (review C-F7): a configured module never draws the template's model; CV3-02 §9
 * `ConfiguredItemMesh` builds its carcass, or falls back to the proxy box at its configured size.
 */
export function modelUrlOf(
  item: Pick<PlacedItem, 'config' | 'assetVersion'> & Partial<Pick<PlacedItem, 'fold'>>,
  product: Pick<EditorProduct, 'currentValidatedAsset' | 'assetVersions' | 'asset'>,
  recessParticipant: boolean,
): string | null {
  if (item.config) return null;
  // 66-E E2b: a folded item draws the strict-current folded model (the tier-mapped URL, `mobileGlbUrl` on the mobile tier);
  // a pinned older version has none and falls through to its own flat GLB.
  const fold = foldedAssetOf(item, product);
  if (fold) return fold.glbUrl ?? null;
  if (recessParticipant) return product.currentValidatedAsset?.glbUrl ?? null;
  return product.assetVersions.find((a) => a.version === item.assetVersion)?.glbUrl ?? product.asset?.glbUrl ?? null;
}
