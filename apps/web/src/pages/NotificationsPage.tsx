import { Bell, CreditCard, MailWarning, MessageSquare } from 'lucide-react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { planName } from '../lib/localNames';
import { Link } from 'react-router';
import { useMe } from '../auth/auth.api';
import { useUnreadCount } from '../messaging/messaging.api';

/**
 * Screen 20 — Notifications [FR-MSG-03 · FR-FAV-05 · FR-MOB-14]. There is no notifications API in
 * the First Increment, so the list is derived from account state (unread inquiries, pending
 * e-mail verification, plan) instead of a feed.
 */
export function NotificationsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const unread = useUnreadCount().data?.unread ?? 0;

  const items: { key: string; icon: ReactNode; title: string; to: string }[] = [];
  if (unread > 0)
    items.push({
      key: 'unread',
      icon: <MessageSquare className="size-4" aria-hidden />,
      title: t('notifications.unread', { count: unread }),
      to: '/messages',
    });
  if (me.data && !me.data.emailVerified)
    items.push({
      key: 'verify',
      icon: <MailWarning className="size-4" aria-hidden />,
      title: t('notifications.verify'),
      to: '/profile',
    });
  if (me.data)
    items.push({
      key: 'plan',
      icon: <CreditCard className="size-4" aria-hidden />,
      title: t('notifications.plan', { name: planName(t, me.data.entitlements.plan) }),
      to: '/plans',
    });

  return (
    <div className="mx-auto max-w-[400px] space-y-4 md:pt-10">
      <h1 className="text-xl font-semibold tracking-tight">{t('notifications.title')}</h1>
      {items.length === 0 ? (
        <div className="flex flex-col items-center rounded-xl border border-ink-200 bg-ink-50 px-4 py-10 text-center text-sm text-ink-500">
          <Bell className="mb-2 size-6 text-ink-300" aria-hidden />
          {t('notifications.empty')}
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((n) => (
            <li key={n.key}>
              <Link
                to={n.to}
                className="flex items-center gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 hover:bg-ink-100"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-copper-100 text-copper-600">
                  {n.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{n.title}</span>
                  <span className="block text-xs text-ink-500">{t('notifications.now')}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
