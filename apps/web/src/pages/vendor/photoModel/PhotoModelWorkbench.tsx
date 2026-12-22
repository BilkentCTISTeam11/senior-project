import { type RefObject, useEffect, useRef, useState } from 'react';
import { DETAILED_ENGINE_SENTENCES_RELEASED } from '../../../lib/unreadSentences';
import {
  acceptRequirementsOf, type PhotoModelLimits, type PhotoModelRun, type PhotoModelVersion, useAcceptVersion, useSendAnswers, useSendCorrection,
} from '../../../vendor/photoModel.api';
import { type AcceptDraft, emptyAccept, PhotoModelAccept } from './PhotoModelAccept';
import { PhotoModelAnswers } from './PhotoModelAnswers';
import { type ComparePhoto, PhotoModelCompare } from './PhotoModelCompare';
import { PhotoModelCorrectionForm } from './PhotoModelCorrectionForm';
import { cannotCorrectText } from './PhotoModelLimits';
import type { CreditPrice } from './PhotoModelCredits';
import { PhotoModelReviseForm } from './PhotoModelReviseForm';
import { PhotoModelVersionCard } from './PhotoModelVersionCard';
import { usePhotoModelText } from './photoModelText';
import { layerOfCheck, type RoundDraft } from './roundDraft';

/** The size question belongs to the run and has its own card. */
export const isSizeQuestion = (question: { versionId: string | null; code: string | null }) => question.versionId === null && question.code === 'SIZE_MISMATCH';

/**
 * OC-10a parts 12 and 13: the version on screen with what the vendor can do about it. The compare view (photo beside
 * render) takes the place of the card's renders, with the correction form under it; CORRECT rows of the checks lead
 * into the form with their layer; the open questions of the newest version are answered in one sitting. Every write
 * goes through `photoModel.api.ts`, which puts the server's answer (the run WORKING) in place at once.
 */
export function PhotoModelWorkbench({
  productId,
  run,
  limits,
  version,
  isNewest,
  photos,
  photoSetId = null,
  round,
  onRound,
  onBackToNewest,
  formRef,
  revise,
  onRevise,
  credit = null,
}: {
  productId: string;
  run: PhotoModelRun;
  limits: PhotoModelLimits | null;
  version: PhotoModelVersion;
  isNewest: boolean;
  photos: readonly ComparePhoto[];
  /** The photo set the page shows: a photo mark keeps it (review of f25b24c6, m1). */
  photoSetId?: string | null;
  round: RoundDraft;
  onRound: (next: RoundDraft) => void;
  onBackToNewest: () => void;
  formRef: RefObject<HTMLElement | null>;
  /** OC-17 part A6: the revision box's sentence (a DETAILED run), held by the page. */
  revise: string;
  onRevise: (value: string) => void;
  /** OC-36: what the next correction or answers round costs; null when the server did not say. */
  credit?: CreditPrice | null;
}) {
  const text = usePhotoModelText();
  const correction = useSendCorrection(productId);
  const answers = useSendAnswers(productId);
  const accept = useAcceptVersion(productId);
  // Part 10: the accept step's ticks, per version (another version on screen starts with nothing ticked).
  const [acceptState, setAcceptState] = useState<AcceptDraft | null>(null);
  const acceptDraft = acceptState?.versionId === version.id ? acceptState : emptyAccept(version.id);
  const acceptRef = useRef<HTMLElement | null>(null);
  const cannot = cannotCorrectText(text, run, limits);
  // A version whose files are gone cannot be the base of a round (the API answers BASE_INVALID).
  const correctable = cannot === null && version.renders.length > 0;
  const layers = (limits?.layers ?? []).filter((layer) => text(`round.layer.${layer}.title`) && text(`round.layer.${layer}.hint`));
  // OC-17 (spec §9): a DETAILED run takes no questions, answers, marks or counts; its one way to ask for a change is the
  // revision box (one sentence, layer PARTS), in place of the correction form.
  const detailed = run.engine === 'DETAILED';
  const revisable = detailed && correctable && DETAILED_ENGINE_SENTENCES_RELEASED;
  const marking = !detailed && correctable && round.open && round.editing !== null;
  const setDraft = (patch: Partial<RoundDraft['draft']>) => onRound({ ...round, draft: { ...round.draft, ...patch } });
  const openWith = (checkLayer: string) => {
    // Review of bee8df2b (m8): a frame or counts row without FRAME offered chooses no layer, and does not keep one chosen before
    // (PARTS from a structure row would lead into CHANGED_OUTSIDE_LAYER): the vendor chooses.
    const chosen = layerOfCheck(checkLayer, layers);
    onRound({ ...round, open: true, layer: chosen ?? (checkLayer === 'frame' || checkLayer === 'counts' ? null : round.layer) });
    // After the render that opens it: the form is where the vendor goes next.
    setTimeout(() => {
      const form = formRef.current;
      form?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      form?.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true });
    }, 0);
  };
  const toRevise = () => {
    setTimeout(() => {
      const box = formRef.current;
      box?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      box?.querySelector<HTMLElement>('textarea')?.focus({ preventScroll: true });
    }, 0);
  };
  const questions = detailed ? [] : run.questions.filter((question) => !isSizeQuestion(question));
  const open = isNewest ? questions.filter((question) => question.versionId === version.id) : [];

  // Part 10: accepting the version on screen. In review: nothing (the run card and the line above say why). While the
  // run works or waits: why not now. Without its model file: why not at all. Otherwise the step.
  const idle = run.status === 'READY' || run.status === 'ACCEPTED';
  const acceptable = !run.inReview && idle && version.glbApiPath !== null && version.renders.length > 0;
  const confirmFromRow = (code: string) => {
    setAcceptState({ ...acceptDraft, open: true, codes: [...new Set([...acceptDraft.codes, code])] });
    setTimeout(() => {
      const step = acceptRef.current;
      step?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      step?.querySelector<HTMLInputElement>(`[data-accept-key="${code}"] input`)?.focus({ preventScroll: true });
    }, 0);
  };
  // Review of f25b24c6 (m5): ticks of another version are not carried over. When the step had something (open, or a tick)
  // for a version that is no longer the one shown (a poll brought a newer one, or the vendor chose another), a line says so.
  const ticksReset = acceptState !== null && acceptState.versionId !== version.id && (acceptState.open || acceptState.codes.length > 0 || acceptState.layers.length > 0);
  const actionKind = run.inReview ? 'review' : acceptable ? `step:${version.id}` : 'unavailable';
  // When what stands in the step's place changes while the focus was in the step (an accept that succeeded, a poll that
  // replaced the version or stopped the run), the step's elements are gone and the focus with them: it goes to the
  // sentence that took its place (`data-accept-focus`), never to the top of the page.
  const actionsRef = useRef<HTMLDivElement>(null);
  const lastKind = useRef(actionKind);
  const focusWasInStep = useRef(false);
  useEffect(() => {
    const changed = lastKind.current !== actionKind;
    lastKind.current = actionKind;
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    if (changed && focusWasInStep.current && lost) actionsRef.current?.querySelector<HTMLElement>('[data-accept-focus]')?.focus();
  }, [actionKind]);
  // Where the vendor last was: read on the document, since the card (and this container) is mounted again per version,
  // and an element that is removed while focused sends no event. A press elsewhere counts as leaving.
  useEffect(() => {
    const note = (event: Event) => {
      focusWasInStep.current = event.target instanceof Node && actionsRef.current !== null && actionsRef.current.contains(event.target);
    };
    document.addEventListener('focusin', note);
    document.addEventListener('pointerdown', note);
    return () => {
      document.removeEventListener('focusin', note);
      document.removeEventListener('pointerdown', note);
    };
  }, []);
  const focusable = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';
  const actions = (
    <div ref={actionsRef} data-testid="accept-actions">
      {run.inReview ? (
        // Part 10: the accepted model is on its way to or in our team's review; no step meanwhile, and the line says why.
        <p data-testid="accept-in-review" data-accept-focus tabIndex={-1} className={`rounded-[10px] bg-ink-100 px-3 py-2 text-sm text-ink-700 ${focusable}`}>
          {text('accept.inReviewNote')}
        </p>
      ) : acceptable ? (
        <PhotoModelAccept
          key={`accept:${version.id}`}
          ref={acceptRef}
          version={version}
          requirements={acceptRequirementsOf(run, version)}
          draft={acceptDraft}
          onDraft={setAcceptState}
          onSend={(input) => accept.mutateAsync(input)}
          ticksReset={ticksReset}
        />
      ) : (
        <p data-testid="accept-unavailable" data-accept-focus tabIndex={-1} className={`rounded-[10px] bg-ink-100 px-3 py-2 text-sm text-ink-700 ${focusable}`}>
          {text(idle ? 'accept.noFile' : 'accept.notNow')}
        </p>
      )}
    </div>
  );

  return (
    <PhotoModelVersionCard
      key={version.id}
      version={version}
      newest={isNewest}
      questions={questions}
      excludeQuestionIds={run.questions.filter(isSizeQuestion).map((question) => question.id)}
      note={
        !isNewest && (
          <p data-testid="version-older" className="text-sm text-ink-900">
            {text('compare.older', { n: version.n })}{' '}
            <button type="button" onClick={onBackToNewest} className="min-h-11 font-semibold text-emerald-700 underline">
              {text('compare.backToNewest')}
            </button>
            {/* Said where the older version is chosen, before any form is open: a later round carries only its own chain. */}
            <span className="block">{text('round.olderBase')}</span>
          </p>
        )
      }
      onCorrect={detailed ? (revisable ? toRevise : undefined) : correctable && layers.length > 0 ? openWith : undefined}
      onConfirm={acceptable ? confirmFromRow : undefined}
      actions={actions}
      compare={
        <div className="space-y-4">
          <PhotoModelCompare
            version={version}
            photos={photos}
            marks={{ photo: round.draft.photo, render: round.draft.render?.versionId === version.id ? round.draft.render : null }}
            marking={marking}
            onMarkPhoto={(index, rect) => setDraft({ photo: rect ? { index, rect, setId: photoSetId } : null })}
            onMarkRender={(view, rect) => setDraft({ render: rect ? { versionId: version.id, view, rect } : null })}
          />
          <div data-go="correct" className="scroll-mt-4">
          {detailed ? (
            revisable ? (
              <PhotoModelReviseForm ref={formRef} base={version} value={revise} onChange={onRevise} credit={credit} onSend={(input) => correction.mutateAsync(input)} />
            ) : (
              cannot && <p data-testid="round-unavailable" className="rounded-[10px] bg-ink-100 px-3 py-2 text-sm text-ink-700">{cannot}</p>
            )
          ) : correctable && layers.length > 0 ? (
            <PhotoModelCorrectionForm
              ref={formRef}
              round={round}
              onRound={onRound}
              base={version}
              olderBase={!isNewest}
              layers={layers}
              roundsLeft={limits?.roundsLeft ?? null}
              photos={photos}
              credit={credit}
              onSend={(input) => correction.mutateAsync(input)}
            />
          ) : (
            cannot && <p data-testid="round-unavailable" className="rounded-[10px] bg-ink-100 px-3 py-2 text-sm text-ink-700">{cannot}</p>
          )}
          </div>
        </div>
      }
      answering={
        !detailed && open.length > 0 ? (
          <div data-go="answer" className="scroll-mt-4">
          <PhotoModelAnswers
            key={version.id}
            questions={open}
            versionId={version.id}
            roundsLeft={limits?.roundsLeft ?? null}
            disabledReason={cannot}
            credit={credit}
            onSend={(input) => answers.mutateAsync(input)}
          />
          </div>
        ) : undefined
      }
    />
  );
}
