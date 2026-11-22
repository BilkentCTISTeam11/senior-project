/**
 * CV3-09 §7.4 — the "Aç" / "Kapat" button of the selection toolbar (`aria-pressed`): shown when the storage item has motion
 * groups (a filler, an end panel and an all-open module have none). Toggles view state only; nothing is saved.
 */
import { DoorClosed, DoorOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isEntryOpen, useStorageView } from './storageView.store';

export function StorageOpenButton({ itemId }: { itemId: string }) {
  const { t } = useTranslation();
  const hasMotion = useStorageView((s) => (s.motion[itemId]?.length ?? 0) > 0);
  const open = useStorageView((s) => isEntryOpen(s.open[itemId]));
  if (!hasMotion) return null;
  const Icon = open ? DoorClosed : DoorOpen;
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label={open ? t('editor.storage.closeLabel') : t('editor.storage.openLabel')}
      title={open ? t('editor.storage.close') : t('editor.storage.open')}
      data-testid="storage-open-toggle"
      onClick={() => useStorageView.getState().toggleItem(itemId)}
      className="flex size-11 items-center justify-center rounded-md text-ink-700 hover:bg-ink-100"
    >
      <Icon className="size-5" aria-hidden />
    </button>
  );
}
