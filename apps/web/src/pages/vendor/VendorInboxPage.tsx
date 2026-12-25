import { MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { VerifiedProfessionalBadge } from '../../professional/VerifiedProfessionalBadge';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { InquiryContextPanel } from '../../vendor/components/InquiryContextPanel';
import { VendorConversation } from '../../vendor/components/VendorConversation';
import {
  type InboxFilter,
  type InboxItem,
  requestNumber,
  useInboxList,
  useInquiryContext,
  useReadAll,
} from '../../vendor/inbox.api';
import { relativeTime } from '../messages/MessagesPage';
import { isApiError } from '../../api/client';
import { toErrorText } from '../../lib/errorText';

const FILTERS: Exclude<InboxFilter, 'routed' | 'priority'>[] = [
  'all',
  'unread',
  'awaiting',
  'closed',
];

/**
 * V08 Gelen Kutusu, V09 Konuşma and V24 Tasarım Ekli Inquiry [FR-VND-12, FR-MSG-04]: one workspace with the
 * request list, the open conversation and the customer / product / design context. On phones the list and the
 * conversation are separate screens.
 */
export function VendorInboxPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const { canPublish } = useVendorAccess();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [q, setQ] = useState('');
  const { overview, loadMore } = useInboxList(filter, q);
  const context = useInquiryContext(id);
  const readAll = useReadAll();
  const data = overview.data;

  return (
    <section className="space-y-4">
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink-950">
          {t('vendor.inbox')}
        </h1>
        <p className="text-sm text-ink-500">{t('vendorInbox.subtitle')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-ink-200 bg-white px-3 py-2.5">
        <input
          type="search"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          aria-label={t('vendorInbox.search')}
          placeholder={t('vendorInbox.search')}
          className="h-[34px] w-full rounded-lg bg-ink-50 px-3 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40 sm:w-[300px] lg:w-[360px]"
        />
        {FILTERS.map((value) => (
          <Chip
            key={value}
            active={filter === value}
            onClick={() => setFilter(value)}
            className="h-[34px] px-3.5 text-xs"
          >
            {t(`vendorInbox.filter.${value}`)}
          </Chip>
        ))}
        <button
          type="button"
          disabled={!canPublish || readAll.isPending || !data || data.metrics.unread === 0}
          onClick={() => readAll.mutate()}
          className="ml-auto text-xs font-semibold text-emerald-600 hover:underline disabled:opacity-40 disabled:no-underline"
        >
          {t('vendorInbox.readAll')}
        </button>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] xl:grid-cols-[minmax(300px,400px)_minmax(0,1fr)_minmax(320px,420px)]">
        <aside
          className={cn(
            'min-w-0 rounded-xl border border-ink-200 bg-white p-4 lg:block',
            id ? 'hidden' : 'block',
          )}
        >
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold text-ink-950">{t('vendor.inbox')}</h2>
            {data && data.metrics.unread > 0 && (
              <span className="rounded-full bg-emerald-100 px-3 py-1 text-[11px] font-semibold text-emerald-600">
                {t('vendorInbox.newCount', { count: data.metrics.unread })}
              </span>
            )}
          </div>
          {data?.metrics.requestsThisMonth !== undefined && (
            <p
              className="mb-3 text-[11px] text-ink-500"
              title={t('vendorInbox.meterHint', {
                last: data.metrics.requestsLastMonth ?? 0,
                total: data.metrics.requestsTotal ?? 0,
              })}
              data-testid="inbox-meter"
            >
              {t('vendorInbox.meter', { count: data.metrics.requestsThisMonth })}
              {(data.metrics.requestsThisMonthProfessional ?? 0) > 0 &&
                ` · ${t('vendorInbox.meterPro', { count: data.metrics.requestsThisMonthProfessional })}`}
            </p>
          )}
          {data?.metrics.samplesThisMonth !== undefined && (
            <p
              className="mb-3 text-[11px] text-ink-500"
              title={t('vendorInbox.meterHint', {
                last: data.metrics.samplesLastMonth ?? 0,
                total: data.metrics.samplesTotal ?? 0,
              })}
              data-testid="inbox-sample-meter"
            >
              {t('vendorInbox.sampleMeter', { count: data.metrics.samplesThisMonth })}
              {(data.metrics.samplesThisMonthCancelled ?? 0) > 0 &&
                ` · ${t('vendorInbox.sampleMeterCancelled', { count: data.metrics.samplesThisMonthCancelled })}`}
            </p>
          )}
          {overview.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {overview.isError && (
            <div className="space-y-2" role="alert">
              <p className="text-sm text-danger-600">{t('common.error')}</p>
              <Button variant="secondary" size="sm" onClick={() => void overview.refetch()}>
                {t('common.retry')}
              </Button>
            </div>
          )}
          {data && data.items.length === 0 && (
            <div className="flex flex-col items-center px-4 py-12 text-center text-sm text-ink-500">
              <MessageSquare className="size-8 text-ink-300" aria-hidden />
              <p className="mt-3">
                {data.metrics.total === 0 ? t('messages.emptyVendor') : t('vendorInbox.noMatch')}
              </p>
            </div>
          )}
          <ul className="max-h-[calc(100dvh-20rem)] space-y-2.5 overflow-y-auto">
            {data?.items.map((item) => (
              <ThreadCard
                key={item.id}
                item={item}
                active={item.id === id}
                locale={i18n.language}
              />
            ))}
          </ul>
          {data?.hasMore && (
            <button
              type="button"
              onClick={loadMore}
              className="mt-2.5 w-full rounded-lg border border-ink-200 bg-white py-2 text-xs font-semibold text-emerald-600 hover:bg-ink-50"
            >
              {t('vendorInbox.loadMore', { shown: data.items.length, total: data.total })}
            </button>
          )}
        </aside>

        {id ? (
          <>
            <section className="min-w-0 rounded-xl border border-ink-200 bg-white lg:h-[calc(100dvh-14rem)]">
              <VendorConversation key={id} threadId={id} context={context.data} />
            </section>
            <div className="min-w-0 lg:col-span-2 xl:col-span-1">
              {context.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
              {/* A conversation that is not found already says so on the left; the panel stays empty then. */}
              {context.isError && !(isApiError(context.error) && context.error.statusCode === 404) && (
                <p className="text-sm text-danger-600">{toErrorText(t, context.error)}</p>
              )}
              {context.data && <InquiryContextPanel context={context.data} />}
              {context.data && (
                <Link
                  to={`/vendor/inquiries/${id}`}
                  className="mt-3 inline-block text-xs font-semibold text-emerald-600 hover:underline"
                >
                  {t('vendorInbox.openDetail', {
                    number: requestNumber(context.data.thread.number),
                  })}
                </Link>
              )}
            </div>
          </>
        ) : (
          <div className="hidden items-center justify-center rounded-xl border border-ink-200 bg-white px-6 py-24 text-center text-sm text-ink-500 lg:col-span-1 lg:flex xl:col-span-2">
            <div>
              <MessageSquare className="mx-auto size-8 text-ink-300" aria-hidden />
              <p className="mt-3">{t('messages.selectThread')}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function ThreadCard({
  item,
  active,
  locale,
}: {
  item: InboxItem;
  active: boolean;
  locale: string;
}) {
  const { t } = useTranslation();
  const subject = item.sampleRequest
    ? t('vendorInbox.sampleRequest', { number: requestNumber(item.number) })
    : item.product?.name ??
    (item.source === 'QUOTE'
      ? t('vendorInbox.quoteRequest', { number: requestNumber(item.number) })
      : item.source === 'DESIGN'
        ? t('vendorInbox.designRequest', { number: requestNumber(item.number) })
        : t('vendorInbox.storeSubject'));
  return (
    <li>
      <Link
        to={`/vendor/inbox/${item.id}`}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'block space-y-1 rounded-[10px] border px-3.5 py-3 transition-colors',
          active ? 'border-emerald-100 bg-emerald-100' : 'border-ink-200 bg-white hover:bg-ink-50',
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <p
            className={cn(
              'flex min-w-0 items-center gap-1.5 text-[13px]',
              item.unreadCount > 0 ? 'font-bold' : 'font-semibold',
              'text-ink-950',
            )}
          >
            <span className="truncate">{item.customer.name}</span>
            {item.customer.verifiedProfessional && <VerifiedProfessionalBadge compact className="shrink-0" />}
          </p>
          <span className="shrink-0 text-[11px] text-ink-500">
            {relativeTime(item.lastMessageAt, locale)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-xs font-semibold text-ink-700">{subject}</p>
          <span className="flex shrink-0 items-center gap-1.5">
            {item.professionalRequest && (
              <span
                className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700"
                data-testid="inbox-professional"
              >
                {t('vendorInbox.professional')}
              </span>
            )}
            {item.priority && (
              <span className="rounded-full bg-copper-100 px-2 py-0.5 text-[10px] font-semibold text-copper-600">
                {t('vendorInbox.priority')}
              </span>
            )}
            {item.unreadCount > 0 && (
              <>
                <span className="rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-semibold text-white">
                  {t('vendorInbox.new')}
                </span>
                <span
                  className="size-2 rounded-full bg-copper-600"
                  aria-label={String(item.unreadCount)}
                />
              </>
            )}
          </span>
        </div>
        {item.lastMessage && (
          <p className="truncate text-[11px] text-ink-500">
            {item.lastMessage.fromCustomer ? '' : `${t('messages.you')}: `}
            {item.lastMessage.body}
          </p>
        )}
      </Link>
    </li>
  );
}
