/**
 * CV3-09 §7.2 step 5 (09i) / CV3-09m (09m2, 09m4) — which sheet `kitchenModule` opens. Storage members have no module sheet of their own:
 * whatever opens `kitchenModule` for one (Enter, a deep link) lands in the wardrobe editor (`StorageEditor`, the run step of the storage
 * sheet) scoped to that bölüm, on İç düzen; everything else gets the kitchen's module sheet, untouched.
 */
import { useEffect } from 'react';
import { isStorageModuleType } from '@keyif/scene-schema';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { useEditorStore } from './editor.store';

function ForwardToWardrobeEditor({ id }: { id: string }) {
  useEffect(() => {
    const s = useEditorStore.getState();
    s.openKitchenModule(null);
    s.openStorageEditor(id);
  }, [id]);
  return null;
}

export function ModuleSheet({ id }: { id: string }) {
  const storage = useEditorStore((s) => {
    const item = s.scene?.items.find((i) => i.id === id);
    const entry = item ? s.templates.get(item.productId) : undefined;
    return !!item?.config && !!entry && isStorageModuleType(entry.moduleType);
  });
  return storage ? <ForwardToWardrobeEditor id={id} /> : <KitchenModuleSheet id={id} />;
}
