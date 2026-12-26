import { useEffect, useRef } from 'react';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { useElectricalEdit, type ElectricalRefusal, type ElectricalSource } from './electrical.store';
import { selectPoint, undoDelete } from './electricalActions';
import { useElectricalTexts } from './electricalView';

/** Why a step was refused; `live` is the reason of the place under the pointer. It is read out by `ElectricalSaid`. */
export function RefusedNotice({ from, live = null }: { from: ElectricalSource; live?: ElectricalRefusal | null }) {
  const { refusal: text } = useElectricalTexts();
  const refused = useElectricalEdit((s) => (s.refused?.from === from ? s.refused.refusal : null));
  const shown = live ?? refused;
  return shown && <p data-testid="electrical-refused" className={cn('pointer-events-auto rounded-xl bg-white px-3 py-2 text-sm text-danger-600', from === 'plan' && 'shadow-[0_6px_18px_rgba(26,23,20,0.16)]')}>{text(shown)}</p>;
}

/** "Priz silindi. Geri al", for as long as nothing else has changed. */
export function DeletedNotice({ from }: { from: ElectricalSource }) {
  const { t } = useElectricalTexts();
  const deleted = useElectricalEdit((s) => s.deleted);
  const current = useEditorStore((s) => s.scene === deleted?.scene);
  const undo = useRef<HTMLButtonElement>(null);
  const shown = deleted?.from === from && current;
  // The control that had the focus went with the point.
  useEffect(() => { if (shown && focusIsLost()) undo.current?.focus({ preventScroll: true }); }, [shown, deleted]);
  if (!shown) return null;
  return (
    <div data-testid="electrical-deleted" className="pointer-events-auto flex items-center gap-2 rounded-xl bg-ink-950 py-1 pl-3 pr-1 text-sm text-white">
      <span className="flex-1">{t('editor.electrical.deleted', { name: deleted.name })}</span>
      <button
        ref={undo} type="button" className="min-h-11 rounded-lg px-3 font-semibold underline"
        onClick={() => {
          const before = new Set(deleted.scene.electrical?.points.map((p) => p.id));
          if (undoDelete()) selectPoint(useEditorStore.getState().scene?.electrical?.points.find((p) => !before.has(p.id))?.id ?? null);
        }}
      >
        {t('editor.undo')}
      </button>
    </div>
  );
}

/** Whether the control that had the focus is no longer on the page. */
export const focusIsLost = (): boolean => document.activeElement === null || document.activeElement === document.body;

/** The live region of the panel. It is on the page as long as the panel is, also while the phone sheet is at its small height. */
export function ElectricalSaid() {
  const said = useElectricalEdit((s) => s.said);
  return (
    <p role="status" aria-live="polite" data-testid="electrical-said" className="sr-only">
      {said.sentence}
      {/* The same sentence again has to be another text. */}
      {said.count % 2 === 1 ? '\u00a0' : ''}
    </p>
  );
}
