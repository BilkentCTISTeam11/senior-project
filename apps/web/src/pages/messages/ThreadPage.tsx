import { ChevronLeft, Paperclip, Send } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { formatPrice } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';
import {
  type DesignSnapshot,
  useMarkRead,
  useReply,
  useThread,
} from '../../messaging/messaging.api';
import { useQuery } from '@tanstack/react-query';
import { useOptionalVendorAccess } from '../../vendor/access';

/**
 * Screen 14 — Inquiry thread [FR-MSG-01/02/04/05], rendered inside the MessagingShell; the same
 * view serves the vendor inbox (FR-VND-12). Own messages are emerald, the counterpart's ink-100.
 */
export function ThreadPage({ scope }: { scope: 'user' | 'vendor' }) {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const thread = useThread(id);
  const reply = useReply(id);
  const markRead = useMarkRead();
  const vendorAccess = useOptionalVendorAccess();
  // Suspended and rejected vendors may read but not write (the API enforces the same rule).
  const readOnly = scope === 'vendor' && vendorAccess !== null && !vendorAccess.canPublish;
  const [body, setBody] = useState('');
  const [attachDesignId, setAttachDesignId] = useState<string | null>(null);
  const [showDesigns, setShowDesigns] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const designs = useQuery({
    queryKey: ['designs'],
    queryFn: () => api<{ id: string; name: string; itemCount: number }[]>('/designs'),
    enabled: scope === 'user' && showDesigns,
  });

  const unread = thread.data?.thread.unreadCount ?? 0;
  useEffect(() => {
    if (id && unread > 0) markRead.mutate(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, unread]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [thread.data?.messages.length]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    await reply.mutateAsync({ body: body.trim(), designId: attachDesignId ?? undefined });
    setBody('');
    setAttachDesignId(null);
  };

  if (thread.isPending) return <p className="p-4 text-ink-500">{t('common.loading')}</p>;
  if (thread.isError || !thread.data)
    return <p className="p-4 text-danger-600">{t('common.error')}</p>;
  const { thread: th, messages } = thread.data;
  const counterpart = scope === 'vendor' ? th.user.name : th.vendor.companyName;
  const backTo = scope === 'vendor' ? '/vendor/inbox' : '/messages';
  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-ink-200 px-3 py-3 md:px-4">
        <Link
          to={backTo}
          aria-label={t('common.back')}
          className="-ml-1 flex size-9 items-center justify-center rounded-full hover:bg-ink-100 md:hidden"
        >
          <ChevronLeft className="size-5" />
        </Link>
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ink-100 text-sm font-semibold text-ink-700">
          {counterpart.slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{counterpart}</h2>
          {th.product && (
            <Link
              to={`/p/${th.product.slug}`}
              className="block truncate text-xs text-ink-500 hover:underline"
            >
              {th.product.name}
            </Link>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-4 md:px-4">
        {messages.map((m) => (
          <div key={m.id} className={cn('flex', m.mine ? 'justify-end' : 'justify-start')}>
            <div
              className={cn(
                'max-w-[85%] rounded-xl px-3.5 py-2 text-[13px] md:max-w-md',
                m.mine ? 'bg-emerald-500 text-white' : 'bg-ink-100 text-ink-950',
              )}
            >
              {!m.mine && scope === 'vendor' && (
                <p className="mb-0.5 text-[11px] font-semibold text-ink-500">{m.senderName}</p>
              )}
              <p className="whitespace-pre-wrap">{m.body}</p>
              {m.attachedDesign && (
                <DesignCard design={m.attachedDesign} mine={m.mine} scope={scope} />
              )}
              <p className={cn('mt-1 text-[10px]', m.mine ? 'text-white/70' : 'text-ink-500')}>
                {fmtTime(m.sentAt)}
                {m.mine && m.readAt && ` · ${t('messages.read')}`}
              </p>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <form onSubmit={send} className="space-y-2 border-t border-ink-200 p-3 md:p-4">
        {attachDesignId && (
          <p className="text-xs text-ink-700">
            <Paperclip className="mr-1 inline size-3.5" aria-hidden />
            {t('messages.attached', {
              name: designs.data?.find((d) => d.id === attachDesignId)?.name ?? '',
            })}
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => setAttachDesignId(null)}
            >
              {t('common.cancel')}
            </button>
          </p>
        )}
        {showDesigns && designs.data && (
          <div className="flex flex-wrap gap-2">
            {designs.data.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setAttachDesignId(d.id);
                  setShowDesigns(false);
                }}
                className="h-8 rounded-full border border-ink-200 bg-ink-50 px-3 text-[13px] font-medium hover:bg-ink-100"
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
          {scope === 'user' && (
            <button
              type="button"
              aria-label={t('messages.attachDesign')}
              aria-pressed={showDesigns}
              onClick={() => setShowDesigns((v) => !v)}
              className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-ink-200 bg-ink-50 text-ink-500 hover:bg-ink-100 hover:text-ink-950"
            >
              <Paperclip className="size-4" />
            </button>
          )}
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={1}
            placeholder={readOnly ? t('vendorPortal.readOnlyReply') : t('messages.placeholder')}
            aria-label={t('messages.placeholder')}
            disabled={readOnly}
            className="max-h-32 min-h-10 flex-1 resize-y rounded-lg border border-ink-200 bg-white px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(e as unknown as FormEvent);
              }
            }}
          />
          <button
            type="submit"
            disabled={readOnly || !body.trim() || reply.isPending}
            aria-label={t('messages.send')}
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white transition-colors hover:bg-emerald-600 disabled:bg-ink-300"
          >
            <Send className="size-4" aria-hidden />
          </button>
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
