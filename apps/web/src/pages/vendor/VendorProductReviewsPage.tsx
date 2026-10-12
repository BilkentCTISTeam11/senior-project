import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { StatCard } from '../../components/ui/StatCard';
import {
  DistributionBars,
  Delta,
  Panel,
  ReplyBadge,
  Stars,
  oneDecimal,
} from '../../vendor/components/ReviewParts';
import { type ReviewFilter, useReviewsOverview } from '../../vendor/reviews.api';

const FILTERS: ReviewFilter[] = ['all', 'awaiting', 'five', 'low', 'reported'];
const csvCell = (value: string | number): string => `"${String(value).replace(/"/g, '""')}"`;

/**
 * V21 Ürün Yorumları · Genel Bakış [FR-REV-12]: every review of the vendor's products with its reply state,
 * filters by reply / stars / report and product, the rating split and the most reviewed products.
 */
export function VendorProductReviewsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const initial = params.get('filter') as ReviewFilter | null;
  const [filter, setFilter] = useState<ReviewFilter>(
    initial && FILTERS.includes(initial) ? initial : 'all',
  );
  const [productId, setProductId] = useState('');
  const [q, setQ] = useState('');
  const overview = useReviewsOverview(filter, productId, q);
  const all = useReviewsOverview('all', '', '');
  const data = overview.data;
  const base = all.data;
  const date = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

  const pickFilter = (value: ReviewFilter) => {
    setFilter(value);
    setParams(value === 'all' ? {} : { filter: value }, { replace: true });
  };

  const exportCsv = () => {
    if (!data) return;
    const header = ['customer', 'rating', 'product', 'date', 'review', 'reply'].map((k) =>
      t(`vendorReviews.export.${k}`),
    );
    const rows = data.items.map((i) => [
      i.customer.name,
      i.rating,
      i.product.name,
      date(i.createdAt),
      i.body,
      i.reply ? t(`vendorReviews.reply.${i.reply.status}`) : t('vendorReviews.badge.awaiting'),
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'renoda-yorumlar.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <Link to="/vendor/reviews" className="text-xs text-ink-500 hover:text-ink-950">
            ← {t('vendorReviews.title')}
          </Link>
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorReviews.products.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorReviews.products.subtitle')}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!data || data.items.length === 0}
          onClick={exportCsv}
        >
          {t('vendorReviews.products.export')}
        </Button>
        <Button size="sm" onClick={() => pickFilter('awaiting')}>
          {t('vendorReviews.awaitingOnly')}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={t('vendorReviews.metrics.average')}
          value={base?.metrics.average == null ? '–' : `${oneDecimal(base.metrics.average)} / 5`}
          hint={
            base ? (
              <>
                <Delta value={base.metrics.averageDelta} /> {t('vendorReviews.metrics.last30')}
              </>
            ) : undefined
          }
        />
        <StatCard
          label={t('vendorReviews.metrics.total')}
          value={base?.metrics.total ?? '–'}
          hint={t('vendorReviews.metrics.newCount', { count: base?.metrics.new30 ?? 0 })}
        />
        <StatCard
          label={t('vendorReviews.metrics.awaiting')}
          value={base?.metrics.awaiting ?? '–'}
          hint={t('vendorReviews.metrics.priorityAction')}
        />
        <StatCard
          label={t('vendorReviews.metrics.reported')}
          value={base?.metrics.reported ?? '–'}
          hint={t('vendorReviews.metrics.reportedHint')}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2.5 rounded-[10px] border border-ink-200 bg-white px-3 py-2.5">
        {FILTERS.map((value) => (
          <Chip
            key={value}
            active={filter === value}
            onClick={() => pickFilter(value)}
            className="h-[26px] px-3 text-xs"
          >
            {t(`vendorReviews.filter.${value}`)}
          </Chip>
        ))}
        <select
          value={productId}
          onChange={(event) => setProductId(event.target.value)}
          aria-label={t('vendorReviews.filter.product')}
          className="h-8 rounded-lg border border-ink-200 bg-white px-2 text-xs"
        >
          <option value="">{t('vendorReviews.filter.allProducts')}</option>
          {base?.topProducts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          type="search"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          aria-label={t('vendorReviews.filter.search')}
          placeholder={t('vendorReviews.filter.search')}
          className="h-8 w-56 rounded-lg border border-ink-200 bg-white px-3 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
        />
        <span className="ml-auto text-xs font-medium text-emerald-600">
          {t('vendorReviews.filter.newestFirst')}
        </span>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Panel
          title={t('vendorReviews.products.list')}
          action={
            <span className="text-xs font-medium text-emerald-600">
              {t('vendorReviews.products.count', { count: data?.items.length ?? 0 })}
            </span>
          }
        >
          {overview.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {overview.isError && (
            <div className="space-y-3" role="alert">
              <Alert tone="danger">{t('common.error')}</Alert>
              <Button variant="secondary" size="sm" onClick={() => void overview.refetch()}>
                {t('common.retry')}
              </Button>
            </div>
          )}
          {data && data.items.length === 0 && (
            <p className="py-10 text-center text-sm text-ink-500">
              {base?.metrics.total === 0 ? t('vendorReviews.empty') : t('vendorReviews.noMatch')}
            </p>
          )}
          <ul className="divide-y divide-ink-100">
            {data?.items.map((item) => (
              <li key={item.id} data-testid="vendor-review-row">
                <button
                  type="button"
                  onClick={() => navigate(`/vendor/reviews/${item.id}`)}
                  className="block w-full space-y-1.5 py-4 text-left hover:bg-ink-50"
                >
                  <span className="flex items-center justify-between gap-3">
                    <span className="flex flex-wrap items-center gap-x-2.5 text-sm">
                      <span className="font-semibold text-ink-950">{item.customer.name}</span>
                      <Stars rating={item.rating} />
                      <span className="text-xs font-medium text-ink-500">{item.product.name}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      {item.reported && (
                        <span className="inline-flex h-[26px] items-center rounded-full bg-danger-600/10 px-3 text-xs font-medium text-danger-600">
                          {t('vendorReviews.badge.reported')}
                        </span>
                      )}
                      <ReplyBadge item={item} />
                    </span>
                  </span>
                  <span className="block text-sm text-ink-700">{item.body}</span>
                  <span className="block text-xs font-medium text-ink-500">
                    {date(item.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        <div className="space-y-4">
          <Panel title={t('vendorReviews.distribution')}>
            {base ? <DistributionBars distribution={base.distribution} compact /> : null}
          </Panel>
          <Panel title={t('vendorReviews.products.top')}>
            <ul className="divide-y divide-ink-100 text-sm">
              {base?.topProducts.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2.5">
                  <span className="text-ink-500">{p.name}</span>
                  <span className="font-semibold text-ink-950">
                    {t('vendorReviews.products.reviews', { count: p.count })} ·{' '}
                    {oneDecimal(p.average)}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </section>
  );
}
