/**
 * CV3-05a §6.5 (05a3) — what a run action says: ONE persistent polite live region (review mn9, a11y m1) speaks a refusal
 * (`kitchenRefusalText`: a new BLOCK reads as its own issue) or an announcement (a module or run removed, a new position)
 * once; the same text twice in a row is spoken twice (the region is emptied for a moment first). Refusals are also shown for a few seconds over the
 * view as a toast, `aria-hidden` (the region speaks it) and hidden while the module sheet is open (its own line shows it).
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText } from './kitchen';
import { StorageAnnouncer } from './StorageAnnouncer';

export const KITCHEN_NOTICE_MS = 4000;
const SPEAK_GAP_MS = 60;

export function KitchenAnnouncer() {
  const { t } = useTranslation();
  const notice = useEditorStore((s) => s.runNotice);
  const announcement = useEditorStore((s) => s.runAnnouncement);
  const moduleOpen = useEditorStore((s) => !!s.kitchenModule);
  // S1-02: presentation mode shows no notice (the live region still speaks).
  const presenting = useEditorStore((s) => s.presenting);
  const [shown, setShown] = useState<number | null>(null);
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    if (!notice) return;
    const show = window.setTimeout(() => setShown(notice.seq), 0);
    const hide = window.setTimeout(() => setShown((v) => (v === notice.seq ? null : v)), KITCHEN_NOTICE_MS);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [notice]);
  // The newer of the two (they share one counter).
  const current = notice && (!announcement || notice.seq > announcement.seq) ? notice : announcement;
  const seq = current?.seq ?? 0;
  useEffect(() => {
    const empty = window.setTimeout(() => setSpoken(''), 0);
    if (!current) return () => window.clearTimeout(empty);
    const speak = window.setTimeout(() => setSpoken(kitchenRefusalText(t, current.refusal)), SPEAK_GAP_MS);
    return () => {
      window.clearTimeout(empty);
      window.clearTimeout(speak);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq, t]);
  const visible = !!notice && shown === notice.seq && !moduleOpen && !presenting;
  return (
    <>
      <StorageAnnouncer />
      <p role="status" aria-live="polite" data-testid="kitchen-notice" className="sr-only">
        {spoken}
      </p>
      {visible && notice && (
        <div className="pointer-events-none absolute inset-x-3 top-[120px] z-40 flex justify-center md:top-28" aria-hidden="true">
          <p data-testid="kitchen-notice-toast" className="rounded-full bg-ink-950/90 px-4 py-2 text-[13px] font-medium text-white shadow-lg">
            {kitchenRefusalText(t, notice.refusal)}
          </p>
        </div>
      )}
    </>
  );
}
