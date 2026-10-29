import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/Alert';
import { useEditorStore } from './editor.store';

const BASE_MS = 4000;
const MS_PER_CHAR = 60;
const MAX_MS = 20000;
/** A family swap notice carries a one-tap undo, so it stays long enough to act on (WCAG 2.2.1). */
const UNDO_MS = 10000;

/** CV2-05v-3b: notices of a committed family swap; each offers "Geri al". */
export const isFamilySwapNotice = (key: string | null): boolean =>
  key === 'editor.family.sizeBlocked' ||
  key === 'editor.family.sizeChanged' ||
  key === 'editor.family.variantReset';

/**
 * How long a notice stays: the old 4 s for short messages, longer for the corrective recess copy (about 60 ms per
 * character, at most 20 s, WCAG 2.2.1). Notices of other features keep exactly 4 s.
 */
export function noticeDuration(key: string, text: string): number {
  if (isFamilySwapNotice(key)) return UNDO_MS;
  return key.startsWith('editor.recess.')
    ? Math.min(MAX_MS, Math.max(BASE_MS, text.length * MS_PER_CHAR))
    : BASE_MS;
}

/** Keep the live region mounted so text changes, including repeated notices, are announced. */
export function PlacementNotice() {
  const { t } = useTranslation();
  const notice = useEditorStore((s) => s.placementNotice);
  const clear = useEditorStore((s) => s.clearPlacementNotice);
  const undo = useEditorStore((s) => s.undo);
  const seq = useEditorStore((s) => s.placementNoticeSeq);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(clear, noticeDuration(notice, t(notice)));
    return () => window.clearTimeout(timeout);
  }, [notice, seq, clear, t]); // `seq` restarts the timer when the same notice is raised again
  return (
    <Alert
      tone="warning"
      className={
        notice ? 'pointer-events-auto flex w-full items-center justify-between gap-3' : 'sr-only'
      }
    >
      <span>{notice ? t(notice) : ''}</span>
      {notice && isFamilySwapNotice(notice) && (
        <button
          type="button"
          data-testid="placement-notice-undo"
          className="min-h-11 shrink-0 rounded-md px-3 font-semibold underline"
          onClick={() => {
            undo();
            clear();
          }}
        >
          {t('editor.undo')}
        </button>
      )}
      {notice && (
        <button
          type="button"
          aria-label={t('common.close')}
          className="min-h-11 min-w-11 rounded-md"
          onClick={clear}
        >
          ×
        </button>
      )}
    </Alert>
  );
}
