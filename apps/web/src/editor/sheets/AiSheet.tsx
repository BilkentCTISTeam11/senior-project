import { Loader2, Sparkles } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../auth/auth.store';
import { type AiPanelPhase, bindAiQueryClient, useAiStore } from '../ai/ai.store';
import { purgeForeignResume } from '../ai/aiResume';
import { useEditorStore } from '../editor.store';
import { AiApplied } from './AiApplied';
import { AiError } from './AiError';
import { AiForm } from './AiForm';
import { AiPending } from './AiPending';
import { AiReview } from './AiReview';
import { Sheet } from './Sheet';
import { type SheetSnap } from './sheetSnap';

/** Binds the react-query client to `ai.store` (it updates the cached allowance) for as long as the editor is mounted. */
export function AiRuntime() {
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.principal?.id ?? null);
  useEffect(() => {
    bindAiQueryClient(queryClient);
    return () => bindAiQueryClient(null);
  }, [queryClient]);
  useEffect(() => {
    // Entries of another user go as soon as a principal is known (not while an expired token leaves it null).
    purgeForeignResume(userId);
    useAiStore.getState().refreshResume();
  }, [userId]);
  return null;
}

/** AI-12 F1: where the phone sheet goes in each phase (the user's own drag holds until the phase changes). */
const SNAP_BY_PHASE: Record<AiPanelPhase, SheetSnap> = { idle: 'full', pending: 'small', review: 'half', error: 'half', applied: 'small' };

/**
 * AI-06 panel. The shared editor `Sheet` is a non-modal phone bottom sheet (small / half / full), so the preview stays
 * visible and orbitable above it in every phase; the phase picks the height (AI-12 F1). On md and up it is the usual 420 px
 * floating panel for every state.
 */
export function AiSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const phase = useAiStore((s) => s.phase);
  const setSheetSnap = useEditorStore((s) => s.setSheetSnap);
  // The sheet height follows the phase; a drag by the user holds until the phase changes again.
  useEffect(() => setSheetSnap(SNAP_BY_PHASE[phase]), [phase, setSheetSnap]);
  return (
    <Sheet title={t('editor.ai.title')} onClose={onClose}>
      <AiSheetContent onClose={onClose} />
    </Sheet>
  );
}

/** Shared phase views: the unified panel and legacy wrapper render the same existing logic. */
export function AiSheetContent({ onClose }: { onClose: () => void }) {
  const phase = useAiStore((s) => s.phase);
  return <>
      {phase === 'idle' && <AiForm />}
      {phase === 'pending' && <AiPending onClose={onClose} />}
      {phase === 'review' && <AiReview />}
      {phase === 'error' && <AiError onClose={onClose} />}
      {phase === 'applied' && <AiApplied onClose={onClose} />}
  </>;
}

/** Floating pill while the panel is closed and a request runs or a result waits; it reopens the panel. */
export function AiStatusPill() {
  const { t } = useTranslation();
  const phase = useEditorStore((s) => s.aiPhase);
  const openSheet = useEditorStore((s) => s.openSheet);
  if (phase === 'idle') return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-[68px] z-10 flex justify-center md:top-24">
      <button
        type="button"
        onClick={() => openSheet('ai')}
        data-testid="ai-status-pill"
        className="pointer-events-auto flex min-h-11 items-center gap-2 rounded-full bg-ink-950 px-4 text-sm font-semibold text-ink-50 shadow-lg"
      >
        {phase === 'pending' ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="size-4" aria-hidden />
        )}
        {phase === 'pending' ? t('editor.ai.pill.pending') : t('editor.ai.pill.review')}
      </button>
    </div>
  );
}

/** Text-only banner over the viewport while a merged preview is shown (Uygula/Vazgeç exist once, in the panel). */
export function AiPreviewBanner() {
  const { t } = useTranslation();
  const previewing = useEditorStore((s) => s.aiPreview !== null);
  if (!previewing) return null;
  return (
    <div className="pointer-events-none absolute inset-x-3 top-[112px] z-10 flex justify-center md:top-[136px]">
      <p data-testid="ai-preview-banner" className="rounded-full bg-ink-950/90 px-4 py-1.5 text-xs font-medium text-white shadow-lg">
        {t('editor.ai.preview.banner')}
      </p>
    </div>
  );
}
