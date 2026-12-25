import { ChevronLeft, Flag } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { useMarkRead, useReply, useThread } from '../../messaging/messaging.api';
import { DesignCard, QuoteCard, ReportDialog } from '../../pages/messages/ThreadPage';
import { useVendorAccess } from '../access';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { SampleRequestPanel } from './SampleRequestPanel';
import { type InquiryContext, useCloseInquiry, useReopenInquiry } from '../inbox.api';
import { toErrorText } from '../../lib/errorText';
import { isNotFound, notSentText } from '../../messaging/sendError';

const QUICK_REPLIES = ['stock', 'design', 'returns'] as const;

/**
 * V09 Gelen Kutusu · Konuşma: the message list, quick replies and composer of one inquiry, with the
 * priority badge and the close / reopen action in the header. Only an approved account may write.
 */
export function VendorConversation({
  threadId,
  context,
}: {
  threadId: string;
  context?: InquiryContext;
}) {
  const { t, i18n } = useTranslation();
  const { canPublish } = useVendorAccess();
  const thread = useThread(threadId);
  const reply = useReply(threadId);
  const markRead = useMarkRead();
  const close = useCloseInquiry();
  const reopen = useReopenInquiry();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  // FR-MSG-06: the vendor side may report too; a suspended account still can (it only cannot write).
  const [reporting, setReporting] = useState(false);
  // PRO-V1-25: closing also ends an open sample request, so that is asked first (for this conversation only).
  const [askingToClose, setAskingToClose] = useState<string | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const sampleHeading = useRef<HTMLHeadingElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const unread = thread.data?.thread.unreadCount ?? 0;
  useEffect(() => {
    if (unread > 0) markRead.mutate(threadId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, unread]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [thread.data?.messages.length]);

  if (thread.isPending) return <p className="p-6 text-sm text-ink-500">{t('common.loading')}</p>;
  // A failed refresh does not take the open conversation, and the text in its box, away (GENEL-24).
  if (!thread.data || isNotFound(thread.error))
    return <p className="p-6 text-sm text-danger-600">{toErrorText(t, thread.error)}</p>;

  const { thread: th, messages, sample } = thread.data;
  const closed = th.status === 'CLOSED';
  // The API refuses an answer in each of these; the box is off and the reason stands above it.
  const note = closed
    ? 'vendorInbox.closedNote'
    : th.restricted
      ? 'messages.restricted'
      : th.blockedByUser
        ? 'vendorInbox.blockedNote'
        : null;
  const canWrite = canPublish && note === null;
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });
  const openSample = Boolean(sample && sample.closedAt === null);
  const subject = th.sampleRequest
    ? t('vendorInbox.sampleSubject')
    : th.product?.name ??
    (context?.design
      ? t('vendorInbox.designSubject', { name: context.design.name })
      : t('vendorInbox.storeSubject'));

  const send = async (event: FormEvent) => {
    event.preventDefault();
    // The ref, not `isPending`: a second Enter can come before the next render.
    if (!body.trim() || !canWrite || sending.current) return;
    sending.current = true;
    setError(null);
    try {
      await reply.mutateAsync({ body: body.trim() });
      setBody('');
    } catch (e) {
      setError(notSentText(t, e));
      void thread.refetch();
    } finally {
      sending.current = false;
    }
  };

  return (
    <div className="flex h-full min-h-[480px] flex-col break-words">
      <header className="flex items-center gap-3 border-b border-ink-200 px-4 py-3">
        <Link
          to="/vendor/inbox"
          aria-label={t('common.back')}
          className="-ml-2 flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-ink-100 lg:hidden"
        >
          <ChevronLeft className="size-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold text-ink-950">{th.user.name}</h2>
          <p className="truncate text-[11px] text-ink-500">{subject}</p>
        </div>
        {context?.thread.awaitingReply && !closed && context && (
          <span className="hidden rounded-full bg-copper-100 px-3 py-1 text-[11px] font-semibold text-copper-600 sm:inline">
            {t('vendorInbox.waiting')}
          </span>
        )}
        <button
          ref={closeButton}
          type="button"
          disabled={!canPublish || close.isPending || reopen.isPending}
          onClick={() => {
            if (closed) reopen.mutate(threadId);
            else if (openSample) setAskingToClose(threadId);
            else close.mutate(threadId);
          }}
          className="min-h-11 shrink-0 rounded-full bg-ink-100 px-3.5 py-1.5 text-[11px] lg:min-h-0 font-semibold text-ink-700 hover:bg-ink-200 disabled:opacity-50"
        >
          {closed ? t('vendorInbox.reopen') : t('vendorInbox.close')}
        </button>
        <button
          type="button"
          onClick={() => setReporting(true)}
          aria-label={t('messages.report.open')}
          title={t('messages.report.open')}
          className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950 lg:size-9"
        >
          <Flag className="size-4" aria-hidden />
        </button>
      </header>
      {reporting && <ReportDialog threadId={threadId} onClose={() => setReporting(false)} />}
      {askingToClose === threadId && openSample && !closed && (
        <Alert tone="danger" className="m-3 shrink-0">
          <p>{t('vendorInbox.closeSample')}</p>
          {close.isError && <p className="mt-1 font-semibold">{toErrorText(t, close.error)}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="danger"
              loading={close.isPending}
              onClick={() =>
                close.mutate(threadId, {
                  onSuccess: () => {
                    setAskingToClose(null);
                    sampleHeading.current?.focus();
                  },
                })
              }
            >
              {t('vendorInbox.closeSampleYes')}
            </Button>
            <Button
              autoFocus
              size="sm"
              variant="secondary"
              disabled={close.isPending}
              onClick={() => {
                setAskingToClose(null);
                closeButton.current?.focus();
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </Alert>
      )}
      {sample && <SampleRequestPanel key={threadId} threadId={threadId} sample={sample} headingRef={sampleHeading} />}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messages.map((m) => (
          <div key={m.id} className={cn('flex', m.mine ? 'justify-end' : 'justify-start')}>
            <div
              className={cn(
                'max-w-[85%] rounded-xl px-3.5 py-2.5 text-[13px] lg:max-w-[70%]',
                m.mine ? 'bg-emerald-500 text-white' : 'bg-ink-50 text-ink-950',
              )}
            >
              <div className="mb-0.5 flex items-center justify-between gap-6 text-[11px]">
                <span className="font-semibold">{m.mine ? t('messages.you') : m.senderName}</span>
                <span className={m.mine ? 'text-emerald-100' : 'text-ink-500'}>
                  {time(m.sentAt)}
                </span>
              </div>
              <p className="whitespace-pre-wrap text-[12px] leading-[17px]">{m.body}</p>
              {m.attachedDesign && (
                <DesignCard design={m.attachedDesign} mine={m.mine} scope="vendor" />
              )}
              {m.quote && <QuoteCard quote={m.quote} mine={m.mine} />}
              {m.mine && m.readAt && (
                <p className="mt-1 text-[10px] text-white/70">{t('messages.read')}</p>
              )}
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <form onSubmit={send} className="space-y-3 border-t border-ink-200 p-4">
        <div className="flex flex-wrap gap-2" aria-label={t('vendorInbox.quick.label')}>
          {QUICK_REPLIES.map((key) => (
            <button
              key={key}
              type="button"
              disabled={!canWrite}
              onClick={() =>
                setBody(
                  (current) => (current ? `${current}\n` : '') + t(`vendorInbox.quick.${key}Text`),
                )
              }
              className="h-11 rounded-full border border-ink-200 bg-white px-3.5 lg:h-[34px] text-xs font-semibold text-ink-700 hover:bg-ink-100 disabled:opacity-50"
            >
              {t(`vendorInbox.quick.${key}`)}
            </button>
          ))}
        </div>
        {note && <p role="status" className="text-xs text-ink-500">{t(note)}</p>}
        {!canPublish && <p className="text-xs text-ink-500">{t('vendorPortal.readOnlyReply')}</p>}
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="rounded-[10px] border border-ink-200 bg-ink-50 p-3">
          <textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            rows={2}
            disabled={!canWrite}
            readOnly={reply.isPending}
            placeholder={t('vendorInbox.composer')}
            aria-label={t('messages.placeholder')}
            className="w-full resize-none bg-transparent text-[13px] placeholder:text-ink-500 focus:outline-none disabled:opacity-60"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(event as unknown as FormEvent);
              }
            }}
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canWrite || !body.trim() || reply.isPending}
              className="h-11 rounded-full bg-emerald-500 px-5 lg:h-[30px] text-[11px] font-semibold text-white hover:bg-emerald-600 disabled:bg-ink-300"
            >
              {t('messages.send')}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
