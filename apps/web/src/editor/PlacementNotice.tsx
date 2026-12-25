import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { useEditorStore } from './editor.store';

/** Task 59 (owner Q2): one-off refusals stay 6 s. */
const BASE_MS = 6000;
const MS_PER_CHAR = 60;
const MAX_MS = 20000;
/** A family swap notice carries a one-tap undo, so it stays long enough to act on (WCAG 2.2.1). */
const UNDO_MS = 10000;

/** CV2-05v-3b: notices of a committed family swap; each offers "Geri al". */
export const isFamilySwapNotice = (key: string | null): boolean =>
  key === 'editor.family.sizeBlocked' ||
  key === 'editor.family.sizeChanged' ||
  key === 'editor.family.variantReset' ||
  // CV2-20: a swap or replace that dropped the previous beam/optic offers the same one-tap undo.
  key === 'editor.opticNotAccepted';

/**
 * How long a notice stays: 6 s for short messages (task 59; 4 s before), longer for the corrective recess copy (about 60 ms per
 * character, at most 20 s, WCAG 2.2.1). Notices of other features keep exactly 6 s.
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
  const noticeParams = useEditorStore((s) => s.placementNoticeParams);
  // CV2-04g (S2b): the clearance and fallback copy interpolate numbers; the values belong to the notice they were raised with.
  const values = notice && noticeParams?.key === notice ? noticeParams.values : undefined;
  const text = notice ? t(notice, values) : '';
  // While the pointer rests on the notice or focus is inside it (its /plans link, undo or close), it stays; the full
  // duration starts again once both leave (WCAG 2.2.1).
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // A dismissed notice takes its buttons with it (no blur/leave follows): the next notice starts unpaused.
  if (!notice && (hovered || focused)) {
    setHovered(false);
    setFocused(false);
  }
  const paused = hovered || focused;
  useEffect(() => {
    if (!notice || paused) return;
    const timeout = window.setTimeout(clear, noticeDuration(notice, text));
    return () => window.clearTimeout(timeout);
  }, [notice, seq, clear, text, paused]); // `seq` restarts the timer when the same notice is raised again
  return (
    <div
      className="contents"
      data-testid="placement-notice"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <Alert
        tone="warning"
        className={
          // GENEL-19: a solid ground, since the text lies over the room; below md it leaves the tool rail's 60 px free, so its buttons can be tapped.
          notice ? 'pointer-events-auto flex w-full items-center justify-between gap-3 bg-ink-50 text-warning-700 max-md:mr-[60px] max-md:w-[calc(100%-60px)] max-md:self-start' : 'sr-only'
        }
      >
        <span>
          {text}
          {/* The plan-limit notice (duplicate, task 58-A) offers the plans page like the catalogue deep link does. */}
          {notice === 'editor.placementLimit' && (
            <>
              {' '}
              <Link to="/plans" state={{ reason: 'quota' }} className="underline">
                {t('placement.viewPlans')}
              </Link>
            </>
          )}
        </span>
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
    </div>
  );
}
