import { Compass, MessageSquare, Search, Sofa, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useIsAuthenticated } from '../auth/auth.store';
import { SearchBar } from '../components/catalog/SearchBar';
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
  const isAuthenticated = useIsAuthenticated();
  const unread = useUnreadCount().data?.unread ?? 0;
  const badge = (to: string) =>
    to === '/messages' && unread > 0 ? (
      <span className="absolute -right-2 -top-1 rounded-full bg-accent-600 px-1.5 text-[10px] font-semibold text-white" aria-label={`${unread}`}>
        {unread}
      </span>
    ) : null;
  return (
    <div className="flex min-h-full flex-col">
      {/* Desktop/tablet: logo — centered search — account & messages (Yön A, Figma "Header — Default"). */}
      <header className="sticky top-0 z-20 hidden border-b border-ink-200 bg-ink-50/90 backdrop-blur md:block">
        <div className="mx-auto flex h-[72px] w-full max-w-6xl items-center gap-8 px-8">
          <NavLink to="/" className="shrink-0 text-2xl font-bold tracking-tight text-emerald-600">
            {t('app.name')}
          </NavLink>
          <SearchBar className="max-w-xl flex-1" />
          <div className="flex shrink-0 items-center gap-4">
            {isAuthenticated ? (
              <>
                <NavLink to="/messages" className="relative rounded-full bg-copper-100 p-2 text-copper-600 hover:bg-copper-100/80" aria-label={t('nav.messages')}>
                  <MessageSquare className="size-5" aria-hidden />
                  {badge('/messages')}
                </NavLink>
                <NavLink to="/profile" className="flex items-center gap-2 rounded-full border border-ink-300 px-3 py-1.5 text-sm font-semibold text-ink-950 hover:bg-ink-100">
                  <User className="size-4" aria-hidden />
                  {t('nav.profile')}
                </NavLink>
              </>
            ) : (
              <NavLink to="/login" className="rounded-full border border-ink-300 px-4 py-1.5 text-sm font-semibold text-ink-950 hover:bg-ink-100">
                {t('auth.signIn')}
              </NavLink>
            )}
          </div>
        </div>
      </header>

      {/* Mobile: compact top bar, logo only — primary nav lives in the bottom tab bar below. */}
      <header className="sticky top-0 z-20 border-b border-ink-200 bg-ink-50/90 backdrop-blur md:hidden">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center px-4">
          <NavLink to="/" className="text-lg font-semibold tracking-tight">
            {t('app.name')}
          </NavLink>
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
