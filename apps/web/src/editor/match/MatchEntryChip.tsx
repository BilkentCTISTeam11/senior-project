import { ScanLine } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { useMatchBannerState } from './MatchBanner';
import { useMatchModel } from './useMatchModel';

/**
 * M9-5 W1: the sheet's permanent entry. Whenever the matcher has a proposal to review it is one tap away, whatever happened to the banner (dismissed,
 * nothing open any more, the sheet closed). It yields to the banner while that is showing (the banner has its own "İncele") and while the sheet is
 * open, so there is never a second entry or a second "Geri al". The number is the banner's: what is still open, else what awaits an OK.
 */
export function MatchEntryChip({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { visible, off } = useMatchBannerState();
  const { hasContent, counts } = useMatchModel();
  const sheet = useEditorStore((s) => s.sheet);
  if (off || visible || sheet === 'match' || !hasContent) return null;
  const count = counts.open > 0 ? counts.open : counts.unreviewed;
  return (
    <button
      type="button"
      data-testid="match-entry"
      data-match-opener
      aria-label={count > 0 ? t('editor.match.entryAria', { count }) : t('editor.match.entryAriaNone')}
      className={cn(
        'pointer-events-auto inline-flex min-h-11 items-center gap-2 self-start rounded-full border border-ink-200 bg-ink-50 px-4 text-sm font-semibold text-ink-950 shadow-[0_6px_18px_rgba(26,23,20,0.16)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
        className,
      )}
      onClick={() => useEditorStore.getState().openSheet('match')}
    >
      <ScanLine className="size-4" aria-hidden />
      <span>{t('editor.match.entry')}</span>
      {count > 0 && <span data-testid="match-entry-count" className="min-w-5 rounded-full bg-emerald-600 px-1.5 text-center text-xs text-white">{count}</span>}
    </button>
  );
}
