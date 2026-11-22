/**
 * CV3-09 §7.2 step 5 (09i) — the module sheet of a storage member: the kitchen module sheet as it is (width chips and the custom
 * width, depth, the declared options such as panel count and mix, the look rows, "Türünü değiştir" within the line) with the interior
 * editor (§7.6) as its own group. Closing the sheet closes what the editor opened in 3D (`StorageLifecycle`).
 */
import { useTranslation } from 'react-i18next';
import { isStorageModuleType } from '@keyif/scene-schema';
import { Disclosure } from './KitchenControls';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { StorageInteriorEditor } from './StorageInteriorEditor';
import { useEditorStore } from './editor.store';
import { interiorViewOf } from './storageInterior';

export function StorageModuleSheet({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <KitchenModuleSheet
      id={id}
      extra={
        <Disclosure title={t('editor.storage.interior.title')} defaultOpen testId="storage-group-interior">
          <StorageInteriorEditor id={id} />
        </Disclosure>
      }
    />
  );
}

/** The sheet for whatever `kitchenModule` names: storage members with an interior get the storage sheet, everything else the kitchen's. */
export function ModuleSheet({ id }: { id: string }) {
  const storage = useEditorStore((s) => {
    const item = s.scene?.items.find((i) => i.id === id);
    const entry = item ? s.templates.get(item.productId) : undefined;
    return !!item?.config && !!entry && isStorageModuleType(entry.moduleType) && interiorViewOf(item.config, entry) !== null;
  });
  return storage ? <StorageModuleSheet id={id} /> : <KitchenModuleSheet id={id} />;
}
