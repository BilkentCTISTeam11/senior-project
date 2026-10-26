import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/StatCard';
import { type AnalyticsDays, usePerformance } from '../../vendor/analytics.api';
import {
  AnalyticsFilters,
  FunnelBars,
  TrendLines,
  downloadCsv,
} from '../../vendor/components/AnalyticsParts';
import { Delta, Panel, oneDecimal } from '../../vendor/components/ReviewParts';

/**
 * V28 Performans ve Yerleştirme [FR-VND-04, FR-MAP-06]: how often products were placed into customers' rooms and how
 * many of those turned into inquiries, with the funnel down to inquiries the vendor has answered.
 */
export function VendorPerformancePage() {
  const { t, i18n } = useTranslation();
  const [days, setDays] = useState<AnalyticsDays>(30);
  const [productId, setProductId] = useState('');
  const query = usePerformance(days, productId);
  const data = query.data;
  const num = (value: number) => value.toLocaleString(i18n.language);
  const empty =
    data !== undefined &&
    data.funnel.every((step) => step.count === 0) &&
    data.metrics.openInquiries === 0;

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(
      'renoda-performans.csv',
      [
        t('vendorAnalytics.csv.date'),
        t('vendorAnalytics.series.views'),
        t('vendorAnalytics.series.placements'),
        t('vendorAnalytics.series.inquiries'),
      ],
      data.trend.map((p) => [p.start.slice(0, 10), p.views, p.placements, p.inquiries]),
    );
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <Link to="/vendor/analytics" className="text-xs text-ink-500 hover:text-ink-950">
            ← {t('vendorAnalytics.title')}
          </Link>
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorPerformance.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorPerformance.subtitle')}</p>
        </div>
        <Button size="sm" disabled={!data || empty} onClick={exportCsv}>
          {t('vendorPerformance.export')}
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
      {query.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {empty && <Alert tone="info">{t('vendorAnalytics.empty')}</Alert>}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={t('vendorAnalytics.metric.views')}
          value={data ? num(data.metrics.views.value) : '–'}
          hint={data && <Delta value={data.metrics.views.delta} unit="%" />}
        />
        <StatCard
          className="bg-emerald-100/50"
          label={t('vendorPerformance.placements')}
          value={data ? num(data.metrics.placements.value) : '–'}
          hint={data && <Delta value={data.metrics.placements.delta} unit="%" />}
        />
        <StatCard
          label={t('vendorPerformance.openInquiries')}
          value={data ? num(data.metrics.openInquiries) : '–'}
          hint={
            data && (
              <Link to="/vendor/inquiries" className="font-medium text-emerald-600 hover:underline">
                {t('vendorPerformance.toInquiries')}
              </Link>
            )
          }
        />
        <StatCard
          label={t('vendorPerformance.rating')}
          value={data?.metrics.rating.value == null ? '–' : oneDecimal(data.metrics.rating.value)}
          hint={data && <Delta value={data.metrics.rating.delta} />}
        />
      </div>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_480px]">
        <Panel title={t('vendorPerformance.trend')}>
          {data && <TrendLines points={data.trend} series={['views', 'placements', 'inquiries']} />}
        </Panel>
        <Panel title={t('vendorAnalytics.funnel')}>
          {data && (
            <FunnelBars
              steps={data.funnel.map((step) => ({
                key: step.key,
                label: t(`vendorPerformance.funnelStep.${step.key}`),
                count: step.count,
              }))}
            />
          )}
        </Panel>
      </div>

      <Panel title={t('vendorPerformance.topPlaced')}>
        {data && data.topPlaced.length === 0 && (
          <p className="text-sm text-ink-500">{t('vendorPerformance.noPlaced')}</p>
        )}
        <table className="w-full text-sm" data-testid="top-placed">
          <tbody className="divide-y divide-ink-100">
            {data?.topPlaced.map((p) => (
              <tr key={p.id}>
                <td className="py-3 pr-4 font-medium text-ink-950">
                  <Link to={`/vendor/products/${p.id}`} className="hover:underline">
                    {p.name}
                  </Link>
                </td>
                <td className="py-3 pr-4 text-ink-700">
                  {t('vendorPerformance.placementsCount', { value: num(p.placements) })}
                </td>
                <td className="py-3 text-ink-700">
                  {t('vendorPerformance.inquiriesCount', { value: num(p.inquiries) })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </section>
  );
}
