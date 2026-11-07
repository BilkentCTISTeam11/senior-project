/**
 * CV3-05a §6.2 (05a3) — the toolbar of a selected run member while run editing is on: ◀ ▶ swap with the neighbour on
 * that side of the screen (never on a corner module), "+" inserts after it (opens the module picker), "Ayarla" opens the module
 * sheet, Sil removes it with the close-up. Rotate, height, mount and Replace stay hidden (the type changes in the
 * module sheet, within the line).
 */
import { useId } from 'react';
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

/**
 * Review mn5 / a11y m4: a disabled button stays focusable and pressable (`aria-disabled`), its reason is a hidden text
 * the button is described by (not only a `title`, which touch and most screen readers never show), and a press still goes to
 * the store, which refuses with the same reason and has it announced.
 */
function Button({ label, onClick, disabled, reason, danger, children }: { label: string; onClick: () => void; disabled?: boolean; reason?: string; danger?: boolean; children: React.ReactNode }) {
  const reasonId = useId();
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={reason ?? label}
        aria-disabled={disabled || undefined}
        aria-describedby={disabled && reason ? reasonId : undefined}
        onClick={onClick}
        className={`flex size-11 items-center justify-center rounded-md ${danger ? 'text-danger-600 hover:bg-danger-50' : 'text-ink-700 hover:bg-ink-100'} ${disabled ? 'opacity-40' : ''}`}
      >
        {children}
      </button>
      {disabled && reason && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
    </>
  );
}

export function KitchenMemberToolbar({ item }: { item: PlacedItem }) {
  const { t } = useTranslation();
  const templates = useEditorStore((s) => s.templates);
  const corner = isCorner(item, templates);
  const swap = (side: -1 | 1) => useEditorStore.getState().swapModule(item.id, screenStep(item, side));
  return (
    <FloatingSelectionToolbar label={t('editor.itemToolbar')} liftAboveKitchenSheet>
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
            // Review mn10: with the sheet already open (at its pick or setup step) "+" shows the module picker.
            if (s.sheet !== 'kitchen') s.openSheet('kitchen');
            else s.showKitchenPalette();
            useEditorStore.getState().select(item.id);
            // CV3-05a5c: "+" opens the module picker (module cards), not a text list; a pending "Hedef seçin" is replaced.
            useEditorStore.getState().setKitchenInsert(null);
            useEditorStore.getState().openKitchenModulePicker(true);
          }}
        >
          <Plus className="size-5" aria-hidden />
        </Button>
        <Button label={t('editor.kitchen.module.adjust')} onClick={() => useEditorStore.getState().openKitchenModule(item.id)}>
          <SlidersHorizontal className="size-5" aria-hidden />
        </Button>
        {/* Review mn6 / a11y m11: the same confirmation as the Delete key when more than the module goes. */}
        <Button label={t('editor.delete')} danger onClick={() => useEditorStore.getState().requestRemoveItem(item.id)}>
          <Trash2 className="size-5" aria-hidden />
        </Button>
      </div>
    </FloatingSelectionToolbar>
  );
}
