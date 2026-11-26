/**
 * CV3-09 §7.2 step 5 (09i) / CV3-09m (09m2) — the module sheet of a storage member. Storage members no longer have a sheet of their own:
 * whatever opens `kitchenModule` for one (the toolbar's old button, Enter, a deep link) lands in the wardrobe editor (`StorageEditor`, the
 * run step of the storage sheet) scoped to that bölüm, on İç düzen. This component only forwards; the kitchen's module sheet is untouched.
 * (09m4 removes it with the last caller.)
 */
import { useEffect } from 'react';
import { isStorageModuleType } from '@keyif/scene-schema';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { useEditorStore } from './editor.store';

export function StorageModuleSheet({ id }: { id: string }) {
  useEffect(() => {
    const s = useEditorStore.getState();
    s.openKitchenModule(null);
    s.openStorageEditor(id);
  }, [id]);
  return null;
}

/** The sheet for whatever `kitchenModule` names: storage members go to the wardrobe editor, everything else gets the kitchen's. */
export function ModuleSheet({ id }: { id: string }) {
  const storage = useEditorStore((s) => {
    const item = s.scene?.items.find((i) => i.id === id);
    const entry = item ? s.templates.get(item.productId) : undefined;
    return !!item?.config && !!entry && isStorageModuleType(entry.moduleType);
  });
  return storage ? <StorageModuleSheet id={id} /> : <KitchenModuleSheet id={id} />;
}
