import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/Alert';
import { useEditorStore } from './editor.store';

const BASE_MS = 4000;
const MS_PER_CHAR = 60;
const MAX_MS = 20000;

/**
 * How long a notice stays: the old 4 s for short messages, longer for the corrective recess copy (about 60 ms per
 * character, at most 20 s, WCAG 2.2.1). Notices of other features keep exactly 4 s.
 */
export function noticeDuration(key: string, text: string): number {
  return key.startsWith('editor.recess.')
    ? Math.min(MAX_MS, Math.max(BASE_MS, text.length * MS_PER_CHAR))
    : BASE_MS;
}

/** Keep the live region mounted so text changes, including repeated notices, are announced. */
export function PlacementNotice() {
  const { t } = useTranslation();
  const notice = useEditorStore((s) => s.placementNotice);
  const clear = useEditorStore((s) => s.clearPlacementNotice);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(clear, noticeDuration(notice, t(notice)));
    return () => window.clearTimeout(timeout);
  }, [notice, clear, t]);
  return (
    <Alert
      tone="warning"
      className={
        notice ? 'pointer-events-auto flex w-full items-center justify-between gap-3' : 'sr-only'
      }
    >
      <span>{notice ? t(notice) : ''}</span>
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
