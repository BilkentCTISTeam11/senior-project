import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { StatCard } from '../../components/ui/StatCard';
import { cn } from '../../lib/cn';
import { Delta, Panel, oneDecimal } from '../../vendor/components/ReviewParts';
import { useReviewAnalytics, useReviewsOverview } from '../../vendor/reviews.api';

const RANGES = [30, 90, 365] as const;

/**
 * V23 Ürün Yorumu Analitiği [FR-REV-12]: rating trend by week, response performance against the previous period,
 * recurring topics (keyword summary of the review texts) and the rating of each product.
 */
export function VendorReviewAnalyticsPage() {
  const { t, i18n } = useTranslation();
  const [days, setDays] = useState<(typeof RANGES)[number]>(90);
  const [productId, setProductId] = useState('');
  const analytics = useReviewAnalytics(days, productId);
  const products = useReviewsOverview('all', '', '');
  const data = analytics.data;
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });
  const fmt = (value: number | null, suffix = '') =>
    value === null ? '—' : `${oneDecimal(value)}${suffix}`;
  const maxAvg = 5;
  const best = data?.productRatings[0];

  return (
    <section className="space-y-4">
      <div className="min-w-0">
        <Link to="/vendor/reviews" className="text-xs text-ink-500 hover:text-ink-950">
          ← {t('vendorReviews.title')}
        </Link>
        <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
          {t('vendorReviews.analytics.title')}
        </h1>
        <p className="text-sm text-ink-500">{t('vendorReviews.analytics.subtitle')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 rounded-[10px] border border-ink-200 bg-white px-3 py-2.5">
        {RANGES.map((value) => (
          <Chip
            key={value}
            active={days === value}
            onClick={() => setDays(value)}
            className="h-[26px] px-3 text-xs"
          >
            {t('vendorReviews.analytics.lastDays', { count: value })}
          </Chip>
        ))}
        <select
          value={productId}
          onChange={(event) => setProductId(event.target.value)}
          aria-label={t('vendorReviews.filter.product')}
          className="h-8 rounded-lg border border-ink-200 bg-white px-2 text-xs"
        >
          <option value="">{t('vendorReviews.filter.allProducts')}</option>
          {products.data?.topProducts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {data && (
          <span className="ml-auto text-xs font-medium text-ink-500">
            {day(data.range.from)} – {day(data.range.to)}
          </span>
        )}
      </div>

      {analytics.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void analytics.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={t('vendorReviews.metrics.average')}
          value={fmt(data?.metrics.average ?? null)}
          hint={
            data ? (
              <Delta
                value={data.metrics.averageDelta}
                unit={` ${t('vendorReviews.analytics.points')}`}
              />
            ) : undefined
          }
        />
        <StatCard
          label={t('vendorReviews.metrics.responseRate')}
          value={data?.metrics.responseRate == null ? '—' : `${data.metrics.responseRate}%`}
          hint={
            data ? (
              <Delta
                value={data.metrics.responseRateDelta}
                unit={` ${t('vendorReviews.analytics.points')}`}
              />
            ) : undefined
          }
        />
        <StatCard
          label={t('vendorReviews.analytics.responseTime')}
          value={
            data?.metrics.responseHours == null
              ? '—'
              : `${oneDecimal(data.metrics.responseHours)} ${t('vendorReviews.analytics.hours')}`
          }
          hint={
            data ? (
              <Delta
                value={data.metrics.responseHoursDelta}
                unit={` ${t('vendorReviews.analytics.hours')}`}
                goodWhenDown
              />
            ) : undefined
          }
        />
        <StatCard
          label={t('vendorReviews.analytics.positive')}
          value={data?.metrics.positiveShare == null ? '—' : `${data.metrics.positiveShare}%`}
          hint={
            data ? (
              <Delta
                value={data.metrics.positiveShareDelta}
                unit={` ${t('vendorReviews.analytics.points')}`}
              />
            ) : undefined
          }
        />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_480px]">
        <Panel
          title={t('vendorReviews.analytics.trend')}
          action={
            <span className="text-xs font-medium text-emerald-500">
              {t('vendorReviews.analytics.weekly')}
            </span>
          }
        >
          {analytics.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {data && data.metrics.total === 0 && (
            <p className="py-16 text-center text-sm text-ink-500">
              {t('vendorReviews.analytics.empty')}
            </p>
          )}
          {data && data.metrics.total > 0 && (
            <>
              <div
                className="flex h-[300px] items-end gap-2 overflow-x-auto rounded-lg bg-ink-50 px-4 pb-4 pt-10"
                role="img"
                aria-label={t('vendorReviews.analytics.trend')}
              >
                {data.trend.map((week, index) => (
                  <div
                    key={week.weekStart}
                    className="flex h-full min-w-8 flex-1 flex-col justify-end"
                    title={`${day(week.weekStart)} · ${week.average ?? '—'} (${week.count})`}
                  >
                    {week.average !== null && (
                      <span className="mb-1 text-center text-[10px] font-semibold text-ink-500">
                        {oneDecimal(week.average)}
                      </span>
                    )}
                    <div
                      className={cn(
                        'rounded-md',
                        index === data.trend.length - 1 ? 'bg-emerald-500' : 'bg-emerald-100',
                      )}
                      style={{
                        height: week.average === null ? 4 : `${(week.average / maxAvg) * 100}%`,
                      }}
                    />
                  </div>
                ))}
              </div>
              <div className="mt-2 flex justify-between text-xs font-medium text-ink-500">
                <span>{day(data.trend[0]!.weekStart)}</span>
                <span>{day(data.range.to)}</span>
              </div>
            </>
          )}
        </Panel>

        <div className="space-y-4">
          <Panel
            title={t('vendorReviews.analytics.themes')}
            action={
              <span className="text-xs font-medium text-emerald-500">
                {t('vendorReviews.analytics.auto')}
              </span>
            }
          >
            {data && data.themes.length === 0 && (
              <p className="text-sm text-ink-500">{t('vendorReviews.analytics.noThemes')}</p>
            )}
            <ul className="divide-y divide-ink-100 text-sm">
              {data?.themes.map((theme) => (
                <li key={theme.key} className="flex items-center justify-between py-2.5">
                  <span className="text-ink-500">
                    {t(`vendorReviews.analytics.theme.${theme.key}`)}
                  </span>
                  <span className="font-semibold text-ink-950">
                    {theme.positive > 0 &&
                      t('vendorReviews.analytics.positiveCount', { count: theme.positive })}
                    {theme.positive > 0 && theme.negative > 0 && ' · '}
                    {theme.negative > 0 &&
                      t('vendorReviews.analytics.negativeCount', { count: theme.negative })}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={t('vendorReviews.analytics.productRatings')}>
            {data && data.productRatings.length === 0 && (
              <p className="text-sm text-ink-500">{t('vendorReviews.analytics.empty')}</p>
            )}
            <ul className="divide-y divide-ink-100 text-sm">
              {data?.productRatings.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2.5">
                  <span className="text-ink-500">{p.name}</span>
                  <span className="font-semibold text-ink-950">
                    {oneDecimal(p.average)}{' '}
                    <span className="text-xs font-normal text-ink-500">({p.count})</span>
                  </span>
                </li>
              ))}
            </ul>
            {best && (
              <span className="mt-3 inline-flex h-[26px] items-center rounded-full bg-emerald-100 px-3 text-xs font-medium text-emerald-500">
                {t('vendorReviews.analytics.best', { name: best.name })}
              </span>
            )}
          </Panel>
        </div>
      </div>
    </section>
  );
}
