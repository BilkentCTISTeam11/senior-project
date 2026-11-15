import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { type PhotoModelRun, type PhotoModelState } from '../../../vendor/photoModel.api';
import { ConfirmBox } from './ConfirmBox';
import { dateText, dateTimeText, type PhotoModelText, usePhotoModelText } from './photoModelText';

/**
 * Why a run ended (or its last round failed), as a sentence: the reason's own, else the neutral one. The code itself never
 * reaches the vendor (OC-00 rule 12 as the owner applies it to this page).
 */
export function runReasonText(text: PhotoModelText, reason: string | null): string | null {
  if (!reason) return null;
  return text(`run.reason.${reason}`) ?? text('run.reason.unknown');
}

/**
 * Review of f25b24c6 (M1): the reasons that say what became of an ACCEPTED model (`vendor-projection.ts`), not that a
 * round failed: no "the last attempt did not finish" before them. MODEL_APPROVED is stored when the run ends with its
 * approved model (status EXPIRED); the others are derived for an idle run whose accepted model was turned down or could
 * not be processed (status READY again). OC-00 rule 23 (a): a turned-down model names its cause (our team, the automatic
 * file checks, the photos or a consent no longer valid), each with its own sentence; MODEL_TURNED_DOWN is the API's word
 * when the cause cannot be told.
 */
export const MODEL_OUTCOME_REASONS: readonly string[] = [
  'MODEL_APPROVED', 'MODEL_TURNED_DOWN', 'MODEL_NOT_PROCESSED',
  'MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE',
];

/**
 * What the page knows of the photo set, from its own read: `live` (the product has a live set), `gone` (the read answered:
 * none), `unknown` (no answer yet, or it failed). The reason says who turned a model down; what the vendor can do next
 * depends on the set: with the set gone (withdrawn, expired) the run ends soon (`DUE_RUN`).
 */
export type RunPhotos = 'live' | 'gone' | 'unknown';

function ModelOutcome({ run, photos }: { run: PhotoModelRun; photos: RunPhotos }) {
  const text = usePhotoModelText();
  const reason = runReasonText(text, run.reason);
  // Only an idle run can be gone on with; an ended one says only what happened.
  const next = run.reason !== 'MODEL_APPROVED' && run.canCancel && photos !== 'unknown' ? text(photos === 'live' ? 'run.modelNext.live' : 'run.modelNext.gone') : null;
  return (
    <div data-testid="photo-model-outcome" data-reason={run.reason ?? undefined} className="space-y-1">
      {reason && <p className="text-sm text-ink-900">{reason}</p>}
      {next && <p className="text-sm text-ink-900">{next}</p>}
    </div>
  );
}

function RunStatus({ run, photos }: { run: PhotoModelRun; photos: RunPhotos }) {
  const { i18n } = useTranslation();
  const text = usePhotoModelText();
  const reason = runReasonText(text, run.reason);
  const outcome = run.reason !== null && MODEL_OUTCOME_REASONS.includes(run.reason);
  switch (run.status) {
    case 'WORKING':
      return (
        <div role="status" data-testid="photo-model-working" className="space-y-1">
          <p className="text-sm font-semibold text-ink-950">{text('run.working')}</p>
          {/* The step in the vendor's words; a step this build does not know shows the line above alone. */}
          {run.step && <p data-run-step={run.step} className="text-sm text-ink-900">{text(`run.step.${run.step}`)}</p>}
          <p className="text-xs text-ink-500">{text('run.workingNote')}</p>
        </div>
      );
    case 'WAITING_BUDGET': {
      // A date, never an amount and never a reason (OC-00 rule 12).
      const date = dateTimeText(i18n.language, run.resumeAt);
      return (
        <p role="status" data-testid="photo-model-waiting" className="text-sm text-ink-950">
          {date ? text('run.WAITING_BUDGET_at', { date }) : text('run.WAITING_BUDGET')}
        </p>
      );
    }
    case 'WAITING_ANSWER':
      return <p role="status" className="text-sm text-ink-950">{text('run.WAITING_ANSWER')}</p>;
    case 'READY':
    case 'ACCEPTED':
      return (
        <div className="space-y-1">
          <p className="text-sm font-semibold text-ink-950">{text(`run.${run.status}`)}</p>
          {/* Part 10: the accepted model is with our team; what that stops, and what happens to the photos. */}
          {run.inReview && <p role="status" data-testid="photo-model-in-review" className="text-sm text-ink-900">{text('run.inReview')}</p>}
          {/* What became of the accepted model; else a later round failed while this version stands. */}
          {outcome ? <ModelOutcome run={run} photos={photos} /> : reason && <p className="text-sm text-ink-900">{text('run.lastRoundFailed')} {reason}</p>}
        </div>
      );
    default:
      return (
        <div role={run.reason === 'MODEL_APPROVED' ? 'status' : 'alert'} data-testid="photo-model-ended" data-run-status={run.status} className="space-y-1">
          {/* An approved model ends the run: "the run expired" would not be what happened. */}
          <p className="text-sm font-semibold text-ink-950">{text(run.reason === 'MODEL_APPROVED' ? 'run.APPROVED' : `run.${run.status}`)}</p>
          {outcome ? <ModelOutcome run={run} photos={photos} /> : reason && <p className="text-sm text-ink-900">{reason}</p>}
        </div>
      );
  }
}

/**
 * OC-10a part 11: "Modelimi oluştur" and the run it starts, in the vendor's terms (spec D1, D10; OC-00 rules 12 and
 * 19). Nothing starts by itself: the button is the start (owner answer 1), and while something is missing it is
 * disabled and the reasons are listed. A live run shows where it is, when its files are deleted at the latest, and a
 * cancel that asks first; an ended run shows why, and the button is there again.
 */
export function PhotoModelRunCard({
  state,
  needs,
  starting,
  startError,
  onStart,
  cancelling,
  cancelError,
  onCancel,
  startWaiting = false,
  cancelWaiting = false,
  photos = 'unknown',
}: {
  /** What the page's own read of the photo set says (`RunPhotos`); `unknown` when the caller does not know. */
  photos?: RunPhotos;
  /** The last start or cancel was refused with a `Retry-After` that has not passed: its button waits. */
  startWaiting?: boolean;
  cancelWaiting?: boolean;
  state: PhotoModelState;
  /** Why a start is not possible yet, as sentences; empty when it is. */
  needs: readonly string[];
  starting: boolean;
  startError: string | null;
  onStart: () => void;
  cancelling: boolean;
  cancelError: string | null;
  onCancel: () => void;
}) {
  const { i18n } = useTranslation();
  const text = usePhotoModelText();
  const [confirming, setConfirming] = useState(false);
  // The question replaces the cancel button: when it closes, the focus goes back to that button (review minor).
  const opener = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) opener.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  const { run } = state;
  const title = text('run.title');
  const expires = run && !run.filesPurged && run.canCancel ? dateText(i18n.language, run.expiresAt) : null;
  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-run" data-run-status={run?.status ?? 'NONE'} className="space-y-4 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
      {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
      {run && <RunStatus run={run} photos={photos} />}
      {run?.filesPurged && <p className="text-sm text-ink-700">{text('run.purged')}</p>}
      {expires && <p data-testid="photo-model-expires" className="text-sm text-ink-700">{text('run.expires', { date: expires })}</p>}

      {/* The API may say canStart while an accepted model of the run is in review (coordinator, after the review of
          f25b24c6); a new run is not offered then. */}
      {state.canStart && !run?.inReview && (
        <div className="space-y-2" data-testid="photo-model-start">
          {!run && <p className="text-sm text-ink-700">{text('start.intro')}</p>}
          {needs.length > 0 && (
            <div className="text-sm text-ink-700">
              <p id="photo-model-needs">{text('start.blocked')}</p>
              <ul aria-labelledby="photo-model-needs" className="list-disc space-y-1 pl-5">
                {needs.map((need) => (
                  <li key={need}>{need}</li>
                ))}
              </ul>
            </div>
          )}
          {startError && <Alert tone="danger">{startError}</Alert>}
          <Button className="min-h-11" disabled={needs.length > 0 || startWaiting} loading={starting} onClick={onStart} aria-describedby={needs.length > 0 ? 'photo-model-needs' : undefined}>
            {text('start.button')}
          </Button>
        </div>
      )}

      {/* Part 10: the API refuses a cancel while the review lasts (409 PHOTO_MODEL_IN_REVIEW); it is not offered, and the line says why. */}
      {run?.canCancel && run.inReview && <p data-testid="cancel-in-review" className="text-sm text-ink-700">{text('run.cancelInReview')}</p>}
      {run?.canCancel && !run.inReview && (
        <div className="space-y-2">
          {cancelError && <Alert tone="danger">{cancelError}</Alert>}
          {confirming ? (
            <ConfirmBox
              testId="cancel-confirm"
              danger
              label={text('run.cancel')}
              message={text('run.cancelWarn')}
              confirm={text('run.cancelConfirm')}
              keep={text('run.cancelKeep')}
              onConfirm={() => {
                setConfirming(false);
                onCancel();
              }}
              onKeep={() => setConfirming(false)}
            />
          ) : (
            <Button ref={opener} variant="secondary" className="min-h-11" disabled={cancelWaiting} loading={cancelling} onClick={() => setConfirming(true)}>
              {text('run.cancel')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
