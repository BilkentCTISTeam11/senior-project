import { MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useParams } from 'react-router';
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
export function ThreadList({
  threads,
  scope,
  basePath,
  activeId,
}: {
  threads: ThreadSummary[];
  scope: 'user' | 'vendor';
  basePath: string;
  activeId?: string;
}) {
  const { t, i18n } = useTranslation();
  if (threads.length === 0) {
    return (
      <div className="flex flex-col items-center px-4 py-16 text-center text-sm text-ink-500">
        <MessageSquare className="size-8 text-ink-300" aria-hidden />
        <p className="mt-3">
          {t(scope === 'vendor' ? 'messages.emptyVendor' : 'messages.emptyUser')}
        </p>
      </div>
    );
  }
  return (
    <ul>
      {threads.map((th) => {
        const name = scope === 'vendor' ? th.user.name : th.vendor.companyName;
        const active = th.id === activeId;
        return (
          <li key={th.id}>
            <Link
              to={`${basePath}/${th.id}`}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-ink-100',
                active && 'bg-emerald-100 hover:bg-emerald-100',
              )}
            >
              <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-ink-100 text-sm font-semibold text-ink-700">
                {th.product?.thumbnailUrl ? (
                  <img src={th.product.thumbnailUrl} alt="" className="size-full object-cover" />
                ) : (
                  name.slice(0, 1).toUpperCase()
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    'truncate text-sm',
                    th.unreadCount > 0 ? 'font-semibold' : 'font-medium',
                  )}
                >
                  {name}
                </p>
                <p className="truncate text-xs text-ink-500">
                  {th.lastMessage
                    ? `${th.lastMessage.mine ? t('messages.you') + ': ' : ''}${th.lastMessage.body}`
                    : (th.product?.name ?? '—')}
                </p>
              </div>
              <div className="flex flex-col items-end gap-1 text-[11px] text-ink-500">
                <span>{relativeTime(th.lastMessageAt, i18n.language)}</span>
                {th.unreadCount > 0 && (
                  <span
                    className="size-2 rounded-full bg-copper-600"
                    aria-label={`${th.unreadCount}`}
                  />
                )}
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Screen 14 — "MessagingShell": thread list on the left, the open thread on the right (md+).
 * On phones the list and the thread are separate screens.
 */
export function MessagingShell({
  threads,
  scope,
  basePath,
  loading,
  title,
}: {
  threads: ThreadSummary[] | undefined;
  scope: 'user' | 'vendor';
  basePath: string;
  loading: boolean;
  title?: string;
}) {
  const { t } = useTranslation();
  const { id } = useParams();
  return (
    <section
      className={cn(
        // The column keeps the frame's width: an automatic one grows with a long shop name (GENEL-24).
        'grid h-[calc(100dvh-8.5rem)] grid-cols-[minmax(0,1fr)] overflow-hidden rounded-2xl border border-ink-200 bg-ink-50 md:h-[calc(100dvh-8rem)] md:grid-cols-[250px_minmax(0,1fr)]',
      )}
    >
      <aside
        className={cn(
          'min-h-0 overflow-y-auto md:border-r md:border-ink-200',
          id ? 'hidden md:block' : 'block',
        )}
      >
        <h1 className="px-4 pb-2 pt-4 text-[15px] font-semibold">{title ?? t('nav.messages')}</h1>
        {loading && <p className="px-4 text-sm text-ink-500">{t('common.loading')}</p>}
        {threads && (
          <ThreadList threads={threads} scope={scope} basePath={basePath} activeId={id} />
        )}
      </aside>
      <div className={cn('min-h-0', id ? 'block' : 'hidden md:block')}>
        {id ? (
          <Outlet />
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-ink-500">
            <MessageSquare className="size-8 text-ink-300" aria-hidden />
            <p className="mt-3">{t('messages.selectThread')}</p>
          </div>
        )}
      </div>
    </section>
  );
}

export function MessagesPage() {
  const threads = useInquiries('user');
  return (
    <MessagingShell
      threads={threads.data}
      scope="user"
      basePath="/messages"
      loading={threads.isPending}
    />
  );
}
