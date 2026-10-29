import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { toErrorText } from '../../lib/errorText';
import {
  DistributionBars,
  Panel,
  ReplyBadge,
  ReplyComposer,
  Stars,
  oneDecimal,
} from '../../vendor/components/ReviewParts';
import {
  REPLY_MAX,
  type StoreReviewItem,
  useReplyToReview,
  useReportReview,
  useStoreOverview,
} from '../../vendor/reviews.api';

const FILTERS = ['all', 'awaiting', 'reported'] as const;

/**
 * V29 Mağaza Puanı ve Cevap [FR-REV-12]: the store rating with its distribution and sub-scores, the reviews,
 * and the single public reply whose moderation status the vendor can follow.
 */
export function VendorStoreRatingPage() {
  const { t, i18n } = useTranslation();
  const { canPublish } = useVendorAccess();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reportFor, setReportFor] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const overview = useStoreOverview(filter);
  const reply = useReplyToReview();
  const report = useReportReview();
  const data = overview.data;
  const selected = data?.items.find((item) => item.id === selectedId) ?? null;
  const fmt = (value: number | null) => (value === null ? '—' : oneDecimal(value));
  const errorText = (e: unknown) =>
    isApiError(e)
      ? toErrorText(t, e, 'vendorReviews')
      : t('common.error');

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <Link to="/vendor/reviews" className="text-xs text-ink-500 hover:text-ink-950">
            ← {t('vendorReviews.title')}
          </Link>
          <h1 className="text-[30px] font-bold leading-tight tracking-tight text-ink-950">
            {t('vendorReviews.store.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorReviews.store.subtitle')}</p>
        </div>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={t('vendorReviews.store.filter')}
        >
          {FILTERS.map((value) => (
            <Chip key={value} active={filter === value} onClick={() => setFilter(value)}>
              {t(`vendorReviews.store.filters.${value}`)}
            </Chip>
          ))}
        </div>
      </div>

      {overview.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void overview.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-[400px_minmax(0,1fr)_480px]">
        <section className="rounded-[14px] border border-ink-200 bg-white p-6">
          <p className="flex items-end gap-3">
            <span className="text-5xl font-bold text-ink-950">{fmt(data?.average ?? null)}</span>
            <span className="pb-1.5 text-base font-semibold text-ink-500">
              {t('vendorReviews.store.outOf')}
            </span>
          </p>
          <p className="mt-1 text-xs text-ink-500">
            {t('vendorReviews.store.count', { count: data?.total ?? 0 })}
          </p>
          <div className="mt-6">
            {data && <DistributionBars distribution={data.distribution} />}
          </div>
          <div className="mt-6 border-t border-ink-200 pt-5">
            <h2 className="mb-3 text-base font-semibold text-ink-950">
              {t('vendorReviews.store.subScores')}
            </h2>
            <dl className="divide-y divide-ink-200 text-[13px]">
              {(['communication', 'accuracy', 'responseSpeed'] as const).map((key, index) => (
                <div key={key} className="flex items-center justify-between py-3">
                  <dt className={index === 0 ? 'font-semibold text-ink-950' : 'text-ink-700'}>
                    {t(`vendorReviews.store.sub.${key}`)}
                  </dt>
                  <dd className={index === 0 ? 'font-semibold text-ink-950' : 'text-ink-700'}>
                    {fmt(data?.subScores[key] ?? null)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <Panel title={t('vendorReviews.store.reviews')}>
          {overview.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {data && data.items.length === 0 && (
            <p className="py-10 text-center text-sm text-ink-500">
              {t('vendorReviews.store.empty')}
            </p>
          )}
          <ul className="space-y-3">
            {data?.items.map((item) => (
              <StoreReviewCard
                key={item.id}
                item={item}
                active={item.id === selectedId}
                locale={i18n.language}
                disabled={!canPublish}
                reporting={report.isPending}
                onReply={() => setSelectedId(item.id)}
                onReport={() => setReportFor(item.id)}
              />
            ))}
          </ul>
          {reportFor && (
            <form
              className="mt-4 space-y-2 rounded-xl border border-ink-200 bg-ink-50 p-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (reason.trim().length >= 5)
                  report.mutate(
                    { id: reportFor, reason, store: true },
                    {
                      onSuccess: () => {
                        setReportFor(null);
                        setReason('');
                      },
                    },
                  );
              }}
            >
              <textarea
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                maxLength={500}
                aria-label={t('vendorReviews.detail.reason')}
                placeholder={t('vendorReviews.detail.reason')}
                className="w-full rounded-lg border border-ink-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={reason.trim().length < 5}
                  loading={report.isPending}
                >
                  {t('vendorReviews.detail.sendReport')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setReportFor(null)}
                >
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          )}
          {report.isError && (
            <p className="mt-2 text-xs text-danger-600">{errorText(report.error)}</p>
          )}
        </Panel>

        <Panel title={t('vendorReviews.store.publicReply')}>
          {!selected ? (
            <p className="text-sm text-ink-500">{t('vendorReviews.store.pickReview')}</p>
          ) : (
            <div className="space-y-3">
              <p className="text-xs font-semibold text-ink-500">
                {selected.customer.name} · <Stars rating={selected.rating} />
              </p>
              <ReplyComposer
                key={`${selected.id}-${selected.reply?.status ?? 'none'}`}
                customerName={selected.customer.name}
                reply={selected.reply}
                disabled={!canPublish}
                pending={reply.isPending}
                error={reply.isError ? errorText(reply.error) : null}
                max={REPLY_MAX}
                onSubmit={(body) => reply.mutate({ id: selected.id, body, store: true })}
              />
            </div>
          )}
        </Panel>
      </div>
    </section>
  );
}

function StoreReviewCard({
  item,
  active,
  locale,
  disabled,
  reporting,
  onReply,
  onReport,
}: {
  item: StoreReviewItem;
  active: boolean;
  locale: string;
  disabled: boolean;
  reporting: boolean;
  onReply: () => void;
  onReport: () => void;
}) {
  const { t } = useTranslation();
  return (
    <li
      data-testid="store-review"
      className={cn(
        'space-y-3 rounded-xl border p-4',
        active ? 'border-emerald-100 bg-emerald-100' : 'border-ink-200 bg-white',
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-[15px] font-semibold text-ink-950">
          {item.customer.name} · <Stars rating={item.rating} />
        </p>
        <span className="flex items-center gap-2">
          {item.placedInDesign && (
            <span className="text-xs font-semibold text-emerald-500">
              {t('vendorReviews.store.design')}
            </span>
          )}
          {item.reported && (
            <span className="text-xs font-semibold text-danger-600">
              {t('vendorReviews.badge.reported')}
            </span>
          )}
          <ReplyBadge
            item={{ reply: item.reply, awaitingReply: item.awaitingReply, priority: false }}
          />
        </span>
      </div>
      <p className="text-sm text-ink-700">{item.body}</p>
      <p className="text-xs text-ink-500">
        {new Date(item.createdAt).toLocaleDateString(locale, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })}
      </p>
      <div className="flex gap-2">
        <Button size="sm" disabled={disabled && item.awaitingReply} onClick={onReply}>
          {item.awaitingReply ? t('vendorReviews.store.reply') : t('vendorReviews.store.viewReply')}
        </Button>
        {!item.reported && (
          <Button variant="secondary" size="sm" disabled={disabled || reporting} onClick={onReport}>
            {t('vendorReviews.detail.report')}
          </Button>
        )}
      </div>
    </li>
  );
}
