import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CaptureAdviceList, useCaptureAdvice } from '../../../components/capture/CaptureAdviceList';
import { CaptureBandChip, useCaptureBandText } from '../../../components/capture/CaptureBandChip';
import { AI_REVIEW_PENDING_BOUND_MS, vendorAiReviewOf } from '../../../vendor/aiReview';

const ageOf = (createdAt: string, now: number) => {
  const age = now - new Date(createdAt).getTime();
  return Number.isFinite(age) ? age : Number.POSITIVE_INFINITY;
};

/** True once the version is older than the bound within which its tips are expected. Mount it per version (a `key`). */
function usePastBound(createdAt: string): boolean {
  const [past, setPast] = useState(() => ageOf(createdAt, Date.now()) >= AI_REVIEW_PENDING_BOUND_MS);
  useEffect(() => {
    if (past) return;
    const left = AI_REVIEW_PENDING_BOUND_MS - ageOf(createdAt, Date.now());
    const timer = setTimeout(() => setPast(true), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [createdAt, past]);
  return past;
}

/**
 * OC-09 D6 (W3): what a vendor reads of the AI judge for one version: tips in the vendor's language and, when the
 * server sends one, the three-step band. Never a score, a flaw, the note, a limit or a model name (OC-00 rule 12): the
 * review is read through `vendorAiReviewOf`, which keeps `status`, `advice` and `band` and nothing else, and the
 * shared list and chip show only codes they know.
 *
 * The tips decide nothing (rule 11) and the card says so. No reason is ever given for a wait, and after the bound the
 * card promises nothing: it says only that the tips are not ready.
 */
export function AiAdviceCard({
  review,
  createdAt,
}: {
  /** `aiReview` of the version as it came over the wire. */
  review: unknown;
  /** The version's `createdAt`: how long "being prepared" is believed is the version's age, not the page's. */
  createdAt: string;
}) {
  const { t } = useTranslation();
  const parsed = vendorAiReviewOf(review);
  const past = usePastBound(createdAt);
  const entries = useCaptureAdvice(parsed?.status === 'DONE' ? parsed.advice : null);
  const band = useCaptureBandText()(parsed?.status === 'DONE' ? parsed.band : null);
  if (!parsed) return null;
  // "No tips" is said only when the server sent none. Tips this build has no text for are not "no tips": then the band
  // stands alone, and without a band there is nothing to show.
  const noneSent = parsed.status === 'DONE' && Array.isArray(parsed.advice) && parsed.advice.length === 0;
  if (parsed.status === 'DONE' && entries.length === 0 && !noneSent && !band) return null;
  return (
    <section aria-label={t('vendorModel.ai.title')} data-testid="ai-advice" className="mt-4 space-y-2.5 rounded-[10px] border border-ink-200 p-4 text-[13px] text-ink-700">
      <h3 className="text-sm font-semibold text-ink-950">{t('vendorModel.ai.title')}</h3>
      {parsed.status === 'PENDING' ? (
        past ? <p>{t('vendorModel.ai.notReady')}</p> : <p role="status">{t('vendorModel.ai.preparing')}</p>
      ) : (
        <>
          <CaptureBandChip band={parsed.band} />
          {entries.length > 0 ? <CaptureAdviceList advice={parsed.advice} /> : noneSent && <p>{t('vendorModel.ai.none')}</p>}
          {/* Whenever a tip or a band is shown: neither decides anything. OC-11 A: not for a scan the score gate holds, which
              our team does not review (the line would promise that it does). */}
          {(entries.length > 0 || band) && !parsed.held && <p className="text-xs text-ink-500">{t('vendorModel.ai.decides')}</p>}
        </>
      )}
    </section>
  );
}
