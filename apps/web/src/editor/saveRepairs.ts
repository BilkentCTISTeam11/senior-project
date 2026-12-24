import { isApiError } from '../api/client';
import { useEditorStore } from './editor.store';

const itemIdsOf = (details: unknown): string[] => {
  const ids = (details as { itemIds?: unknown } | undefined)?.itemIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
};

/**
 * The refusals of a design save that the editor repairs by itself. One call per save; the returned function answers true when it changed
 * the scene so that the same save can go again.
 */
export function createSaveRepairs(): (error: unknown) => boolean {
  // CV2-19 C: a new-room default surface product the server refuses (delisted since the page loaded) is put back to the built-in
  // key (only the target the refusal names) and the save is retried, once per target, so a stale default can never leave the design dirty and unsaveable.
  const restored = new Set<string>();
  // M9-4 P1c: the server refused the matcher origin of some items (their scan or product is no longer backed by a run): they become the user's own
  // placements and the save goes again once; if that hits the quota the normal quota message follows. Never a dead autosave.
  let demoted = false;
  return (e) => {
    if (!isApiError(e)) return false;
    // Cause-specific: only the ref whose target the refusal names, and each target once (the server names one target per refusal).
    if (e.code === 'SURFACE_PRODUCT_INVALID' && (e.field === 'FLOOR' || e.field === 'WALL') && !restored.has(e.field)
      && useEditorStore.getState().restoreBuiltinSurfaces(e.field)) {
      restored.add(e.field);
      return true;
    }
    if (e.code === 'MATCH_ORIGIN_INVALID' && !demoted) {
      const ids = (e.details as { itemIds?: unknown } | undefined)?.itemIds;
      if (!Array.isArray(ids) || ids.length === 0) return false;
      demoted = true;
      useEditorStore.getState().demoteMatchItems(itemIdsOf(e.details));
      return true;
    }
    // PRO-V1-8: a new off-platform item whose product is gone from the project (an undo after it was deleted): the item goes, with a
    // notice, and the save runs again. Never a loop: the next refusal can only name items that are still there.
    return e.code === 'EXTERNAL_PRODUCT_INVALID' && useEditorStore.getState().dropRefusedExternal(itemIdsOf(e.details));
  };
}
