import { Compass, MessageSquare, Search, Sofa, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { cn } from '../lib/cn';
import { useUnreadCount } from '../messaging/messaging.api';

const tabs = [
  { to: '/', key: 'nav.discover', Icon: Compass, end: true },
  { to: '/search', key: 'nav.search', Icon: Search },
  { to: '/rooms', key: 'nav.rooms', Icon: Sofa },
  { to: '/messages', key: 'nav.messages', Icon: MessageSquare },
  { to: '/profile', key: 'nav.profile', Icon: User },
] as const;

/** End-user shell: bottom tab bar on narrow viewports, top bar from md up (mirrors the wireframe TabBar). */
export function AppLayout() {
  const { t } = useTranslation();
  const unread = useUnreadCount().data?.unread ?? 0;
  const badge = (to: string) =>
    to === '/messages' && unread > 0 ? (
      <span className="absolute -right-2 -top-1 rounded-full bg-accent-600 px-1.5 text-[10px] font-semibold text-white" aria-label={`${unread}`}>
        {unread}
      </span>
    ) : null;
  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-20 border-b border-ink-200 bg-ink-50/90 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between px-4">
          <NavLink to="/" className="text-lg font-semibold tracking-tight">
            {t('app.name')}
          </NavLink>
          <nav className="hidden items-center gap-1 md:flex">
            {tabs.map(({ to, key, Icon, ...rest }) => (
              <NavLink
                key={to}
                to={to}
                end={'end' in rest ? rest.end : false}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-2 rounded-full px-3 py-1.5 text-sm text-ink-700 hover:bg-ink-100',
                    isActive && 'bg-ink-900 text-ink-50 hover:bg-ink-900',
                  )
                }
              >
                <span className="relative">
                  <Icon className="size-4" aria-hidden />
                  {badge(to)}
                </span>
                {t(key)}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-4 md:pb-8">
        <Outlet />
      </main>

      <nav
        aria-label={t('nav.discover')}
        className="fixed inset-x-0 bottom-0 z-20 border-t border-ink-200 bg-ink-50/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        <ul className="grid grid-cols-5">
          {tabs.map(({ to, key, Icon, ...rest }) => (
            <li key={to}>
              <NavLink
                to={to}
                end={'end' in rest ? rest.end : false}
                className={({ isActive }) =>
                  cn(
                    'flex flex-col items-center gap-0.5 py-2 text-[11px] text-ink-500',
                    isActive && 'text-ink-950',
                  )
                }
              >
                <span className="relative">
                  <Icon className="size-5" aria-hidden />
                  {badge(to)}
                </span>
                {t(key)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
