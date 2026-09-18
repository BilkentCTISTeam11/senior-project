import { MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { type ThreadSummary, useInquiries } from '../../messaging/messaging.api';

export function relativeTime(iso: string, locale: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (diff < 60) return rtf.format(0, 'minute');
  if (diff < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  return rtf.format(-Math.round(diff / 86400), 'day');
}

/** Thread list used by both the end-user Messages tab (FR-MSG-05) and the vendor inbox (FR-VND-12). */
export function ThreadList({ threads, scope, basePath }: { threads: ThreadSummary[]; scope: 'user' | 'vendor'; basePath: string }) {
  const { t, i18n } = useTranslation();
  if (threads.length === 0) {
    return (
      <div className="flex flex-col items-center py-16 text-center text-ink-500">
        <MessageSquare className="size-10" aria-hidden />
        <p className="mt-3">{t(scope === 'vendor' ? 'messages.emptyVendor' : 'messages.emptyUser')}</p>
      </div>
    );
  }
  return (
    <ul className="divide-y divide-ink-200 rounded-card border border-ink-200 bg-white">
      {threads.map((th) => (
        <li key={th.id}>
          <Link to={`${basePath}/${th.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-ink-50">
            <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-ink-100">
              {th.product?.thumbnailUrl && <img src={th.product.thumbnailUrl} alt="" className="size-full object-cover" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className={cn('truncate text-[15px]', th.unreadCount > 0 ? 'font-semibold' : 'font-medium')}>
                {scope === 'vendor' ? th.user.name : th.vendor.companyName}
                {th.product && <span className="text-ink-500"> · {th.product.name}</span>}
              </p>
              <p className="truncate text-sm text-ink-500">
                {th.lastMessage ? `${th.lastMessage.mine ? t('messages.you') + ': ' : ''}${th.lastMessage.body}` : '—'}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1 text-xs text-ink-500">
              <span>{relativeTime(th.lastMessageAt, i18n.language)}</span>
              {th.unreadCount > 0 && <span className="rounded-full bg-accent-600 px-1.5 py-0.5 text-[11px] font-semibold text-white">{th.unreadCount}</span>}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Screen 20-ish list for the Messages tab. */
export function MessagesPage() {
  const { t } = useTranslation();
  const threads = useInquiries('user');
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t('nav.messages')}</h1>
      {threads.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {threads.data && <ThreadList threads={threads.data} scope="user" basePath="/messages" />}
    </section>
  );
}
