import { useMemo } from 'react';
import { useEditorStore } from './editor.store';
import { compositionOfItem, groupAccess, type GroupAccess } from './modularEditing';

/** What the editor may do with the group of `itemId` (null for a loose item). Memoised: a selector would return a new object each time. */
export function useGroupAccess(itemId: string | null | undefined): GroupAccess | null {
  const scene = useEditorStore((s) => s.scene);
  const catalog = useEditorStore((s) => s.modularCatalog);
  const enabled = useEditorStore((s) => s.modularEnabled);
  return useMemo(() => {
    const comp = itemId ? compositionOfItem(scene, itemId) : null;
    return scene && comp ? groupAccess(scene, catalog, comp, { enabled }) : null;
  }, [scene, catalog, enabled, itemId]);
}
