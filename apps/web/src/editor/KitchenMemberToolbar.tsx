/**
 * CV3-05a §6.2 (05a3) — the toolbar of a selected run member while run editing is on: ◀ ▶ swap with the neighbour on
 * that side of the screen (never on a corner module), "+" inserts after it (the palette), "Ayarla" opens the module
 * sheet, Sil removes it with the close-up. Rotate, height, mount and Replace stay hidden (the type changes in the
 * module sheet, within the line).
 */
import { ChevronLeft, ChevronRight, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isCornerModule, type TemplateCatalog } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import { useEditorStore } from './editor.store';
import { runScreenSign } from './kitchenCamera';

const isCorner = (item: PlacedItem, templates: TemplateCatalog) => {
  const type = templates.get(item.productId)?.moduleType ?? null;
  return isCornerModule({ moduleType: type });
};

/** ±1 in `t` for a screen-left (−1) or screen-right (+1) move of a member. */
export function screenStep(item: PlacedItem, side: -1 | 1): 1 | -1 {
  const s = useEditorStore.getState();
  if (!s.room || !s.scene || !item.runId) return side;
  return (runScreenSign(s.room, s.scene, s.templates, item.runId) * side) as 1 | -1;
}

function Button({ label, onClick, disabled, reason, danger, children }: { label: string; onClick: () => void; disabled?: boolean; reason?: string; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={reason ?? label}
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && onClick()}
      className={`flex size-11 items-center justify-center rounded-md ${danger ? 'text-danger-600 hover:bg-danger-50' : 'text-ink-700 hover:bg-ink-100'} ${disabled ? 'opacity-40' : ''}`}
    >
      {children}
    </button>
  );
}

export function KitchenMemberToolbar({ item }: { item: PlacedItem }) {
  const { t } = useTranslation();
  const templates = useEditorStore((s) => s.templates);
  const corner = isCorner(item, templates);
  const swap = (side: -1 | 1) => useEditorStore.getState().swapModule(item.id, screenStep(item, side));
  return (
    <FloatingSelectionToolbar>
      <div data-testid="kitchen-member-toolbar" className="contents">
        <Button label={t('editor.kitchen.module.swapLeft')} disabled={corner} reason={corner ? t('editor.kitchen.refuse.cornerSwap') : undefined} onClick={() => swap(-1)}>
          <ChevronLeft className="size-5" aria-hidden />
        </Button>
        <Button label={t('editor.kitchen.module.swapRight')} disabled={corner} reason={corner ? t('editor.kitchen.refuse.cornerSwap') : undefined} onClick={() => swap(1)}>
          <ChevronRight className="size-5" aria-hidden />
        </Button>
        <Button
          label={t('editor.kitchen.module.insertAfter')}
          onClick={() => {
            const s = useEditorStore.getState();
            if (s.sheet !== 'kitchen') s.openSheet('kitchen');
            useEditorStore.getState().select(item.id);
          }}
        >
          <Plus className="size-5" aria-hidden />
        </Button>
        <Button label={t('editor.kitchen.module.adjust')} onClick={() => useEditorStore.getState().openKitchenModule(item.id)}>
          <SlidersHorizontal className="size-5" aria-hidden />
        </Button>
        <Button label={t('editor.delete')} danger onClick={() => useEditorStore.getState().removeModule(item.id)}>
          <Trash2 className="size-5" aria-hidden />
        </Button>
      </div>
    </FloatingSelectionToolbar>
  );
}
