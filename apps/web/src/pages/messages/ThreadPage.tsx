import { ChevronLeft, Flag, Paperclip, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api, isApiError } from '../../api/client';
import { formatPrice } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';
import { SurfaceLink } from '../../surface/crossSurface';
import {
  type DesignSnapshot,
  type QuoteSnapshot,
  REPORT_REASONS,
  type ReportReason,
  useMarkRead,
  useReportThread,
  useThread,
} from '../../messaging/messaging.api';
import { useQuery } from '@tanstack/react-query';
import { SampleStatePill, sampleNames } from '../../projects/SampleStatePill';
import { CheckoutSafetyNotice } from '../../messaging/CheckoutSafetyNotice';
import { isNotFound } from '../../messaging/sendError';
import { useComposer } from '../../messaging/useComposer';
import { Alert } from '../../components/ui/Alert';

/**
 * Screen 14 — Inquiry thread [FR-MSG-01/02/04/05], the buyer's view, rendered inside the MessagingShell (the
 * vendor's is VendorConversation). Own messages are emerald, the counterpart's ink-100.
 */
export function ThreadPage() {
  const { id = '' } = useParams();
  return <Conversation key={id} id={id} />;
}

function Conversation({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const thread = useThread(id);
  const markRead = useMarkRead();
  const [reporting, setReporting] = useState(false);
  const [showDesigns, setShowDesigns] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const designs = useQuery({
    queryKey: ['designs'],
    queryFn: () => api<{ id: string; name: string; itemCount: number }[]>('/designs'),
    enabled: showDesigns,
  });

  const unread = thread.data?.thread.unreadCount ?? 0;
  useEffect(() => {
    if (id && unread > 0) markRead.mutate(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, unread]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [thread.data?.messages.length]);

  const state = thread.data?.thread;
  // Why nobody can write here, in the order in which the API refuses it. The conversation stays readable (A28, GENEL-24).
  const note = !state
    ? null
    : state.vendorAvailable === false
      ? 'messages.shopClosed'
      : state.status === 'CLOSED'
        ? 'messages.closed'
        : state.restricted
          ? 'messages.restricted'
          : state.blockedByUser
            ? 'messages.blocked'
            : null;
  const cannotWrite = note !== null;
  // A restricted conversation keeps its box, switched off. The others have none, except to keep a text already written in sight.
  const noBox = note !== null && note !== 'messages.restricted';

  const { body, design, error, sending, send, setBody, setDesign } = useComposer(
    id,
    'messages',
    state?.vendor.companyName ?? '',
    cannotWrite,
  );

  if (thread.isPending) return <p className="p-4 text-ink-500">{t('common.loading')}</p>;
  // A failed refresh does not take the open conversation, and the text in its box, away.
  if (!thread.data || isNotFound(thread.error))
    return <p className="p-4 text-danger-600">{t('common.error')}</p>;
  const { thread: th, messages, sample } = thread.data;
  const counterpart = th.vendor.companyName;
  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="flex h-full flex-col break-words">
      <header className="flex items-center gap-2 border-b border-ink-200 px-3 py-2 md:gap-3 md:px-4 md:py-3">
        <Link
          to="/messages"
          aria-label={t('common.back')}
          className="-ml-2 flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-ink-100 md:hidden"
        >
          <ChevronLeft className="size-5" />
        </Link>
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ink-100 text-sm font-semibold text-ink-700">
          {counterpart.slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 truncate text-sm font-semibold">
            <span className="truncate">{counterpart}</span>
            {th.professionalRequest && <ProfessionalBadge />}
          </h2>
          {th.product && (
            // In the vendor inbox on the partner host, the product page is on the consumer host (P5).
            <SurfaceLink
              surface="consumer"
              to={`/p/${th.product.slug}`}
              className="block truncate text-xs text-ink-500 hover:underline"
            >
              {th.product.name}
            </SurfaceLink>
          )}
        </div>
        <button
          type="button"
          onClick={() => setReporting(true)}
          aria-label={t('messages.report.open')}
          title={t('messages.report.open')}
          className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950 md:size-9"
        >
          <Flag className="size-4" aria-hidden />
        </button>
      </header>
      {reporting && id && <ReportDialog threadId={id} onClose={() => setReporting(false)} />}
      {sample && (
        <div className="space-y-1 border-b border-ink-200 px-4 py-2 text-xs text-ink-700" data-testid="thread-sample">
          <p className="flex flex-wrap items-center gap-2 font-semibold text-ink-950">
            {t('projects.samples.thread')}
            <SampleStatePill part={sample} />
          </p>
          <p className="max-h-16 overflow-y-auto break-words">{sampleNames(sample.items)}</p>
        </div>
      )}
      {note && (
        <p role="status" className="border-b border-ink-200 bg-ink-100 px-4 py-2 text-xs text-ink-700">
          {t(note)}
        </p>
      )}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-4 md:px-4">
        {messages.map((m) => (
          <div key={m.id} className={cn('flex', m.mine ? 'justify-end' : 'justify-start')}>
            <div
              className={cn(
                'max-w-[min(85%,28rem)] rounded-xl px-3.5 py-2 text-[13px]',
                m.mine ? 'bg-emerald-500 text-white' : 'bg-ink-100 text-ink-950',
              )}
            >
              <p className="whitespace-pre-wrap">{m.body}</p>
              {m.attachedDesign && (
                <DesignCard design={m.attachedDesign} mine={m.mine} scope="user" />
              )}
              {m.quote && <QuoteCard quote={m.quote} mine={m.mine} />}
              <p className={cn('mt-1 text-[10px]', m.mine ? 'text-white/70' : 'text-ink-500')}>
                {fmtTime(m.sentAt)}
                {m.mine && m.readAt && ` · ${t('messages.read')}`}
              </p>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      {(!noBox || body !== '') && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="space-y-2 border-t border-ink-200 p-3 md:p-4"
        >
          {!cannotWrite && <CheckoutSafetyNotice />}
          {error && <Alert tone="danger">{error}</Alert>}
          {design && (
            <p className="text-xs text-ink-700">
              <Paperclip className="mr-1 inline size-3.5" aria-hidden />
              {t('messages.attached', { name: design.name })}
              <button
                type="button"
                disabled={sending}
                className="ml-1 min-h-11 px-2 underline disabled:opacity-50 md:min-h-0"
                onClick={() => setDesign(null)}
              >
                {t('common.cancel')}
              </button>
            </p>
          )}
          {showDesigns && !noBox && designs.data && (
            <div className="flex flex-wrap gap-2">
              {designs.data.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  disabled={sending}
                  onClick={() => {
                    setDesign({ id: d.id, name: d.name });
                    setShowDesigns(false);
                  }}
                  className="h-11 max-w-full truncate rounded-full border border-ink-200 bg-ink-50 px-3 text-[13px] font-medium hover:bg-ink-100 disabled:opacity-50 md:h-8"
                >
                  {d.name} · {d.itemCount}
                </button>
              ))}
              {designs.data.length === 0 && (
                <p className="text-sm text-ink-500">{t('messages.noDesigns')}</p>
              )}
            </div>
          )}
          <div className="flex items-end gap-2">
            {!noBox && (
              <button
                type="button"
                aria-label={t('messages.attachDesign')}
                aria-pressed={showDesigns}
                disabled={sending}
                onClick={() => setShowDesigns((v) => !v)}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-ink-200 bg-ink-50 text-ink-500 hover:bg-ink-100 hover:text-ink-950 disabled:opacity-50"
              >
                <Paperclip className="size-4" />
              </button>
            )}
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={1}
              placeholder={t(th.restricted ? 'messages.restrictedPlaceholder' : 'messages.placeholder')}
              aria-label={t('messages.placeholder')}
              disabled={cannotWrite && !noBox}
              readOnly={noBox || sending}
              className="max-h-32 min-h-11 min-w-0 flex-1 resize-y rounded-lg border border-ink-200 bg-white px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button
              type="submit"
              disabled={cannotWrite || !body.trim() || sending}
              aria-label={t('messages.send')}
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white transition-colors hover:bg-emerald-600 disabled:bg-ink-300"
            >
              <Send className="size-4" aria-hidden />
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** FR-MSG-06 "Raporla": a reason and an optional note go to the Renoda team (A28); the other side is not told. */
export function ReportDialog({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const report = useReportThread(threadId);
  const [reason, setReason] = useState<ReportReason | ''>('');
  const [note, setNote] = useState('');
  const alreadyOpen = isApiError(report.error) && report.error.code === 'REPORT_OPEN';
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-title"
        className="w-full max-w-[440px] space-y-4 rounded-2xl bg-white p-5 shadow-xl"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        onSubmit={(e) => {
          e.preventDefault();
          if (reason) report.mutate({ reason, note: note.trim() || undefined });
        }}
      >
        <h2 id="report-title" className="text-base font-semibold text-ink-950">
          {t('messages.report.title')}
        </h2>
        {report.isSuccess ? (
          <p role="status" className="text-sm text-ink-700">
            {t('messages.report.sent', { number: report.data.number })}
          </p>
        ) : (
          <>
            <p className="text-sm text-ink-700">{t('messages.report.intro')}</p>
            <fieldset className="space-y-2">
              <legend className="sr-only">{t('messages.report.reason')}</legend>
              {REPORT_REASONS.map((r) => (
                <label key={r} className="flex items-center gap-2 text-sm text-ink-950">
                  <input type="radio" name="report-reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-4 accent-emerald-500" />
                  {t(`messages.report.reasons.${r}`)}
                </label>
              ))}
            </fieldset>
            <label className="block space-y-1 text-sm">
              <span className="text-xs font-semibold text-ink-700">{t('messages.report.note')}</span>
              <textarea
                value={note}
                maxLength={1000}
                rows={3}
                onChange={(e) => setNote(e.target.value)}
                className="w-full rounded-lg border border-ink-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </label>
            {report.isError && (
              <p role="alert" className="text-sm text-danger-600">
                {alreadyOpen ? t('messages.report.alreadyOpen') : t('common.error')}
              </p>
            )}
          </>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-10 rounded-lg border border-ink-200 px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100">
            {report.isSuccess ? t('common.close') : t('common.cancel')}
          </button>
          {!report.isSuccess && (
            <button
              type="submit"
              disabled={!reason || report.isPending}
              className="h-10 rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-white hover:bg-emerald-600 disabled:bg-ink-300"
            >
              {t('messages.report.send')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/** FR-MSG-04: the attached design snapshot — "these products, at this price, from these vendors". */
export function DesignCard({
  design,
  mine,
  scope,
}: {
  design: { id: string; name: string; summary: DesignSnapshot };
  mine: boolean;
  scope: 'user' | 'vendor';
}) {
  const { t } = useTranslation();
  const s = design.summary;
  const muted = mine ? 'text-white/70' : 'text-ink-500';
  return (
    <div
      className={cn(
        'mt-2 rounded-xl p-3 text-xs',
        mine ? 'bg-emerald-600 text-white' : 'bg-white text-ink-950 ring-1 ring-ink-200',
      )}
    >
      <p className="text-[13px] font-semibold">
        {s.designName} <span className={muted}>· {s.roomName}</span>
      </p>
      <ul className="mt-1 space-y-0.5">
        {s.lines.slice(0, 8).map((l, i) => (
          <li key={i} className={cn('flex justify-between gap-3', muted)}>
            <span className="truncate">
              {l.name}
              {l.variantName && ` · ${l.variantName}`}
            </span>
            <span className="shrink-0">— {formatPrice(l.unitPrice, s.currency)}</span>
          </li>
        ))}
        {s.lines.length > 8 && (
          <li className={muted}>{t('messages.moreLines', { count: s.lines.length - 8 })}</li>
        )}
      </ul>
      <p className="mt-2 flex justify-between font-semibold">
        <span>{t('messages.total')}</span>
        <span>{formatPrice(s.total, s.currency)}</span>
      </p>
      {scope === 'user' && (
        <Link to={`/editor/${design.id}`} className="mt-1 inline-block underline">
          {t('messages.openDesign')}
        </Link>
      )}
    </div>
  );
}

/** PRO-V1-6: "Profesyonel talep" — the sender was a verified professional when the conversation started. */
export function ProfessionalBadge() {
  const { t } = useTranslation();
  return (
    <span
      className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700"
      data-testid="professional-badge"
    >
      {t('projects.quote.card.professional')}
    </span>
  );
}

/** PRO-V1-6: the item list of a bulk quote request — rooms, products, variants and quantities of this vendor only. */
export function QuoteCard({ quote, mine }: { quote: QuoteSnapshot; mine: boolean }) {
  const { t } = useTranslation();
  const muted = mine ? 'text-white/70' : 'text-ink-500';
  return (
    <div
      className={cn(
        'mt-2 rounded-xl p-3 text-xs',
        mine ? 'bg-emerald-600 text-white' : 'bg-white text-ink-950 ring-1 ring-ink-200',
      )}
      data-testid="quote-card"
    >
      <p className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[13px] font-semibold">
        <span className="whitespace-nowrap">{t('projects.quote.card.title')}</span>
        {quote.professional && !mine && <ProfessionalBadge />}
      </p>
      <p className={cn('mb-1', muted)}>{t('projects.quote.items', { count: quote.itemCount })}</p>
      {quote.rooms.map((r, ri) => (
        <div key={ri} className="mt-1.5">
          <p className="font-semibold">{r.name}</p>
          <ul className="space-y-0.5">
            {r.items.map((l, i) => (
              <li key={i} className={cn('flex justify-between gap-3', muted)}>
                <span className="truncate">
                  {l.name}
                  {l.variantName && ` · ${l.variantName}`}
                </span>
                <span className="shrink-0">
                  {t('projects.quote.card.qty', {
                    quantity: l.quantity,
                    unit: t(`projects.quote.card.unit.${l.unit}`),
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {quote.note && (
        <p className="mt-2 whitespace-pre-wrap">
          <span className="font-semibold">{t('projects.quote.card.noteLabel')}: </span>
          {quote.note}
        </p>
      )}
      <p className="mt-2 flex justify-between font-semibold">
        <span>{t('messages.total')}</span>
        <span>{formatPrice(quote.total, quote.currency)}</span>
      </p>
    </div>
  );
}
