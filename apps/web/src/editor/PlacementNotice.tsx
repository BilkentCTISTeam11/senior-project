import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/Alert';
import { useEditorStore } from './editor.store';

/** Keep the live region mounted so text changes, including repeated notices, are announced. */
export function PlacementNotice() {
  const { t } = useTranslation();
  const notice = useEditorStore((s) => s.placementNotice);
  const clear = useEditorStore((s) => s.clearPlacementNotice);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(clear, 4000);
    return () => window.clearTimeout(timeout);
  }, [notice, clear]);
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
