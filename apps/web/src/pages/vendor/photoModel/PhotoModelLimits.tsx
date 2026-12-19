import { Link } from 'react-router';
import type { PhotoModelLimits, PhotoModelRun } from '../../../vendor/photoModel.api';
import { type PhotoModelText, usePhotoModelText } from './photoModelText';

/**
 * Why no round can be sent now, as a sentence; null when one can (`limits.canCorrect`). A reached cap is said by its own
 * sentence (rounds or the allowance, never an amount); otherwise the run's state says why.
 */
export function cannotCorrectText(text: PhotoModelText, run: PhotoModelRun | null, limits: PhotoModelLimits | null): string | null {
  // Part 10: an accepted model in our team's review stops every round, whatever the caps say (the API's `canCorrect`
  // does not read the review; the routes answer 409 PHOTO_MODEL_IN_REVIEW).
  if (run?.inReview) return text('limits.cannot.IN_REVIEW') ?? text('limits.cannot.OTHER');
  if (limits?.canCorrect) return null;
  if (limits?.reached) return text(`limits.reached.${limits.reached}`) ?? text('limits.cannot.OTHER');
  const why = !run
    ? 'OTHER'
    : run.status === 'WORKING'
      ? 'WORKING'
      : run.status === 'WAITING_BUDGET' || run.status === 'WAITING_ANSWER'
        ? 'WAITING'
        : run.status === 'FAILED' || run.status === 'CANCELLED' || run.status === 'EXPIRED'
          ? 'ENDED'
          : run.filesPurged
            ? 'PURGED'
            : run.versions.length === 0
              ? 'NO_VERSION'
              : run.versions.every((version) => version.renders.length === 0)
                ? 'PURGED'
                : 'OTHER';
  return text(`limits.cannot.${why}`) ?? text('limits.cannot.OTHER');
}

/**
 * OC-10a part 13 (D11, OC-00 rule 12): the product's rounds in words and numbers, never money. When a cap is reached it
 * says which one (the rounds or the allowance) and what the vendor can do: accept a version that exists (the accept step
 * under the version shown) or ask our team.
 */
export function PhotoModelLimitsCard({ limits, run }: { limits: PhotoModelLimits; run: PhotoModelRun | null }) {
  const text = usePhotoModelText();
  const title = text('limits.title');
  const left = limits.roundsLeft;
  const options = limits.whenReached.flatMap((option) => {
    const sentence = text(`limits.option.${option}`);
    return sentence ? [{ option, sentence }] : [];
  });
  const reason = cannotCorrectText(text, run, limits);
  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-limits" data-reached={limits.reached ?? undefined} className="space-y-2 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
      {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
      {left !== null && <p data-testid="rounds-left" className="text-sm font-semibold text-ink-950">{left > 0 ? text('limits.roundsLeft', { count: left }) : text('limits.roundsNone')}</p>}
      <p className="text-xs text-ink-500">{text('limits.note')}</p>
      {limits.allowance === 'USED_UP' && limits.reached !== 'SPEND' && <p className="text-sm text-ink-900">{text('limits.allowanceUsedUp')}</p>}
      {limits.reached ? (
        <div role="status" className="space-y-1">
          <p className="text-sm font-semibold text-ink-950">{reason}</p>
          {options.length > 0 && (
            <>
              <p id="photo-model-cap-options" className="text-sm text-ink-900">{text('limits.options')}</p>
              <ul aria-labelledby="photo-model-cap-options" className="list-disc space-y-1 pl-5 text-sm text-ink-900">
                {options.map(({ option, sentence }) => (
                  <li key={option} data-cap-option={option}>
                    {sentence}
                    {/* "Ask our team" names a real way to reach it: the model request of the 3D support page. */}
                    {option === 'ASK_TEAM' && (
                      <Link to="/vendor/3d-support" className="ml-1 inline-flex min-h-11 items-center font-semibold text-emerald-700 underline">
                        {text('limits.askTeamLink')}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        reason && run && <p data-testid="cannot-correct" className="text-sm text-ink-900">{reason}</p>
      )}
    </section>
  );
}
