import { type RefObject, useRef, useState } from 'react';
import {
  acceptRequirementsOf, type PhotoModelLimits, type PhotoModelRun, type PhotoModelVersion, useAcceptVersion, useSendAnswers, useSendCorrection,
} from '../../../vendor/photoModel.api';
import { type AcceptDraft, emptyAccept, PhotoModelAccept } from './PhotoModelAccept';
import { PhotoModelAnswers } from './PhotoModelAnswers';
import { type ComparePhoto, PhotoModelCompare } from './PhotoModelCompare';
import { PhotoModelCorrectionForm } from './PhotoModelCorrectionForm';
import { cannotCorrectText } from './PhotoModelLimits';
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
  round,
  onRound,
  onBackToNewest,
  formRef,
}: {
  productId: string;
  run: PhotoModelRun;
  limits: PhotoModelLimits | null;
  version: PhotoModelVersion;
  isNewest: boolean;
  photos: readonly ComparePhoto[];
  round: RoundDraft;
  onRound: (next: RoundDraft) => void;
  onBackToNewest: () => void;
  formRef: RefObject<HTMLElement | null>;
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
  const marking = correctable && round.open && round.editing !== null;
  const setDraft = (patch: Partial<RoundDraft['draft']>) => onRound({ ...round, draft: { ...round.draft, ...patch } });
  const openWith = (checkLayer: string) => {
    onRound({ ...round, open: true, layer: layerOfCheck(checkLayer, layers) ?? round.layer });
    // After the render that opens it: the form is where the vendor goes next.
    setTimeout(() => {
      const form = formRef.current;
      form?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      form?.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true });
    }, 0);
  };
  const questions = run.questions.filter((question) => !isSizeQuestion(question));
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
  const actions = run.inReview ? null : acceptable ? (
    <PhotoModelAccept
      key={`accept:${version.id}`}
      ref={acceptRef}
      version={version}
      requirements={acceptRequirementsOf(run, version)}
      draft={acceptDraft}
      onDraft={setAcceptState}
      onSend={(input) => accept.mutateAsync(input)}
    />
  ) : (
    <p data-testid="accept-unavailable" className="rounded-[10px] bg-ink-100 px-3 py-2 text-sm text-ink-700">
      {text(idle ? 'accept.noFile' : 'accept.notNow')}
    </p>
  );

  return (
    <PhotoModelVersionCard
      key={version.id}
      version={version}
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
      onCorrect={correctable && layers.length > 0 ? openWith : undefined}
      onConfirm={acceptable ? confirmFromRow : undefined}
      actions={actions}
      compare={
        <div className="space-y-4">
          <PhotoModelCompare
            version={version}
            photos={photos}
            marks={{ photo: round.draft.photo, render: round.draft.render?.versionId === version.id ? round.draft.render : null }}
            marking={marking}
            onMarkPhoto={(index, rect) => setDraft({ photo: rect ? { index, rect } : null })}
            onMarkRender={(view, rect) => setDraft({ render: rect ? { versionId: version.id, view, rect } : null })}
          />
          {correctable && layers.length > 0 ? (
            <PhotoModelCorrectionForm
              ref={formRef}
              round={round}
              onRound={onRound}
              base={version}
              olderBase={!isNewest}
              layers={layers}
              roundsLeft={limits?.roundsLeft ?? null}
              photos={photos}
              onSend={(input) => correction.mutateAsync(input)}
            />
          ) : (
            cannot && <p data-testid="round-unavailable" className="rounded-[10px] bg-ink-100 px-3 py-2 text-sm text-ink-700">{cannot}</p>
          )}
        </div>
      }
      answering={
        open.length > 0 ? (
          <PhotoModelAnswers
            key={version.id}
            questions={open}
            versionId={version.id}
            roundsLeft={limits?.roundsLeft ?? null}
            disabledReason={cannot}
            onSend={(input) => answers.mutateAsync(input)}
          />
        ) : undefined
      }
    />
  );
}
