/**
 * CV3-05a §6.2 (05a3) — the toolbar of a selected run member while run editing is on: ◀ ▶ swap with the neighbour on
 * that side of the screen (never on a corner module), "Değiştir" replaces it (opens the module picker in replace mode, within
 * the module's own line), "Ayarla" opens the module sheet (size and options), Sil removes it with the close-up, and the X
 * deselects. Rotate, height and mount stay hidden.
 */
import { useId } from 'react';
import { ChevronLeft, ChevronRight, Repeat2, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isCornerModule, type TemplateCatalog } from '@keyif/scene-engine';
import { isStorageModuleType, type PlacedItem } from '@keyif/scene-schema';
import { DeselectButton } from './DeselectButton';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import { useEditorStore } from './editor.store';
import { runScreenSign } from './kitchenCamera';
import { StorageOpenButton } from './StorageOpenButton';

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
function Button({ label, text, onClick, disabled, reason, danger, extra, children }: { label: string; /** 09m2: a storage member's toolbar shows this text beside the icon from 768 px up (the label stays the accessible name). */ text?: string; extra?: React.ButtonHTMLAttributes<HTMLButtonElement> & { 'data-replace-trigger'?: boolean }; onClick: () => void; disabled?: boolean; reason?: string; danger?: boolean; children: React.ReactNode }) {
  const reasonId = useId();
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={reason ?? label}
        aria-disabled={disabled || undefined}
        aria-describedby={disabled && reason ? reasonId : undefined}
        {...extra}
        onClick={onClick}
        className={`flex ${text ? 'h-11 min-w-11 gap-1.5 px-2 md:px-3' : 'size-11'} items-center justify-center rounded-md ${danger ? 'text-danger-600 hover:bg-danger-50' : 'text-ink-700 hover:bg-ink-100'} ${disabled ? 'opacity-40' : ''}`}
      >
        {children}
        {text && <span aria-hidden className="hidden text-[13px] font-medium md:inline">{text}</span>}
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
  const moduleType = templates.get(item.productId)?.moduleType;
  const storage = !!moduleType && isStorageModuleType(moduleType);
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
        {/* CV3-09 §7.4: storage modules with doors, drawers or sliding panels open and close (view state only). */}
        <StorageOpenButton itemId={item.id} withText={storage} />
        {/* CV3-05a6 F3: with a module selected the toolbar replaces it (adding stays on the sheet's "Modül ekle"). */}
        <Button label={t('editor.replace')} text={storage ? t('editor.replace') : undefined} extra={{ 'aria-haspopup': 'dialog', 'data-replace-trigger': true }} onClick={() => useEditorStore.getState().openKitchenModulePicker(true, item.id)}>
          <Repeat2 className="size-5" aria-hidden />
        </Button>
        <Button label={t('editor.kitchen.module.adjust')} text={storage ? t('editor.storage.editor.edit') : undefined} onClick={() => (storage ? useEditorStore.getState().openStorageEditor(item.id) : useEditorStore.getState().openKitchenModule(item.id))}>
          <SlidersHorizontal className="size-5" aria-hidden />
        </Button>
        {/* Review mn6 / a11y m11: the same confirmation as the Delete key when more than the module goes. */}
        <Button label={t('editor.delete')} text={storage ? t('editor.delete') : undefined} danger onClick={() => useEditorStore.getState().requestRemoveItem(item.id)}>
          <Trash2 className="size-5" aria-hidden />
        </Button>
        {/* CV3-05a6 F1: the same X as the other toolbars; a floating badge on phones so the row stays at five buttons. */}
        <DeselectButton cornerOnPhone />
      </div>
    </FloatingSelectionToolbar>
  );
}
