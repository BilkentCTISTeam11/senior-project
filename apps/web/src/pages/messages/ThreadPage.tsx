import { Paperclip, Send } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api } from '../../api/client';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/PageHeader';
import { cn } from '../../lib/cn';
import { type DesignSnapshot, useMarkRead, useReply, useThread } from '../../messaging/messaging.api';
import { useQuery } from '@tanstack/react-query';

/** Screen 14 — Inquiry thread [FR-MSG-01/02/04/05]; the same view serves the vendor inbox (FR-VND-12). */
export function ThreadPage({ scope }: { scope: 'user' | 'vendor' }) {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const thread = useThread(id);
  const reply = useReply(id);
  const markRead = useMarkRead();
  const [body, setBody] = useState('');
  const [attachDesignId, setAttachDesignId] = useState<string | null>(null);
  const [showDesigns, setShowDesigns] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const designs = useQuery({ queryKey: ['designs'], queryFn: () => api<{ id: string; name: string; itemCount: number }[]>('/designs'), enabled: scope === 'user' && showDesigns });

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

  if (thread.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (thread.isError || !thread.data) return <p className="text-danger-600">{t('common.error')}</p>;
  const { thread: th, messages } = thread.data;
  const counterpart = scope === 'vendor' ? th.user.name : th.vendor.companyName;

  return (
    <div className="flex h-[calc(100dvh-9rem)] flex-col md:h-[calc(100dvh-7rem)]">
      <PageHeader title={counterpart} back={scope === 'vendor' ? '/vendor/inbox' : '/messages'} />
      {th.product && (
        <Link to={`/p/${th.product.slug}`} className="mb-3 flex items-center gap-3 rounded-card border border-ink-200 bg-white p-3">
          <div className="size-10 shrink-0 overflow-hidden rounded-lg bg-ink-100">{th.product.thumbnailUrl && <img src={th.product.thumbnailUrl} alt="" className="size-full object-cover" />}</div>
          <p className="truncate text-sm font-medium">{th.product.name}</p>
        </Link>
      )}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.map((m) => (
          <div key={m.id} className={cn('flex', m.mine ? 'justify-end' : 'justify-start')}>
            <div className={cn('max-w-[85%] rounded-2xl px-4 py-2.5 text-[15px] md:max-w-md', m.mine ? 'bg-ink-950 text-ink-50' : 'bg-white text-ink-950 border border-ink-200')}>
              {!m.mine && <p className="mb-0.5 text-xs font-semibold text-ink-500">{m.senderName}</p>}
              <p className="whitespace-pre-wrap">{m.body}</p>
              {m.attachedDesign && <DesignCard design={m.attachedDesign} mine={m.mine} scope={scope} />}
              <p className={cn('mt-1 text-[11px]', m.mine ? 'text-ink-300' : 'text-ink-500')}>
                {new Date(m.sentAt).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}
                {m.mine && m.readAt && ` · ${t('messages.read')}`}
              </p>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <form onSubmit={send} className="mt-3 space-y-2">
        {attachDesignId && (
          <p className="text-xs text-ink-700">
            <Paperclip className="mr-1 inline size-3.5" aria-hidden />
            {t('messages.attached', { name: designs.data?.find((d) => d.id === attachDesignId)?.name ?? '' })}
            <button type="button" className="ml-2 underline" onClick={() => setAttachDesignId(null)}>{t('common.cancel')}</button>
          </p>
        )}
        {showDesigns && designs.data && (
          <div className="flex flex-wrap gap-2">
            {designs.data.map((d) => (
              <button key={d.id} type="button" onClick={() => { setAttachDesignId(d.id); setShowDesigns(false); }} className="rounded-full border border-ink-300 bg-white px-3 py-1 text-sm">
                {d.name} · {d.itemCount}
              </button>
            ))}
            {designs.data.length === 0 && <p className="text-sm text-ink-500">{t('messages.noDesigns')}</p>}
          </div>
        )}
        <div className="flex items-end gap-2">
          {scope === 'user' && (
            <button type="button" aria-label={t('messages.attachDesign')} onClick={() => setShowDesigns((v) => !v)} className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-ink-300 bg-white">
              <Paperclip className="size-5" />
            </button>
          )}
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={1}
            placeholder={t('messages.placeholder')}
            aria-label={t('messages.placeholder')}
            className="max-h-32 min-h-12 flex-1 resize-y rounded-xl border border-ink-300 bg-white px-4 py-3 text-[15px]"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(e as unknown as FormEvent);
              }
            }}
          />
          <Button type="submit" loading={reply.isPending} disabled={!body.trim()} aria-label={t('messages.send')} className="size-12 px-0">
            <Send className="size-5" aria-hidden />
          </Button>
        </div>
      </form>
    </div>
  );
}

/** FR-MSG-04: the attached design snapshot — "these products, at this price, from these vendors". */
function DesignCard({ design, mine, scope }: { design: { id: string; name: string; summary: DesignSnapshot }; mine: boolean; scope: 'user' | 'vendor' }) {
  const { t } = useTranslation();
  const s = design.summary;
  return (
    <div className={cn('mt-2 rounded-xl border p-3 text-sm', mine ? 'border-ink-700 bg-ink-900' : 'border-ink-200 bg-ink-50 text-ink-950')}>
      <p className="font-semibold">
        <Paperclip className="mr-1 inline size-3.5" aria-hidden /> {s.designName} <span className={mine ? 'text-ink-300' : 'text-ink-500'}>· {s.roomName}</span>
      </p>
      <ul className="mt-1 space-y-0.5">
        {s.lines.slice(0, 8).map((l, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="truncate">
              {l.name}
              {l.variantName && <span className={mine ? 'text-ink-300' : 'text-ink-500'}> · {l.variantName}</span>}
            </span>
            <span className="shrink-0">{formatPrice(l.unitPrice, s.currency)}</span>
          </li>
        ))}
        {s.lines.length > 8 && <li className={mine ? 'text-ink-300' : 'text-ink-500'}>{t('messages.moreLines', { count: s.lines.length - 8 })}</li>}
      </ul>
      <p className="mt-1 flex justify-between font-semibold">
        <span>{t('editor.grandTotal')}</span>
        <span>{formatPrice(s.total, s.currency)}</span>
      </p>
      {scope === 'user' && (
        <Link to={`/editor/${design.id}`} className="mt-1 inline-block text-xs underline">{t('messages.openDesign')}</Link>
      )}
    </div>
  );
}
