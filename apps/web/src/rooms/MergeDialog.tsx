import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * P3-4d S3: the "Tek oda yap" dialog, in the page's dialog style (as `PlacementConfirm`). `lines` is the confirmation (the confirm button
 * is shown); `refusal` is a refused merge (a sentence and a close button, no confirm). While `busy` both buttons are disabled.
 * Focus starts on the safe button, Tab stays inside, Escape cancels (not while busy), and focus returns to where it was.
 */
export function MergeDialog({ lines, refusal, notice, busy, onConfirm, onClose }: {
  lines?: string[];
  /** A sentence above the lines (the dry run was repeated because the home changed meanwhile). */
  notice?: string;
  refusal?: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  const closeRef = useRef(onClose);
  useEffect(() => { busyRef.current = busy; closeRef.current = onClose; });
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement));
  useEffect(() => () => {
    if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus();
  }, [opener]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!busyRef.current) closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !ref.current) return;
      const nodes = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (!ref.current.contains(active) || (event.shiftKey && active === first)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div
      ref={ref}
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="merge-dialog-title"
      data-testid="merge-dialog"
    >
      <Card className="w-full max-w-md rounded-[20px] bg-ink-50 p-5 shadow-xl">
        <h2 id="merge-dialog-title" className="text-[17px] font-semibold">{t('homes.merge.title')}</h2>
        <div className="mt-2 space-y-1 text-sm text-ink-700">
          {refusal !== undefined
            ? <p role="alert" data-testid="merge-refusal">{refusal}</p>
            : (
              <>
                {notice && <p role="status" data-testid="merge-rechecked" className="font-medium text-ink-950">{notice}</p>}
                {(lines ?? []).map((line, i) => <p key={i} data-testid="merge-line">{line}</p>)}
              </>
            )}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          {refusal !== undefined
            ? <Button size="sm" variant="secondary" autoFocus disabled={busy} onClick={onClose}>{t('common.close')}</Button>
            : (
              <>
                <Button size="sm" variant="secondary" autoFocus disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
                <Button size="sm" variant="danger" loading={busy} data-testid="merge-confirm" onClick={onConfirm}>{t('homes.merge.confirm')}</Button>
              </>
            )}
        </div>
      </Card>
    </div>
  );
}
