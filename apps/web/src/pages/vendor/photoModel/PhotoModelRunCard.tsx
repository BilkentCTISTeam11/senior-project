import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { type PhotoModelRun, type PhotoModelState } from '../../../vendor/photoModel.api';
import { dateText, dateTimeText, type PhotoModelText, usePhotoModelText } from './photoModelText';

/** Why a run ended (or its last round failed), as a sentence: the reason's own, else the neutral one with the code. */
export function runReasonText(text: PhotoModelText, reason: string | null): string | null {
  if (!reason) return null;
  return text(`run.reason.${reason}`) ?? text('run.reason.unknown', { code: reason });
}

function RunStatus({ run }: { run: PhotoModelRun }) {
  const { i18n } = useTranslation();
  const text = usePhotoModelText();
  const reason = runReasonText(text, run.reason);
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
          {/* A later round failed while this version stands. */}
          {reason && <p className="text-sm text-ink-900">{text('run.lastRoundFailed')} {reason}</p>}
        </div>
      );
    default:
      return (
        <div role="alert" data-testid="photo-model-ended" data-run-status={run.status} className="space-y-1">
          <p className="text-sm font-semibold text-ink-950">{text(`run.${run.status}`)}</p>
          {reason && <p className="text-sm text-ink-900">{reason}</p>}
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
}: {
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
  const { run } = state;
  const title = text('run.title');
  const expires = run && !run.filesPurged && run.canCancel ? dateText(i18n.language, run.expiresAt) : null;
  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-run" data-run-status={run?.status ?? 'NONE'} className="space-y-4 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
      {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
      {run && <RunStatus run={run} />}
      {run?.filesPurged && <p className="text-sm text-ink-700">{text('run.purged')}</p>}
      {expires && <p data-testid="photo-model-expires" className="text-sm text-ink-700">{text('run.expires', { date: expires })}</p>}

      {state.canStart && (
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

      {run?.canCancel && (
        <div className="space-y-2">
          {cancelError && <Alert tone="danger">{cancelError}</Alert>}
          {confirming ? (
            <div role="alertdialog" aria-label={text('run.cancel') ?? undefined} data-testid="cancel-confirm" className="space-y-3 rounded-[10px] border border-ink-950 p-3">
              <p className="text-sm text-ink-950">{text('run.cancelWarn')}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <Button
                  variant="danger"
                  className="min-h-11"
                  onClick={() => {
                    setConfirming(false);
                    onCancel();
                  }}
                >
                  {text('run.cancelConfirm')}
                </Button>
                <Button variant="secondary" className="min-h-11" onClick={() => setConfirming(false)}>
                  {text('run.cancelKeep')}
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="secondary" className="min-h-11" disabled={cancelWaiting} loading={cancelling} onClick={() => setConfirming(true)}>
              {text('run.cancel')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
