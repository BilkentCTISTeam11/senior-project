import { useEffect } from 'react';
import { Check, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor/editor.store';
import { useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import { markUndone } from '../editor/ai-panel/interactionLog';
import { describeDone, describePartial, describeReduced } from '../editor/ai/intentOutcome';
import { PlanSummary } from './PlanSummary';
import { ctaPrimary, ctaText } from './styles';

/**
 * Result footer shared by the wall-paint, door/window, place and rearrange cards (the replace and remove cards keep their own copy of the
 * same pattern). Reads the card's result from the shared outcome store: the button is disabled while applying and after applying, a
 * second click never reaches the editor, the result is an in-card `role="status"`, and a direct edit offers "Undo" for exactly that step.
 */
export function ApplyFooter({ outcomeKey, designId, cta, hint, applyingKey, doneKey, testId, undo, confirm, skeleton = false, disabled = false }: {
  outcomeKey: string; designId: string; cta: string; hint: string; applyingKey: string; doneKey: string; testId: string;
  /** False for cards whose result is a proposal in the AI panel (nothing to undo from the card). */
  undo: boolean;
  /** Queues the intent; true when it was handed to the open editor (so a result will come back), false when it navigates there. */
  confirm: () => boolean;
  /** Shows placeholder lines while the result is being prepared (the place and rearrange cards, whose result takes seconds). */
  skeleton?: boolean;
  /** The action cannot be started now (for example not enough credits). */
  disabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const outcome = useAiPanelStore((state) => state.replaceOutcomes[outcomeKey]);
  const applied = outcome?.status === 'applied' ? outcome : null;
  // The edit is the editor's latest history step and the scene is still exactly what it left; any later edit disables Undo.
  const undoable = useEditorStore((state) => undo && Boolean(applied) && state.designId === designId && state.scene === applied!.after && state.past[state.past.length - 1] === applied!.before);
  const inEditor = useEditorStore((state) => state.designId === designId && Boolean(state.scene));
  const revertedElsewhere = useEditorStore((state) => undo && Boolean(applied?.before) && state.designId === designId && state.scene === applied!.before);
  useEffect(() => { if (revertedElsewhere) useAiPanelStore.getState().setReplaceOutcome(outcomeKey, null); }, [revertedElsewhere, outcomeKey]);

  const onApply = () => {
    // Read the live store, not the rendered value: two clicks in one tick must still apply once.
    const current = useAiPanelStore.getState().replaceOutcomes[outcomeKey];
    if (current?.status === 'applying' || current?.status === 'applied') return;
    if (confirm()) useAiPanelStore.getState().setReplaceOutcome(outcomeKey, { status: 'applying' });
  };
  // S1.2: a partial result waits as a preview in the room; Approve / Reject go to the editor hook (once, by this card's key).
  const onDecide = (accept: boolean) => {
    if (useAiPanelStore.getState().replaceOutcomes[outcomeKey]?.status !== 'preview') return;
    useAiPanelStore.getState().decidePartial(outcomeKey, accept);
  };
  const onUndo = () => {
    if (!undoable) return;
    useEditorStore.getState().undo();
    markUndone(outcomeKey); // also recognised from the editor history (a global undo), so this is the same transition said twice
    useAiPanelStore.getState().setReplaceOutcome(outcomeKey, null);
  };

  if (applied) return (
    <div className="mt-3" data-testid={`${testId}-result`}>
      <div role="status" className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold text-emerald-700"><Check aria-hidden className="size-4" />{t(doneKey)}</span>
        {undo && <button type="button" disabled={!undoable} className={`${ctaText} disabled:cursor-not-allowed disabled:opacity-50`} onClick={onUndo}>{t('assistant.design.replaceUndo')}</button>}
      </div>
      {applied.note && applied.moves && applied.moves.length > 0 && (
        <p data-testid={`${testId}-move-note`} className="mt-2 text-xs text-ink-700">{(applied.note === 'reduced' ? describeReduced : describeDone)(t, i18n.language, applied.moves)}</p>
      )}
      {applied.plan && <PlanSummary view={applied.plan} />}
      {undo && !undoable && <p data-testid={`${testId}-undo-reason`} className="mt-2 text-xs text-ink-700">{t(inEditor ? 'assistant.design.undoStale' : 'assistant.design.undoInEditor')}</p>}
    </div>
  );
  if (outcome?.status === 'preview') return (
    <div className="mt-3" data-testid={`${testId}-preview`}>
      <p role="status" data-testid={`${testId}-partial`} className="flex items-start gap-2 rounded-lg border border-warning-600/30 bg-warning-600/10 p-3 text-sm font-medium text-warning-800">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{outcome.plan ? t('assistant.design.plan.partialAsk') : describePartial(t, i18n.language, outcome.moves)}</span>
      </p>
      {outcome.plan && <PlanSummary view={outcome.plan} />}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" data-testid={`${testId}-approve`} className={`${ctaPrimary} w-full sm:w-auto`} onClick={() => onDecide(true)}>{t('assistant.design.partialApprove')}</button>
        <button type="button" data-testid={`${testId}-reject`} className={`${ctaText} min-h-11`} onClick={() => onDecide(false)}>{t('assistant.design.partialReject')}</button>
      </div>
    </div>
  );
  // FIX-01 R4: the item is already where it was asked to be; neutral, not a failure, and nothing left to apply.
  if (outcome?.status === 'unchanged') return (
    <p role="status" data-testid={`${testId}-unchanged`} className="mt-3 flex items-center gap-1.5 text-sm font-medium text-ink-700"><Check aria-hidden className="size-4" />{t('assistant.design.alreadyThere')}</p>
  );
  const applying = outcome?.status === 'applying';
  return (
    <>
      {outcome?.status === 'failed' && (
        <p role="alert" data-testid={`${testId}-failed`} className="mt-3 flex items-start gap-2 rounded-lg border border-warning-600/30 bg-warning-600/10 p-3 text-sm font-medium text-warning-800">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{t(outcome.reason)}</span>
        </p>
      )}
      {outcome?.status === 'failed' && outcome.plan && <PlanSummary view={outcome.plan} showReason={false} />}
      <p className="my-3 text-xs text-ink-700">{hint}</p>
      <div role="status" className="sr-only">{applying ? t(applyingKey) : ''}</div>
      {skeleton && applying && <div aria-hidden data-testid={`${testId}-skeleton`} className="mb-3 space-y-2"><div className="h-3 w-3/4 rounded bg-ink-100 motion-safe:animate-pulse" /><div className="h-3 w-1/2 rounded bg-ink-100 motion-safe:animate-pulse" /></div>}
      <button type="button" disabled={applying || disabled} className={`${ctaPrimary} w-full disabled:cursor-wait disabled:opacity-60 sm:w-auto`} onClick={onApply}>{applying ? t(applyingKey) : cta}</button>
    </>
  );
}
