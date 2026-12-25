import { Flag, Star } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { usePrincipal } from '../../auth/auth.store';
import {
  type OwnReview,
  type PublicReview,
  type ReviewKind,
  useOwnReview,
  usePublicReviews,
  useReportReview,
  useSaveReview,
} from '../../catalog/reviews.api';
import { cn } from '../../lib/cn';
import { toErrorText } from '../../lib/errorText';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { TextArea } from '../ui/Field';
import { showToast } from '../ui/Toast';

const formatDay = (iso: string, locale: string) =>
  new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });

function Stars({ value, className }: { value: number; className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn('inline-flex text-amber-500', className)}
      role="img"
      aria-label={t('reviews.stars', { count: value })}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={cn('size-4', n <= value ? 'fill-current' : 'text-ink-300')}
          aria-hidden
        />
      ))}
    </span>
  );
}

function StarInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { t } = useTranslation();
  return (
    <div role="radiogroup" aria-label={t('reviews.form.rating')} className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={t('reviews.stars', { count: n })}
          onClick={() => onChange(n)}
          className="rounded p-0.5 text-amber-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
        >
          <Star
            className={cn('size-7', n <= value ? 'fill-current' : 'text-ink-300')}
            aria-hidden
          />
        </button>
      ))}
    </div>
  );
}

/**
 * FR-REV: published reviews of a product or a store, with the signed-in customer's own review (write, edit,
 * delete) and a report link on everyone else's. `refId` is the product id or the store slug.
 */
export function ReviewsSection({
  kind,
  refId,
  average,
  count,
}: {
  kind: ReviewKind;
  refId: string;
  average: number;
  count: number;
}) {
  const { t, i18n } = useTranslation();
  const principal = usePrincipal();
  const location = useLocation();
  const reviews = usePublicReviews(kind, refId);
  const own = useOwnReview(kind, refId);
  const customer = principal?.role === 'END_USER';

  return (
    <section className="mt-10 space-y-4" aria-labelledby={`reviews-${kind}`}>
      <div className="flex flex-wrap items-center gap-3">
        {/* tabIndex and the scroll margin: the product page's rating link jumps here, below its two headers. */}
        <h2
          id={`reviews-${kind}`}
          tabIndex={-1}
          className="scroll-mt-32 rounded font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 md:scroll-mt-36"
        >
          {t(`reviews.title.${kind}`)}
        </h2>
        {count > 0 && (
          <span
            className="inline-flex items-center gap-2 text-sm text-ink-700"
            data-testid="reviews-average"
          >
            <Stars value={Math.round(average)} />
            {average.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ·{' '}
            {t('reviews.count', { count })}
          </span>
        )}
      </div>

      {customer ? (
        own.isSuccess && <OwnReviewCard kind={kind} refId={refId} review={own.data} />
      ) : !principal ? (
        <p className="text-sm text-ink-700">
          <Link
            to="/login"
            state={{ returnTo: location.pathname }}
            className="text-emerald-600 hover:underline"
          >
            {t('reviews.signIn')}
          </Link>
        </p>
      ) : null}

      {reviews.isPending ? (
        <p className="text-sm text-ink-500">{t('common.loading')}</p>
      ) : reviews.isError ? (
        <p className="text-sm text-danger-600">{t('common.error')}</p>
      ) : reviews.data.length === 0 ? (
        <p className="text-sm text-ink-500">{t(`reviews.empty.${kind}`)}</p>
      ) : (
        <ul
          className="divide-y divide-ink-200 rounded-xl border border-ink-200"
          data-testid="reviews-list"
        >
          {reviews.data.map((r) => (
            <ReviewItem
              key={r.id}
              kind={kind}
              review={r}
              locale={i18n.language}
              canReport={customer && r.id !== own.data?.id}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ReviewItem({
  kind,
  review,
  locale,
  canReport,
}: {
  kind: ReviewKind;
  review: PublicReview;
  locale: string;
  canReport: boolean;
}) {
  const { t } = useTranslation();
  const [reporting, setReporting] = useState(false);
  return (
    <li className="space-y-2 p-4" data-testid="review-item">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Stars value={review.rating} />
        <span className="font-medium text-ink-950">{review.author}</span>
        <span className="text-ink-500">
          {formatDay(review.createdAt, locale)}
          {review.editedAt && ` · ${t('reviews.edited')}`}
        </span>
        {canReport && !reporting && (
          <button
            type="button"
            onClick={() => setReporting(true)}
            className="ml-auto inline-flex items-center gap-1 text-xs text-ink-500 hover:text-danger-600"
          >
            <Flag className="size-3.5" aria-hidden /> {t('reviews.report.open')}
          </button>
        )}
      </div>
      <p className="whitespace-pre-line text-sm text-ink-700">{review.body}</p>
      {review.reply && (
        <div className="rounded-lg bg-ink-50 p-3 text-sm">
          <p className="text-xs font-semibold text-ink-500">{t('reviews.reply')}</p>
          <p className="mt-1 text-ink-950">{review.reply.body}</p>
        </div>
      )}
      {reporting && <ReportForm kind={kind} id={review.id} onDone={() => setReporting(false)} />}
    </li>
  );
}

function ReportForm({ kind, id, onDone }: { kind: ReviewKind; id: string; onDone: () => void }) {
  const { t } = useTranslation();
  const report = useReportReview(kind);
  const [reason, setReason] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    report.mutate(
      { id, reason: reason.trim() },
      {
        onSuccess: () => {
          showToast(t('reviews.report.sent'));
          onDone();
        },
      },
    );
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-ink-200 p-3">
      <TextArea
        label={t('reviews.report.reason')}
        hint={t('reviews.report.hint')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        minLength={5}
        maxLength={500}
        required
        error={report.isError ? toErrorText(t, report.error, 'reviews') : undefined}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="danger"
          type="submit"
          loading={report.isPending}
          disabled={reason.trim().length < 5}
        >
          {t('reviews.report.send')}
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function OwnReviewCard({
  kind,
  refId,
  review,
}: {
  kind: ReviewKind;
  refId: string;
  review: OwnReview | null;
}) {
  const { t, i18n } = useTranslation();
  const { save, remove } = useSaveReview(kind, refId);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rating, setRating] = useState(review?.rating ?? 0);
  const [body, setBody] = useState(review?.body ?? '');

  const open = () => {
    setRating(review?.rating ?? 0);
    setBody(review?.body ?? '');
    save.reset();
    setEditing(true);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      { input: { rating, body: body.trim() }, existing: review !== null },
      {
        onSuccess: () => {
          setEditing(false);
          showToast(t(review ? 'reviews.form.updated' : 'reviews.form.created'));
        },
      },
    );
  };
  const deleteAction = (
    <div className="flex flex-wrap items-center gap-2">
      {confirmDelete ? (
        <>
          <span className="text-sm text-ink-700">{t('reviews.mine.confirmDelete')}</span>
          <Button
            size="sm"
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(undefined, { onSuccess: () => showToast(t('reviews.mine.deleted')) })
            }
          >
            {t('reviews.mine.delete')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
            {t('common.cancel')}
          </Button>
        </>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
          {t('reviews.mine.delete')}
        </Button>
      )}
      {remove.isError && (
        <span className="text-sm text-danger-600">{toErrorText(t, remove.error, 'reviews')}</span>
      )}
    </div>
  );

  if (editing) {
    return (
      <form
        onSubmit={submit}
        className="space-y-3 rounded-xl border border-ink-200 p-4"
        data-testid="review-form"
      >
        <p className="text-sm font-medium text-ink-700">{t('reviews.form.rating')}</p>
        <StarInput value={rating} onChange={setRating} />
        <TextArea
          label={t(`reviews.form.body.${kind}`)}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          minLength={3}
          maxLength={1500}
          required
        />
        {save.isError && <Alert tone="danger">{toErrorText(t, save.error, 'reviews')}</Alert>}
        <div className="flex gap-2">
          <Button
            size="sm"
            type="submit"
            loading={save.isPending}
            disabled={rating === 0 || body.trim().length < 3}
          >
            {t('reviews.form.save')}
          </Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    );
  }

  if (!review) {
    return (
      <Button size="sm" variant="secondary" onClick={open}>
        {t(`reviews.form.write.${kind}`)}
      </Button>
    );
  }

  return (
    <div
      className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4"
      data-testid="own-review"
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-ink-950">{t('reviews.mine.title')}</span>
        <Stars value={review.rating} />
        <span className="text-ink-500">
          {formatDay(review.createdAt, i18n.language)}
          {review.editedAt && ` · ${t('reviews.edited')}`}
        </span>
      </div>
      <p className="whitespace-pre-line text-sm text-ink-700">{review.body}</p>
      {review.status === 'PUBLISHED' ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={open}>
            {t('reviews.mine.edit')}
          </Button>
          {deleteAction}
        </div>
      ) : review.status === 'HIDDEN' ? (
        <>
          <Alert tone="warning">{t('reviews.mine.hidden')}</Alert>
          {deleteAction}
        </>
      ) : (
        <Alert tone="warning">{t('reviews.mine.removed')}</Alert>
      )}
    </div>
  );
}
