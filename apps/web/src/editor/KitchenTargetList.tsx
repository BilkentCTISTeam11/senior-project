/**
 * CV3-05a §6.2 (05a3), 05a5c — the "Hedef seçin" step of the module insert: the list of places (the same ones the 3D "+"
 * chips mark) with Cancel and the 44 px X, and the "Modül ekle" button that opens the module picker. The text palette it
 * replaces is gone: the module cards live in `KitchenModulePicker`.
 */
import { Plus, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { PRESS, PRESS_ON } from './KitchenControls';
import { useEditorStore } from './editor.store';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';
import { insertAtTarget, targetName, useInsertTargets } from './kitchenTargetUi';

export function KitchenTargetList() {
  const { t } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const insert = useEditorStore((s) => s.kitchenInsert);
  const scene = useFrozenDuringRunDrag((s) => s.scene);
  const targets = useInsertTargets();
  const hintId = useId();
  const list = useRef<HTMLUListElement>(null);
  const focused = useRef<string | null>(null);
  // Review a11y M3: when "Hedef seçin" starts, focus goes to the first target of the list (the way in without a pointer);
  // it is not moved again while the mode stays on.
  // CV3-05a5d: cancelling "Hedef seçin" (Cancel, X, Esc) returns focus to where the step was started ("Modül ekle" or the
  // control that held focus), not to <body>. A successful insert has its own focus request (the new row) and wins.
  const opener = useRef<HTMLElement | null>(null);
  const wasPending = useRef(false);
  const focusSeq = useRef(0);
  useEffect(() => {
    if (!insert) {
      focused.current = null;
      if (wasPending.current) {
        wasPending.current = false;
        const active = document.activeElement;
        const state = useEditorStore.getState();
        // A successful insert asked the sheet to focus the new row (kitchenFocus changed since the step began): leave that to it.
        if (!state.kitchenModulePicker && (state.kitchenFocus?.seq ?? 0) === focusSeq.current && (!active || active === document.body)) {
          const back = opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>('[data-testid="kitchen-add-module"]');
          back?.focus();
        }
      }
      return;
    }
    if (!wasPending.current) {
      wasPending.current = true;
      focusSeq.current = useEditorStore.getState().kitchenFocus?.seq ?? 0;
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body && !active.closest('[data-kitchen-picker]') ? active : null;
    }
    if (focused.current === insert.productId) return;
    const first = list.current?.querySelector('button');
    if (first) {
      focused.current = insert.productId;
      first.focus();
    }
  }, [insert, targets]);
  if (!insert) return null;
  const nameOf = (id: string) => products[scene?.items.find((i) => i.id === id)?.productId ?? '']?.name ?? '';
  const module = products[insert.productId]?.name ?? '';
  return (
    <div className="mb-2 rounded-lg bg-emerald-50 p-2 text-[13px] text-ink-950" data-testid="kitchen-target-hint">
      <div className="flex items-center gap-2">
        <p id={hintId} className="flex-1">
          {module && <span className="block font-semibold">{t('editor.kitchen.modulePicker.pickPlace', { name: module })}</span>}
          {targets.length ? t('editor.kitchen.palette.pickTarget') : t('editor.kitchen.palette.noTarget')}
        </p>
        <button type="button" className={cn('h-11 rounded-full border border-ink-200 px-4 text-[13px] font-medium', PRESS)} onClick={() => useEditorStore.getState().setKitchenInsert(null)}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          aria-label={t('editor.kitchen.palette.closeTargets')}
          data-testid="kitchen-target-close"
          onClick={() => useEditorStore.getState().setKitchenInsert(null)}
          className={cn('-mr-1 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100 hover:text-ink-950', PRESS)}
        >
          <X className="size-[18px]" aria-hidden />
        </button>
      </div>
      {targets.length > 0 && (
        <ul ref={list} aria-describedby={hintId} className="mt-2 space-y-1.5" aria-label={t('editor.kitchen.palette.targets')} data-testid="kitchen-target-list">
          {targets.map((target) => (
            <li key={`${target.runId}:${target.at}:${target.t}`}>
              <button
                type="button"
                className={cn('min-h-11 w-full rounded-lg border border-emerald-500 bg-white px-3 py-1.5 text-left text-[13px] font-medium', PRESS)}
                onClick={() => insertAtTarget(target, insert.productId)}
              >
                {targetName(t, target, nameOf)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The kitchen sheet's module section: the "Modül ekle" button (opens the module picker) and the target step. */
export function KitchenAddModule() {
  const { t } = useTranslation();
  return (
    <div data-testid="kitchen-palette">
      <KitchenTargetList />
      <button
        type="button"
        data-testid="kitchen-add-module"
        onClick={() => useEditorStore.getState().openKitchenModulePicker(true)}
        className={cn('flex h-11 w-full items-center justify-center gap-2 rounded-full bg-emerald-600 text-sm font-semibold text-white', PRESS_ON, 'active:bg-emerald-700')}
      >
        <Plus className="size-4" aria-hidden />
        {t('editor.kitchen.modulePicker.add')}
      </button>
    </div>
  );
}
