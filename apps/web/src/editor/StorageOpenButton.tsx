/**
 * CV3-09 §7.4 — the "Aç" / "Kapat" button of the selection toolbar (`aria-pressed`): shown when the storage item has motion
 * groups (a filler, an end panel and an all-open module have none). Toggles view state only; nothing is saved.
 */
import { DoorClosed, DoorOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isEntryOpen, useStorageView } from './storageView.store';

/**
 * What the item opens: drawers only; sliding panels (a sliding wardrobe, its inner drawer bays included: the button slides a
 * panel); or doors (any hinged leaf, mixed included).
 */
export const nounOf = (kinds: readonly string[]): 'doors' | 'drawers' | 'panels' =>
  kinds.every((k) => k === 'PULL') ? 'drawers' : kinds.includes('SLIDE') && !kinds.includes('HINGE') ? 'panels' : 'doors';

export function StorageOpenButton({ itemId, withText = false }: { itemId: string; withText?: boolean }) {
  const { t } = useTranslation();
  const hasMotion = useStorageView((s) => (s.motion[itemId]?.length ?? 0) > 0);
  const noun = useStorageView((s) => nounOf((s.motion[itemId] ?? []).map((g) => g.kind)));
  const open = useStorageView((s) => isEntryOpen(s.open[itemId]));
  if (!hasMotion) return null;
  const Icon = open ? DoorClosed : DoorOpen;
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-keyshortcuts="O"
      aria-label={t(open ? `editor.storage.closeLabel.${noun}` : `editor.storage.openLabel.${noun}`)}
      title={open ? t('editor.storage.close') : t('editor.storage.open')}
      data-testid="storage-open-toggle"
      onClick={() => useStorageView.getState().toggleItem(itemId)}
      className={`flex ${withText ? 'h-11 min-w-11 gap-1.5 px-2 md:px-3' : 'size-11'} items-center justify-center rounded-md text-ink-700 hover:bg-ink-100`}
    >
      <Icon className="size-5" aria-hidden />
      {withText && <span aria-hidden className="hidden text-[13px] font-medium md:inline">{open ? t('editor.storage.close') : t('editor.storage.open')}</span>}
    </button>
  );
}
