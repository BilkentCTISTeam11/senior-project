import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { StatCard } from '../../components/ui/StatCard';
import { cn } from '../../lib/cn';
import { openRowLink, rowLinkClass } from '../../lib/rowLink';
import {
  type InboxFilter,
  type InboxItem,
  type InquiryBadge,
  badgeOf,
  requestNumber,
  sourceOf,
  useInboxList,
} from '../../vendor/inbox.api';

const FILTERS: InboxFilter[] = ['all', 'awaiting', 'priority', 'routed', 'closed'];

export const badgeTone: Record<InquiryBadge, string> = {
  NEW: 'bg-emerald-100 text-emerald-600',
  AWAITING: 'bg-copper-100 text-copper-600',
  ROUTED: 'bg-ink-100 text-ink-700',
  CLOSED: 'bg-emerald-100 text-emerald-600',
  ANSWERED: 'bg-ink-100 text-ink-700',
};

const csvCell = (value: string | number): string => `"${String(value).replace(/"/g, '""')}"`;

/**
 * V12 Gelen Kutusu · Filtreli Inquiry'ler [FR-MSG-04]: today's numbers, a filterable table of every request and
 * a CSV export of what is on screen.
 */
export function VendorInquiriesPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [q, setQ] = useState('');
  const { overview, loadMore } = useInboxList(filter, q);
  const data = overview.data;
  const date = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

  const exportCsv = () => {
    if (!data) return;
    const header = ['no', 'customer', 'date', 'product', 'source', 'status'].map((k) =>
      t(`vendorInquiries.columns.${k}`),
    );
    const rows = data.items.map((item) => [
      `#${requestNumber(item.number)}`,
      item.customer.name,
      date(item.createdAt),
      item.product?.name ?? '',
      t(`vendorInquiries.source.${sourceOf(item)}`),
      t(`vendorInquiries.badge.${badgeOf(item)}`),
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'renoda-talepler.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[28px] font-bold leading-[41px] tracking-tight text-ink-950">
            {t('vendorInquiries.title')}
          </h1>
          <p className="text-[13px] text-ink-500">{t('vendorInquiries.subtitle')}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!data || data.items.length === 0}
          onClick={exportCsv}
        >
          {t('vendorInquiries.export')}
        </Button>
        <Button size="sm" onClick={() => navigate('/vendor/inbox')}>
          {t('vendorInquiries.openInbox')}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={t('vendorInquiries.metrics.today')}
          value={data?.metrics.today ?? '–'}
          hint={t('vendorInquiries.metrics.todayHint', { total: data?.metrics.total ?? 0 })}
        />
        <StatCard
          label={t('vendorInquiries.metrics.awaiting')}
          value={data?.metrics.awaiting ?? '–'}
          hint={t('vendorInquiries.metrics.awaitingHint', { count: data?.metrics.priority ?? 0 })}
        />
        <StatCard
          label={t('vendorInquiries.metrics.routed')}
          value={data?.metrics.routed ?? '–'}
          hint={t('vendorInquiries.metrics.routedHint')}
        />
        <StatCard
          label={t('vendorInquiries.metrics.priority')}
          value={data?.metrics.priority ?? '–'}
          hint={t('vendorInquiries.metrics.priorityHint')}
        />
      </div>

      <div className="rounded-xl border border-ink-200 bg-white p-[18px]">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-[15px] font-semibold text-ink-950">
            {t('vendorInquiries.table')}
          </h2>
          <input
            type="search"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            aria-label={t('vendorInbox.search')}
            placeholder={t('vendorInbox.search')}
            className="h-9 w-64 rounded-xl border border-ink-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
          />
        </div>
        <div className="mb-3 flex flex-wrap gap-2">
          {FILTERS.map((value) => (
            <Chip key={value} active={filter === value} onClick={() => setFilter(value)}>
              {t(`vendorInquiries.filter.${value}`)}
            </Chip>
          ))}
        </div>

        {overview.isPending && <p className="py-6 text-sm text-ink-500">{t('common.loading')}</p>}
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
            {data.metrics.total === 0 ? t('messages.emptyVendor') : t('vendorInbox.noMatch')}
          </p>
        )}
        {data && data.items.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead>
                <tr className="bg-ink-50 text-[11px] font-semibold text-ink-500">
                  {(['no', 'customer', 'date', 'product', 'source', 'status'] as const).map(
                    (key, index) => (
                      <th
                        key={key}
                        className={cn(
                          'py-2',
                          index === 0 && 'rounded-l-md pl-3',
                          index === 5 && 'rounded-r-md pr-3',
                        )}
                      >
                        {t(`vendorInquiries.columns.${key}`)}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <InquiryRow key={item.id} item={item} date={date(item.createdAt)} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.hasMore && (
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" size="sm" onClick={loadMore}>
              {t('vendorInbox.loadMore', { shown: data.items.length, total: data.total })}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function InquiryRow({ item, date }: { item: InboxItem; date: string }) {
  const { t } = useTranslation();
  const badge = badgeOf(item);
  return (
    <tr
      data-testid="vendor-inquiry-row"
      onClick={openRowLink}
      onAuxClick={openRowLink}
      className={cn('border-b border-ink-200 last:border-b-0 hover:bg-ink-50', rowLinkClass)}
    >
      <td className="py-3 pl-3 font-semibold text-ink-950">
        <Link to={`/vendor/inquiries/${item.id}`} className="hover:underline">
          #{requestNumber(item.number)}
        </Link>
      </td>
      <td className="py-3 text-ink-700">{item.customer.name}</td>
      <td className="py-3 text-ink-700">{date}</td>
      <td className="py-3 text-ink-700">{item.product?.name ?? '—'}</td>
      <td className="py-3 text-ink-700">{t(`vendorInquiries.source.${sourceOf(item)}`)}</td>
      <td className="py-3 pr-3">
        <span className="flex items-center gap-2">
          <span
            className={cn(
              'inline-flex h-[26px] items-center rounded-full px-3 text-[11px] font-semibold',
              badgeTone[badge],
            )}
          >
            {t(`vendorInquiries.badge.${badge}`)}
          </span>
          {item.priority && (
            <span className="inline-flex h-[26px] items-center rounded-full bg-danger-600/10 px-3 text-[11px] font-semibold text-danger-600">
              {t('vendorInbox.priority')}
            </span>
          )}
        </span>
      </td>
    </tr>
  );
}
