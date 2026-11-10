import { CornerLeftUp, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type PlacedItem } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { guestsOf, isHostItem, showsGuestList } from './guests';
import { ToolbarButton } from './three/ToolbarButton';

/** Test ids double as the focus targets of the list sheet's close (the opener is unmounted while the sheet is open). */
export const GUESTS_BUTTON_ID = 'guests-button';
export const CARRIER_BUTTON_ID = 'carrier-button';

/**
 * Task 66-A: the two selection-toolbar buttons of the guest list. On a host (a product that has, or can carry, products on
 * it) "Üzerindekiler" with the guest count; on a guest "Taşıyıcı", which selects its host. A run member, a slot guest or a
 * group member (other toolbars and locks) gets neither.
 */
export function GuestToolbarButtons({
  item,
  product,
  locked,
}: {
  item: PlacedItem;
  product: EditorProduct;
  locked: boolean;
}) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const openGuestList = useEditorStore((s) => s.openGuestList);
  const select = useEditorStore((s) => s.select);
  if (!scene || item.compositionId !== undefined) return null;
  if (item.anchor === 'SURFACE' && item.parentItemId) {
    const host = scene.items.find((candidate) => candidate.id === item.parentItemId);
    if (!isHostItem(host) || item.slot !== undefined) return null;
    const hostName = products[host.productId]?.name ?? '';
    const label = hostName ? t('editor.guests.carrierOf', { name: hostName }) : t('editor.guests.carrier');
    return (
      <ToolbarButton
        testId={CARRIER_BUTTON_ID}
        label={label}
        onClick={() => {
          select(host.id);
          // The guest's toolbar goes away with the selection: keep keyboard focus on the host's list button.
          requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="${GUESTS_BUTTON_ID}"]`)?.focus());
        }}
      >
        <CornerLeftUp className="size-4" aria-hidden />
      </ToolbarButton>
    );
  }
  if (locked || !showsGuestList(scene, item, product)) return null;
  const count = guestsOf(scene, item.id).length;
  return (
    <ToolbarButton
      testId={GUESTS_BUTTON_ID}
      label={count > 0 ? t('editor.guests.buttonCount', { count }) : t('editor.guests.button')}
      onClick={() => openGuestList(item.id)}
    >
      <span className="relative flex">
        <Layers className="size-4" aria-hidden />
        {count > 0 && (
          <span
            aria-hidden
            data-testid="guests-count"
            className="absolute -right-2.5 -top-2 min-w-4 rounded-full bg-emerald-600 px-1 text-center text-[10px] font-semibold leading-4 text-white"
          >
            {count}
          </span>
        )}
      </span>
    </ToolbarButton>
  );
}
