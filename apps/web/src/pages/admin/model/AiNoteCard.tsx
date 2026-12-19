import { CAPTURE_FLAW_CODES, CAPTURE_FLAW_SEVERITIES, CAPTURE_REVIEW_VIEWS, type CaptureFlawCode, type CaptureFlawSeverity, type CaptureReviewView } from '@keyif/scene-schema';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AdminCard } from '../../../admin/components/AdminCard';
import { formatDateTime } from '../../../admin/format';
import type { AdminAiReview, AdminAiReviewInfo, AdminJudgementResult } from '../../../admin/products.api';
import { CaptureAdviceList } from '../../../components/capture/CaptureAdviceList';
import { useCaptureBandText } from '../../../components/capture/CaptureBandChip';
import { useCaptureText } from '../../../components/capture/captureText';

/** The id of the "decides nothing" sentence; the decision buttons point to it with `aria-describedby` (OC-09 D1). */
export const AI_NOTE_DISCLAIMER_ID = 'ai-note-disclaimer';

const STATUSES = ['PENDING', 'DONE', 'SKIPPED', 'FAILED'] as const;
const SKIP_REASONS = ['ASSET_DECIDED', 'NOT_REVIEWABLE', 'EVIDENCE_GONE', 'SUPERSEDED'] as const;
const PART_SCORES = ['layout', 'detail', 'materials'] as const;
const TRIGGERS = ['AUTO', 'ADMIN', 'CONFIRM'] as const;
/** The reasons of `aiReviewInfo` this build has a sentence for (`judge-review-info.ts`). Any other is printed as its code. */
const INFO_REASONS = {
  EXPECTED: ['ENROLMENT', 'DAILY_CAP', 'VENDOR_BUDGET', 'REPAIR_CHILD', 'QUEUED', 'RETRY', 'HELD', 'BUDGET', 'OFF'],
  NONE: ['OFF', 'BUDGET', 'NOT_A_SCAN', 'PROCESSING', 'DECIDED', 'NO_RENDERS', 'NO_EVIDENCE', 'SUPERSEDED', 'NOT_REVIEWABLE', 'FAILED', 'SKIPPED'],
} as const;
/** With a PENDING row these are already said by the row's own line ("being judged", "waiting: budget", "waiting: off"). */
const SAID_BY_PENDING_ROW = ['QUEUED', 'BUDGET', 'OFF'];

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
  info,
  onRefresh,
  refreshing = false,
  onSelectView,
  extra,
  instead,
}: {
  /**
   * OC-10a part 10: the sentence said in place of `info`'s reason when the asset has its own (a model built from photos:
   * `photoModel.aiNote`, "no AI note for these models in this version", where `info` would read NOT_A_SCAN).
   */
  instead?: string | null;
  /** `aiReview` of `GET admin/assets/:id`: absent, null or the newest row's state with the newest DONE result. */
  review: AdminAiReview | null | undefined;
  /** `aiReviewInfo` of the same response: why there is no finished judgement, when the API says. */
  info?: AdminAiReviewInfo | null;
  onRefresh: () => void;
  refreshing?: boolean;
  /** Selects a render in the page's viewer; with it a flaw's view is a button. */
  onSelectView?: (view: CaptureReviewView) => void;
  /** Under the note: the page's "judge again" (W5b). Never a control that decides. */
  extra?: ReactNode;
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
        {/* A waiting row that will not run as things stand (PENDING with NONE) is not "being judged": the reason is said instead. */}
        {review && status !== 'DONE' && !(status === 'PENDING' && info?.state === 'NONE') && <State review={review} status={status} />}
        {(!review || status !== 'DONE') && (instead ? <p data-testid="ai-note-instead">{instead}</p> : <Why info={info} review={review ?? null} status={status} />)}
        {review && status === 'DONE' && !result && <p role="alert">{t('admin.models.ai.unreadable')}</p>}
        {result && (
          <Result result={result} olderThan={status === 'DONE' ? null : status ?? 'OTHER'} onSelectView={onSelectView} />
        )}
      </div>
      {extra}
    </AdminCard>
  );
}

/**
 * Why there is no finished judgement, when the API says (A1 `aiReviewInfo`): `EXPECTED` (one will come) or `NONE` (none
 * will, as things stand) with a reason, beside or instead of the newest row's own line.
 *
 * Without it the card says only "No AI note": never "yet" on its own (a team model never gets one). A reason this
 * build has no sentence for is printed as its code, never as another reason's sentence (rule 19). No row and no info
 * from an API without A1 is the plain "No AI note".
 */
function Why({ info, review, status }: { info: AdminAiReviewInfo | null | undefined; review: AdminAiReview | null; status: (typeof STATUSES)[number] | null }) {
  const { t, i18n } = useTranslation();
  if (!info) return review ? null : <p>{t('admin.models.ai.none')}</p>;
  const state = member(['EXPECTED', 'NONE'] as const, info.state);
  const known = state ? member<string>(INFO_REASONS[state], info.reason) : null;
  const reason = state && known ? t(`admin.models.ai.info.${state}.${known}`) : null;
  // The frame of the sentence: what the reason explains depends on whether a row exists and what it is.
  const frame = !review
    ? state === 'EXPECTED' ? 'expected' : 'none'
    : status === 'PENDING'
      ? state === 'NONE' ? 'rowNone' : state === 'EXPECTED' && !(known && SAID_BY_PENDING_ROW.includes(known)) ? 'rowWaits' : null
      : state === 'EXPECTED' ? 'rowExpected' : state === 'NONE' && known !== 'FAILED' && known !== 'SKIPPED' ? 'rowNoNew' : null;
  const sentence = frame === null ? null : reason ? t(`admin.models.ai.info.frame.${frame}`, { reason }) : frame === 'rowWaits' ? null : t(`admin.models.ai.info.frameUnknown.${frame}`);
  const gate = text(info.gate);
  // The row's own line already prints its failure code (FAILED), its skip reason (SKIPPED) and a budget wait's next attempt.
  // On a PENDING row the API's `skipReason` is the reason the runner will write, not a judgement that was skipped, and
  // its `failureCode` may be a deferral (a budget) without any attempt: only a row that waits for its retry has a last
  // attempt that failed.
  const failureCode = status === 'FAILED' || (status === 'PENDING' && known !== 'RETRY') ? null : text(info.failureCode);
  const skipReason = status === 'SKIPPED' || status === 'PENDING' ? null : text(info.skipReason);
  const nextAttempt = review?.waiting === 'BUDGET' && review.nextAttemptAt ? null : text(info.nextAttemptAt);
  const judged = text(info.judgedAssetId);
  const code = (label: string, value: string) => (
    <p>
      {label} <code className="break-all">{value}</code>
    </p>
  );
  return (
    <div className="space-y-1.5" role={state === 'EXPECTED' ? 'status' : undefined} data-testid="ai-why">
      {sentence && <p>{sentence}</p>}
      {!known && code(t('admin.models.ai.info.reasonCode'), [text(info.state), text(info.reason)].filter(Boolean).join(' / ') || '—')}
      {known === 'OFF' && gate && gate !== 'ON' && code(t('admin.models.ai.info.gate'), gate)}
      {failureCode && code(t('admin.models.ai.info.lastFailure'), failureCode)}
      {skipReason && (
        <p>{t('admin.models.ai.info.lastSkip', { reason: member(SKIP_REASONS, skipReason) ? t(`admin.models.ai.skip.${skipReason}`) : skipReason })}</p>
      )}
      {nextAttempt && <p>{t('admin.models.ai.info.nextAttempt', { date: formatDateTime(nextAttempt, i18n.language) })}</p>}
      {known === 'SUPERSEDED' && judged && (
        <p>
          <Link to={`/admin/products/models/${encodeURIComponent(judged)}`} className="font-semibold text-ink-900 underline underline-offset-2">
            {t('admin.models.ai.info.judgedInstead')}
          </Link>
        </p>
      )}
    </div>
  );
}

/** The newest row when it is not a finished judgement: being judged, waiting, skipped, failed, or a status this build does not know. */
function State({ review, status }: { review: AdminAiReview; status: (typeof STATUSES)[number] | null }) {
  const { t, i18n } = useTranslation();
  const when = (iso: string | null | undefined) => formatDateTime(iso, i18n.language);
  if (status === 'PENDING') {
    if (review.waiting === 'BUDGET') {
      return (
        <p role="status">
          {review.nextAttemptAt ? t('admin.models.ai.waitingBudgetNext', { date: when(review.nextAttemptAt) }) : t('admin.models.ai.waitingBudget')}
        </p>
      );
    }
    if (review.waiting === 'OFF') return <p role="status">{t('admin.models.ai.waitingOff')}</p>;
    return <p role="status">{t('admin.models.ai.pending', { date: when(review.requestedAt) })}</p>;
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
  const { t, i18n } = useTranslation();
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
          {t(`admin.models.ai.older.${olderThan}`, { date: formatDateTime(result.finishedAt, i18n.language) })}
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
          // A trigger this build does not know is printed as its code, never as "automatic".
          trigger: member(TRIGGERS, result.trigger) ? t(`admin.models.ai.trigger.${result.trigger}`) : text(result.trigger) ?? '—',
          date: formatDateTime(result.finishedAt, i18n.language),
        })}
      </p>
    </div>
  );
}
