import { type PlacedItem } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';

/**
 * The model drawn for an item, or null for the proxy box: a recess participant's strict-current model, else the
 * placed asset version's. CV3-01a-2 (review C-F7): a configured module never draws the template's model; CV3-02 §9
 * `ConfiguredItemMesh` builds its carcass, or falls back to the proxy box at its configured size.
 */
export function modelUrlOf(
  item: Pick<PlacedItem, 'config' | 'assetVersion'>,
  product: Pick<EditorProduct, 'currentValidatedAsset' | 'assetVersions' | 'asset'>,
  recessParticipant: boolean,
): string | null {
  if (item.config) return null;
  if (recessParticipant) return product.currentValidatedAsset?.glbUrl ?? null;
  return product.assetVersions.find((a) => a.version === item.assetVersion)?.glbUrl ?? product.asset?.glbUrl ?? null;
}
