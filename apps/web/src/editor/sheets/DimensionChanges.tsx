import { Pencil, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type DimensionChange } from './pendingDimensions';

const textButton =
  'inline-flex min-h-6 items-center gap-1 rounded-md px-1 font-medium text-emerald-600 underline underline-offset-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40';
/** Lines shown before the rest folds into "+N daha". */
const SHOWN = 4;

/** Under a changed field: a mark (icon and word, not colour only), the saved value and, where offered, its undo. */
export function ChangedNote({ id, before, undoLabel, onUndo }: { id: string; before: string; undoLabel?: string; onUndo?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-ink-700">
      <p id={id} className="inline-flex min-w-0 items-center gap-1 break-words">
        <Pencil className="size-3 shrink-0 text-copper-600" aria-hidden />
        <span className="font-semibold">{t('editor.dimensionChanges.changed')}</span>
        <span>· {t('editor.dimensionChanges.before', { value: before })}</span>
      </p>
      {onUndo && (
        <button type="button" className={textButton} aria-label={undoLabel} onClick={onUndo}>
          <Undo2 className="size-3" aria-hidden />
          {t('editor.dimensionChanges.undo')}
        </button>
      )}
    </div>
  );
}

/** The pending changes next to the save button. Not a live region: the impact preview already speaks for the edit. */
export function DimensionChangeList({ changes }: { changes: DimensionChange[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (changes.length === 0) return null;
  // One hidden line is shown rather than folded: the button would take the same room.
  const folds = changes.length > SHOWN + 1;
  const shown = folds && !open ? changes.slice(0, SHOWN) : changes;
  return (
    <section
      className="rounded-xl border border-ink-200 bg-ink-50 px-4 py-3 text-sm text-ink-700"
      aria-label={t('editor.dimensionChanges.title')}
      data-testid="room-changes"
    >
      <h3 className="font-semibold text-ink-900">{t('editor.dimensionChanges.title')}</h3>
      <ul className="mt-1 space-y-0.5">
        {shown.map((change) => (
          <li key={change.key} className="break-words tabular-nums">
            {change.label}
            {change.before === null ? ': ' : ` ${change.before} → `}
            <strong className="font-semibold text-ink-950">{change.after}</strong>
          </li>
        ))}
      </ul>
      {folds && (
        <button type="button" className={textButton} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('editor.dimensionChanges.less') : t('editor.dimensionChanges.more', { count: changes.length - SHOWN })}
        </button>
      )}
    </section>
  );
}
