/**
 * CV3-05a §6.5 (05a3): run-action refusals are announced in a `role="status"` live region, and shown for a few seconds
 * over the view (the text is `kitchenRefusalText`: a new BLOCK reads as its own issue).
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText } from './kitchen';

export const KITCHEN_NOTICE_MS = 4000;

export function KitchenAnnouncer() {
  const { t } = useTranslation();
  const notice = useEditorStore((s) => s.runNotice);
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    if (!notice) return;
    const show = window.setTimeout(() => setShown(notice.seq), 0);
    const hide = window.setTimeout(() => setShown((v) => (v === notice.seq ? null : v)), KITCHEN_NOTICE_MS);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [notice]);
  const visible = notice && shown === notice.seq;
  return (
    <div className="pointer-events-none absolute inset-x-3 top-[120px] z-40 flex justify-center md:top-28">
      <p role="status" aria-live="polite" data-testid="kitchen-notice" className={visible ? 'rounded-full bg-ink-950/90 px-4 py-2 text-[13px] font-medium text-white shadow-lg' : 'sr-only'}>
        {notice ? kitchenRefusalText(t, notice.refusal) : ''}
      </p>
    </div>
  );
}
