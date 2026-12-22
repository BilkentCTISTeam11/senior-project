/**
 * CV3-05a5b (spec §3.2) — an entry row of the option pickers: the swatch, the kind and the current choice ("Karışık"
 * when the scope's members differ) as one button that opens the picker. Used by the module sheet, the kitchen sheet's
 * setup step (the draft) and its modules step (whole kitchen).
 */
import { ChevronRight } from 'lucide-react';
import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import { PRESS } from './KitchenControls';
import { baselineOf, lineOptionsFor, type KitchenPickerTarget } from './kitchenPickerData';
import { OptionSwatch } from './KitchenSwatch';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';

export function KitchenLookRow({ target, title }: { target: KitchenPickerTarget; title?: string }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const scene = useFrozenDuringRunDrag((s) => s.scene);
  const templates = useEditorStore((s) => s.templates);
  const storage = target.tool === 'storage';
  const lineId = useEditorStore((s) => (storage ? s.storageCatalog.lineId : s.kitchenCatalog.lineId));
  const draftValue = useEditorStore((s) => (storage ? s.storageDraft?.look?.[target.kind as 'frontFinish'] : s.kitchenDraft?.look?.[target.kind]));
  const options = useMemo(() => lineOptionsFor(templates, scene, target, lineId), [templates, scene, target, lineId]);
  const baseline = useMemo(
    () => (target.draft || !scene ? { value: draftValue, mixed: false } : baselineOf(scene, templates, target, target.scope)),
    [target, scene, templates, draftValue],
  );
  const option = options?.[target.kind].find((o) => o.id === baseline.value);
  const name = baseline.mixed ? t('editor.kitchen.picker.mixed') : option ? (i18n.language.startsWith('tr') ? option.labelTr : option.labelEn) : t('editor.kitchen.picker.notSet');
  const kindName = title ?? (storage ? t([`editor.storage.picker.title.${target.kind}`, `editor.kitchen.picker.title.${target.kind}`]) : t(`editor.kitchen.picker.title.${target.kind}`));
  return (
    <button
      type="button"
      data-testid={`picker-row-${target.kind}`}
      aria-haspopup="dialog"
      aria-labelledby={`${id}-k ${id}-v`}
      onClick={() => useEditorStore.getState().openKitchenPicker(target)}
      className={cn('flex min-h-14 w-full items-center gap-3 rounded-xl border border-ink-200 bg-white px-3 py-1.5 text-left', PRESS)}
    >
      {baseline.mixed || !option ? (
        <span aria-hidden className="block size-10 shrink-0 rounded-lg bg-ink-100 ring-1 ring-ink-500" />
      ) : (
        <OptionSwatch kind={target.kind} id={option.id} colourHex={option.colourHex} className="size-10" />
      )}
      <span className="min-w-0 flex-1">
        <span id={`${id}-k`} className="block text-xs text-ink-700">{kindName}</span>
        <span id={`${id}-v`} className="block truncate text-[14px] font-medium text-ink-950">{name}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-ink-700" aria-hidden />
    </button>
  );
}
