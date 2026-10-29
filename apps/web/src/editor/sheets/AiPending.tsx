import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useAiStore } from '../ai/ai.store';

/** Time-based progress text (there is no streaming; the copy says "yaklaşık"). */
export function progressKey(note: 'none' | 'retry' | 'busy', elapsedSeconds: number): string {
  if (note === 'retry') return 'retry';
  if (note === 'busy') return 'busy';
  if (elapsedSeconds < 6) return 'read';
  if (elapsedSeconds < 14) return 'pick';
  if (elapsedSeconds < 28) return 'place';
  if (elapsedSeconds < 60) return 'slow';
  return 'long';
}

/**
 * Pending: a finished proposal is charged either way, so nothing is "cancelled"; "Sonra getir" (from the first send on)
 * unlocks the editor and keeps the stored request, which the form offers to fetch for free.
 */
export function AiPending({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const note = useAiStore((s) => s.pendingNote);
  const since = useAiStore((s) => s.pendingSince);
  const later = useAiStore((s) => s.later);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <div className="space-y-3" data-testid="ai-pending">
      <div className="flex items-center gap-3">
        <Loader2 className="size-5 shrink-0 animate-spin text-emerald-600" aria-hidden />
        <p role="status" className="text-[15px] text-ink-950">
          {t(`editor.ai.progress.${progressKey(note, elapsed)}`)}
        </p>
      </div>
      <p className="text-xs text-ink-500">{t('editor.ai.progress.elapsed', { s: elapsed })}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" className="min-h-11" onClick={onClose}>
          {t('editor.ai.progress.closePanel')}
        </Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={later} data-testid="ai-later">
          {t('editor.ai.resume.later')}
        </Button>
      </div>
    </div>
  );
}
