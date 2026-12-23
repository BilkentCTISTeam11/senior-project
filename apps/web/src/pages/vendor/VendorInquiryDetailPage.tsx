import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useThread } from '../../messaging/messaging.api';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { InfoRow } from '../../vendor/components/InquiryContextPanel';
import { SampleItems } from '../../vendor/components/SampleRequestPanel';
import {
  badgeOf,
  requestNumber,
  sourceOf,
  useInquiryContext,
  useInquiryNote,
  useRouteInquiry,
} from '../../vendor/inbox.api';
import { badgeTone } from './VendorInquiriesPage';
import { toErrorText } from '../../lib/errorText';

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-ink-200 bg-white p-[18px]">
      <div className="mb-3 flex min-h-[30px] items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-ink-950">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const actionButton =
  'text-xs font-semibold text-emerald-600 hover:underline disabled:opacity-40 disabled:no-underline';

/**
 * V13 Gelen Kutusu · Inquiry Detayı [FR-MSG-04]: where a request stands (received → vendor notified → answered →
 * handed to the store), what was asked about, the private team note and a summary of the request.
 */
export function VendorInquiryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { canPublish } = useVendorAccess();
  const context = useInquiryContext(id);
  const thread = useThread(id);
  const route = useRouteInquiry();
  const saveNote = useInquiryNote();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  if (context.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (context.isError || !context.data)
    return (
      <div className="space-y-3" role="alert">
        <Alert tone="danger">{toErrorText(t, context.error)}</Alert>
        <Button variant="secondary" size="sm" onClick={() => navigate('/vendor/inquiries')}>
          {t('vendorInquiries.title')}
        </Button>
      </div>
    );

  const { thread: info, customer, product, design } = context.data;
  const answered = thread.data?.messages.some((m) => m.mine) ?? false;
  const steps = [
    { key: 'received', done: true },
    { key: 'notified', done: true },
    { key: 'answered', done: answered },
    { key: 'routed', done: info.routedAt !== null },
  ];
  const badge = badgeOf({
    status: info.status,
    routedAt: info.routedAt,
    awaitingReply: info.awaitingReply,
    unreadCount: 0,
  });
  const created = new Date(info.createdAt).toLocaleDateString(i18n.language, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const sample = thread.data?.sample;
  const subject = info.sampleRequest
    ? t('vendorInbox.sampleSubject')
    : product?.name ?? design?.name ?? t('vendorInbox.storeSubject');

  const download = () => {
    const lines = [
      `${t('vendorInquiries.detail.title', { number: requestNumber(info.number) })}`,
      `${customer.name} · ${subject} · ${created}`,
      '',
      ...(thread.data?.messages.map(
        (m) =>
          `[${new Date(m.sentAt).toLocaleString(i18n.language)}] ${m.mine ? t('messages.you') : m.senderName}: ${m.body}`,
      ) ?? []),
    ];
    const url = URL.createObjectURL(
      new Blob([lines.join('\r\n')], { type: 'text/plain;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${requestNumber(info.number)}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <Link to="/vendor/inquiries" className="text-xs text-ink-500 hover:text-ink-950">
            ← {t('vendorInquiries.title')}
          </Link>
          <h1 className="text-[28px] font-bold leading-[41px] tracking-tight text-ink-950">
            {t('vendorInquiries.detail.title', { number: requestNumber(info.number) })}
          </h1>
          <p className="text-[13px] text-ink-500">
            {customer.name} · {subject} · {created}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={download}>
          {t('vendorInquiries.detail.download')}
        </Button>
        <Button size="sm" onClick={() => navigate(`/vendor/inbox/${info.id}`)}>
          {t('vendorInquiries.openInbox')}
        </Button>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-4">
          <Panel
            title={t('vendorInquiries.detail.process')}
            action={
              <button
                type="button"
                className={actionButton}
                disabled={!canPublish || route.isPending}
                onClick={() => route.mutate({ id: info.id, routed: info.routedAt === null })}
              >
                {info.routedAt
                  ? t('vendorInquiries.detail.unroute')
                  : t('vendorInquiries.detail.route')}
              </button>
            }
          >
            <ol className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {steps.map((step, index) => (
                <li
                  key={step.key}
                  className={cn(
                    'rounded-lg px-3 py-2.5',
                    step.done ? 'bg-emerald-100 text-emerald-600' : 'bg-ink-50 text-ink-700',
                  )}
                >
                  <p className={cn('text-[11px] font-bold', !step.done && 'text-ink-500')}>
                    {String(index + 1).padStart(2, '0')}
                  </p>
                  <p className="text-xs font-semibold">
                    {t(`vendorInquiries.detail.steps.${step.key}`)}
                  </p>
                </li>
              ))}
            </ol>
          </Panel>

          <Panel title={t('vendorInquiries.detail.items')}>
            {sample && <SampleItems items={sample.items} />}
            {!product && !design && !info.sampleRequest && (
              <p className="text-sm text-ink-500">{t('vendorInquiries.detail.noItems')}</p>
            )}
            {product && (
              <div className="flex items-center gap-3.5 border-b border-ink-200 pb-3">
                <div className="size-[72px] shrink-0 overflow-hidden rounded-lg bg-copper-100">
                  {product.thumbnailUrl && (
                    <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/vendor/products/${product.id}`}
                    className="text-sm font-semibold text-ink-950 hover:underline"
                  >
                    {product.name}
                  </Link>
                  {product.sku && <p className="text-[11px] text-ink-500">SKU: {product.sku}</p>}
                </div>
                <p className="text-sm font-semibold text-ink-950">
                  {formatPrice(product.price, product.currency)}
                </p>
              </div>
            )}
            {design && (
              <>
                <p className="mb-1 mt-3 text-xs text-ink-500">
                  {t('vendorInbox.context.design')}: {design.name} · {design.roomName}
                </p>
                <ul className="divide-y divide-ink-200">
                  {design.lines.map((line, index) => (
                    <li
                      key={`${line.productId}-${index}`}
                      className="flex items-center justify-between gap-3 py-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink-950">{line.name}</p>
                        <p className="text-xs text-ink-500">
                          {[line.variantName, line.sku && `SKU: ${line.sku}`]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <p className="text-sm font-semibold text-ink-950">
                        {formatPrice(line.unitPrice, design.currency)}
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>

          <Panel
            title={t('vendorInquiries.detail.note')}
            action={
              !editing && (
                <button
                  type="button"
                  className={actionButton}
                  disabled={!canPublish}
                  onClick={() => {
                    setDraft(info.vendorNote ?? '');
                    setEditing(true);
                  }}
                >
                  {t('vendorInquiries.detail.edit')}
                </button>
              )
            }
          >
            {editing ? (
              <div className="space-y-2">
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={2000}
                  rows={4}
                  aria-label={t('vendorInquiries.detail.note')}
                  className="w-full rounded-xl border border-ink-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    loading={saveNote.isPending}
                    onClick={() =>
                      saveNote.mutate(
                        { id: info.id, note: draft },
                        { onSuccess: () => setEditing(false) },
                      )
                    }
                  >
                    {t('common.save')}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setEditing(false)}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-[13px] text-ink-700">
                  {info.vendorNote ?? t('vendorInquiries.detail.noteEmpty')}
                </p>
                <span className="mt-3 inline-flex h-[26px] items-center rounded-full bg-ink-100 px-3 text-[11px] font-semibold text-ink-700">
                  {t('vendorInquiries.detail.noteBadge')}
                </span>
              </>
            )}
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel title={t('vendorInbox.context.customer')}>
            <InfoRow label={t('vendorInbox.context.name')} value={customer.name} />
            <InfoRow
              label={t('vendorInbox.context.totalInquiries')}
              value={t('vendorInbox.context.inquiries', { count: customer.inquiryCount })}
            />
            <p className="mt-1 text-[11px] text-ink-500">{t(info.sampleRequest ? 'vendorInbox.context.samplePrivacy' : 'vendorInbox.context.privacy')}</p>
          </Panel>
          <Panel title={t('vendorInquiries.detail.summary')}>
            <InfoRow
              label={t('vendorInquiries.columns.source')}
              value={t(`vendorInquiries.source.${sourceOf(info)}`)}
            />
            <InfoRow
              label={t('vendorInquiries.detail.routing')}
              value={
                info.routedAt
                  ? t('vendorInquiries.detail.routedOn', {
                      date: new Date(info.routedAt).toLocaleDateString(i18n.language),
                    })
                  : t('vendorInquiries.detail.notRouted')
              }
            />
            <InfoRow
              label={t('vendorInquiries.columns.status')}
              value={
                info.status === 'OPEN'
                  ? t('vendorInquiries.detail.open')
                  : t('vendorInquiries.detail.closed')
              }
            />
            <span
              className={cn(
                'mt-2 inline-flex h-[26px] items-center rounded-full px-3 text-[11px] font-semibold',
                badgeTone[badge],
              )}
            >
              {t(`vendorInquiries.badge.${badge}`)}
            </span>
          </Panel>
        </div>
      </div>
    </section>
  );
}
