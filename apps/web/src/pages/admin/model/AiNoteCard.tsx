import { CAPTURE_FLAW_CODES, CAPTURE_FLAW_SEVERITIES, CAPTURE_REVIEW_VIEWS, type CaptureFlawCode, type CaptureFlawSeverity, type CaptureReviewView } from '@keyif/scene-schema';
import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../../admin/components/AdminCard';
import { formatDateTime } from '../../../admin/format';
import type { AdminAiReview, AdminJudgementResult } from '../../../admin/products.api';
import { CaptureAdviceList } from '../../../components/capture/CaptureAdviceList';
import { useCaptureBandText } from '../../../components/capture/CaptureBandChip';
import { useCaptureText } from '../../../components/capture/captureText';

/** The id of the "decides nothing" sentence; the decision buttons point to it with `aria-describedby` (OC-09 D1). */
export const AI_NOTE_DISCLAIMER_ID = 'ai-note-disclaimer';

const STATUSES = ['PENDING', 'DONE', 'SKIPPED', 'FAILED'] as const;
const SKIP_REASONS = ['ASSET_DECIDED', 'NOT_REVIEWABLE', 'EVIDENCE_GONE', 'SUPERSEDED'] as const;
const PART_SCORES = ['layout', 'detail', 'materials'] as const;

const member = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;
const points = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

interface Flaw {
  code: CaptureFlawCode;
  view: CaptureReviewView;
  severity: CaptureFlawSeverity;
}

/** The flaws this build knows, in the order sent. An unknown code, view or severity leaves the entry out (rule 19). */
function flawsOf(value: unknown): Flaw[] {
  const flaws: Flaw[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    const entry = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const code = member(CAPTURE_FLAW_CODES, entry.code);
    const view = member(CAPTURE_REVIEW_VIEWS, entry.view);
    const severity = member(CAPTURE_FLAW_SEVERITIES, entry.severity);
    if (code && view && severity) flaws.push({ code, view, severity });
  }
  return flaws;
}

/**
 * OC-09 D2 (W5a): the AI's note on a scan, for admins only. It opens with the sentence that the note decides nothing
 * (OC-00 rule 11) and holds no control that decides: no approve shortcut, nothing copied into the decision fields. The
 * score is a plain number; nothing here is coloured, ranked or hidden by it (rule 21).
 *
 * No polling and no re-judge in this part: "Refresh" refetches the detail.
 */
export function AiNoteCard({
  review,
  onRefresh,
  refreshing = false,
  onSelectView,
}: {
  /** `aiReview` of `GET admin/assets/:id`: absent, null or the newest row's state with the newest DONE result. */
  review: AdminAiReview | null | undefined;
  onRefresh: () => void;
  refreshing?: boolean;
  /** Selects a render in the page's viewer; with it a flaw's view is a button. */
  onSelectView?: (view: CaptureReviewView) => void;
}) {
  const { t } = useTranslation();
  const status = review ? member(STATUSES, review.status) : null;
  const result = review?.result ?? null;
  return (
    <AdminCard
      title={t('admin.models.ai.title')}
      actions={
        <button type="button" onClick={onRefresh} disabled={refreshing} aria-busy={refreshing || undefined} className="text-[13px] font-semibold text-ink-900 underline underline-offset-2 disabled:text-ink-500">
          {t('admin.models.ai.refresh')}
        </button>
      }
    >
      <p id={AI_NOTE_DISCLAIMER_ID} className="rounded-[10px] bg-ink-100 p-3 text-[13px] font-semibold text-ink-900">
        {t('admin.models.ai.disclaimer')}
      </p>
      <div className="mt-4 space-y-4 text-[13px] text-ink-700">
        {!review ? <p>{t('admin.models.ai.none')}</p> : status !== 'DONE' && <State review={review} status={status} />}
        {review && status === 'DONE' && !result && <p role="alert">{t('admin.models.ai.unreadable')}</p>}
        {result && (
          <Result result={result} olderThan={status === 'DONE' ? null : status ?? 'OTHER'} onSelectView={onSelectView} />
        )}
      </div>
    </AdminCard>
  );
}

/** The newest row when it is not a finished judgement: being judged, waiting, skipped, failed, or a status this build does not know. */
function State({ review, status }: { review: AdminAiReview; status: (typeof STATUSES)[number] | null }) {
  const { t } = useTranslation();
  if (status === 'PENDING') {
    if (review.waiting === 'BUDGET') {
      return (
        <p role="status">
          {review.nextAttemptAt ? t('admin.models.ai.waitingBudgetNext', { date: formatDateTime(review.nextAttemptAt) }) : t('admin.models.ai.waitingBudget')}
        </p>
      );
    }
    if (review.waiting === 'OFF') return <p role="status">{t('admin.models.ai.waitingOff')}</p>;
    return <p role="status">{t('admin.models.ai.pending', { date: formatDateTime(review.requestedAt) })}</p>;
  }
  if (status === 'SKIPPED') {
    const known = member(SKIP_REASONS, review.skipReason);
    // An unknown reason is printed as its code (admins only), never replaced by another sentence.
    const reason = known ? t(`admin.models.ai.skip.${known}`) : text(review.skipReason) ?? '—';
    return <p>{t('admin.models.ai.skipped', { reason })}</p>;
  }
  if (status === 'FAILED') {
    return (
      <div role="alert">
        <p className="font-semibold text-ink-950">{t('admin.models.ai.failed')}</p>
        <p>
          {t('admin.models.ai.failureCode')} <code className="break-all">{text(review.failureCode) ?? '—'}</code> · {t('admin.models.ai.attempts', { count: points(review.attempts) ?? 0 })}
        </p>
      </div>
    );
  }
  return (
    <p role="alert">
      {t('admin.models.ai.unknownStatus')} <code className="break-all">{String(review.status)}</code>
    </p>
  );
}

function Result({ result, olderThan, onSelectView }: {
  result: AdminJudgementResult;
  /** Set when the result is not the newest row's: a newer judgement waits, failed or was skipped. */
  olderThan: 'PENDING' | 'FAILED' | 'SKIPPED' | 'OTHER' | null;
  onSelectView?: (view: CaptureReviewView) => void;
}) {
  const { t } = useTranslation();
  const captureText = useCaptureText();
  const score = points(result.score);
  const flaws = flawsOf(result.flaws);
  // The band is the vendor's, in the vendor's words; this line names where it comes from (the score), since the same
  // chip shows a band from code checks elsewhere (OC-10a).
  const bandText = useCaptureBandText()(result.band);
  const viewText = (view: CaptureReviewView) => t('admin.models.ai.flawView', { view: captureText(`captureReview.view.${view}`) ?? view });
  const note = text(result.noteTr);
  const heading = 'mb-1.5 text-xs font-semibold text-ink-950';
  return (
    <div className="space-y-4">
      {olderThan !== null && (
        <p className="font-semibold text-ink-950">
          {t(`admin.models.ai.older.${olderThan}`, { date: formatDateTime(result.finishedAt) })}
        </p>
      )}
      <div>
        <h3 className={heading}>{t('admin.models.ai.score')}</h3>
        <p className="text-[22px] font-semibold text-ink-950" data-testid="ai-score">
          {score === null ? t('admin.models.ai.noScore') : t('admin.models.ai.outOf', { value: score })}
        </p>
        <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {PART_SCORES.map((part) => {
            const value = points(result[part]);
            return (
              <div key={part} className="flex gap-1.5">
                <dt>{t(`admin.models.ai.part.${part}`)}</dt>
                <dd className="font-semibold text-ink-950">{value === null ? '—' : t('admin.models.ai.outOf', { value })}</dd>
              </div>
            );
          })}
        </dl>
        <p className="mt-1.5 text-xs text-ink-500">{t('admin.models.ai.scoreHint')}</p>
      </div>
      <p data-testid="ai-vendor-sees">{bandText ? t('admin.models.ai.vendorSees', { band: bandText }) : t('admin.models.ai.vendorSeesAdviceOnly')}</p>
      <div>
        <h3 className={heading}>{t('admin.models.ai.flaws')}</h3>
        {flaws.length === 0 ? (
          <p>{t('admin.models.ai.noFlaws')}</p>
        ) : (
          <ul className="space-y-1.5">
            {flaws.map((flaw, index) => (
              <li key={`${flaw.code}:${flaw.view}:${index}`}>
                {t(`admin.models.ai.flaw.${flaw.code}`)} · {t(`admin.models.ai.severity.${flaw.severity}`)} ·{' '}
                {onSelectView ? (
                  <button type="button" onClick={() => onSelectView(flaw.view)} className="font-semibold text-ink-900 underline underline-offset-2">
                    {viewText(flaw.view)}
                  </button>
                ) : (
                  viewText(flaw.view)
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className={heading}>{t('admin.models.ai.advice')}</h3>
        <CaptureAdviceList advice={result.advice} emptyText={t('admin.models.ai.noAdvice')} />
      </div>
      <div>
        <h3 className={heading}>{t('admin.models.ai.note')}</h3>
        {/* Plain text: the note is the model's own Turkish and is never rendered as markup. */}
        {note ? <p lang="tr" className="whitespace-pre-wrap break-words">{note}</p> : <p>{t('admin.models.ai.noNote')}</p>}
      </div>
      <p className="break-words border-t border-ink-200 pt-3 text-xs text-ink-500">
        {t('admin.models.ai.footer', {
          model: text(result.model) ?? '—',
          promptVersion: text(result.promptVersion) ?? '—',
          trigger: result.trigger === 'ADMIN' ? t('admin.models.ai.trigger.ADMIN') : t('admin.models.ai.trigger.AUTO'),
          date: formatDateTime(result.finishedAt),
        })}
      </p>
    </div>
  );
}
