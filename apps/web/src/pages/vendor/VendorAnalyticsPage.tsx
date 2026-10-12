import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { StatCard } from '../../components/ui/StatCard';
import { type AnalyticsDays, useAnalytics } from '../../vendor/analytics.api';
import {
  AnalyticsFilters,
  FunnelBars,
  type Series,
  TrendBars,
  downloadCsv,
} from '../../vendor/components/AnalyticsParts';
import { Delta, Panel, oneDecimal } from '../../vendor/components/ReviewParts';

const SERIES: Series[] = ['views', 'favourites', 'placements', 'inquiries'];

/**
 * V16 Analitik Genel Bakış [FR-VND-04]: views, favourites, room placements and inquiries for the vendor's own
 * products, with the change against the previous period, a trend, the most viewed products and the conversion funnel.
 */
export function VendorAnalyticsPage() {
  const { t, i18n } = useTranslation();
  const [days, setDays] = useState<AnalyticsDays>(30);
  const [productId, setProductId] = useState('');
  const [series, setSeries] = useState<Series>('views');
  const [bucket, setBucket] = useState<'day' | 'week'>('day');
  const query = useAnalytics(days, productId, bucket);
  const data = query.data;
  const num = (value: number) => value.toLocaleString(i18n.language);
  const empty = data !== undefined && data.funnel.every((step) => step.count === 0);

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(
      'renoda-analitik.csv',
      [t('vendorAnalytics.csv.date'), ...SERIES.map((s) => t(`vendorAnalytics.series.${s}`))],
      data.trend.map((p) => [
        p.start.slice(0, 10),
        p.views,
        p.favourites,
        p.placements,
        p.inquiries,
      ]),
    );
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorAnalytics.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorAnalytics.subtitle')}</p>
        </div>
        <Link
          to="/vendor/analytics/performance"
          className="inline-flex h-[38px] items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100"
        >
          {t('vendorAnalytics.toPerformance')}
        </Link>
        <Button size="sm" disabled={!data || empty} onClick={exportCsv}>
          {t('vendorAnalytics.export')}
        </Button>
      </div>

      <AnalyticsFilters
        days={days}
        onDays={setDays}
        productId={productId}
        onProduct={setProductId}
        products={data?.products ?? []}
        range={data?.range}
      />

      {query.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={t('vendorAnalytics.metric.views')}
          value={data ? num(data.metrics.views.value) : '–'}
          hint={data && <Delta value={data.metrics.views.delta} unit="%" />}
        />
        <StatCard
          label={t('vendorAnalytics.metric.inquiries')}
          value={data ? num(data.metrics.inquiries.value) : '–'}
          hint={data && <Delta value={data.metrics.inquiries.delta} unit="%" />}
        />
        <StatCard
          label={t('vendorAnalytics.metric.conversion')}
          value={
            data?.metrics.conversion.value == null
              ? '–'
              : `%${oneDecimal(data.metrics.conversion.value)}`
          }
          hint={
            data && (
              <Delta
                value={data.metrics.conversion.delta}
                unit={` ${t('vendorAnalytics.points')}`}
              />
            )
          }
        />
        <StatCard
          label={t('vendorAnalytics.metric.favourites')}
          value={data ? num(data.metrics.favourites.value) : '–'}
          hint={data && <Delta value={data.metrics.favourites.delta} unit="%" />}
        />
      </div>

      {query.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {empty && <Alert tone="info">{t('vendorAnalytics.empty')}</Alert>}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_480px]">
        <Panel
          title={t('vendorAnalytics.trend')}
          action={
            <div className="flex gap-1.5">
              {(['day', 'week'] as const).map((value) => (
                <Chip
                  key={value}
                  active={bucket === value}
                  onClick={() => setBucket(value)}
                  className="h-[26px] px-3 text-xs"
                >
                  {t(`vendorAnalytics.bucket.${value}`)}
                </Chip>
              ))}
            </div>
          }
        >
          <div className="mb-3 flex flex-wrap gap-1.5">
            {SERIES.map((value) => (
              <Chip
                key={value}
                active={series === value}
                onClick={() => setSeries(value)}
                className="h-[26px] px-3 text-xs"
              >
                {t(`vendorAnalytics.series.${value}`)}
              </Chip>
            ))}
          </div>
          {data && <TrendBars points={data.trend} series={series} />}
        </Panel>

        <div className="space-y-4">
          <Panel
            title={t('vendorAnalytics.topViewed')}
            action={
              <span className="text-xs font-medium text-emerald-600">
                {t('vendorAnalytics.series.views')}
              </span>
            }
          >
            {data && data.topProducts.length === 0 && (
              <p className="text-sm text-ink-500">{t('vendorAnalytics.noProducts')}</p>
            )}
            <ul className="divide-y divide-ink-100 text-sm" data-testid="top-products">
              {data?.topProducts.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-3">
                  <Link
                    to={`/vendor/products/${p.id}`}
                    className="truncate font-medium text-ink-950 hover:underline"
                  >
                    {p.name}
                  </Link>
                  <span className="shrink-0 font-semibold text-ink-700">{num(p.views)}</span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={t('vendorAnalytics.funnel')}>
            {data && (
              <FunnelBars
                steps={data.funnel.map((step) => ({
                  key: step.key,
                  label: t(`vendorAnalytics.funnelStep.${step.key}`),
                  count: step.count,
                }))}
              />
            )}
          </Panel>
        </div>
      </div>
    </section>
  );
}
