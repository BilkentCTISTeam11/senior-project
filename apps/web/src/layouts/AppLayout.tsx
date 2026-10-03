import {
  Compass,
  Heart,
  Mail,
  MessageSquare,
  Search,
  Shield,
  Sofa,
  Store,
  User,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useIsAuthenticated, usePrincipal } from '../auth/auth.store';
import { SearchBar } from '../components/catalog/SearchBar';
import { LocationPicker } from '../components/LocationPicker';
import { ToastViewport } from '../components/ui/Toast';
import { cn } from '../lib/cn';
import { useUnreadCount } from '../messaging/messaging.api';

const tabs = [
  { to: '/', key: 'nav.discover', Icon: Compass, end: true },
  { to: '/search', key: 'nav.search', Icon: Search },
  { to: '/rooms', key: 'nav.rooms', Icon: Sofa },
  { to: '/messages', key: 'nav.messages', Icon: MessageSquare },
  { to: '/profile', key: 'nav.profile', Icon: User },
] as const;

/**
 * End-user shell. Desktop/tablet (md+): Figma "Header — Default" — emerald logo, centred search,
 * emerald "Giriş yap", "Odalarım" pill and a copper messages button. Phones keep the bottom tab bar.
 */
export function AppLayout() {
  const { t } = useTranslation();
  const isAuthenticated = useIsAuthenticated();
  const role = usePrincipal()?.role;
  const isAdmin = role === 'ADMIN';
  const isVendor = role === 'VENDOR_USER';
  const unread = useUnreadCount().data?.unread ?? 0;
  const pill =
    'flex h-10 shrink-0 items-center rounded-full border border-ink-200 bg-ink-50 px-3.5 text-sm font-semibold text-ink-950 transition-colors hover:bg-ink-100';
  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-20 hidden border-b border-ink-200 bg-ink-50/95 backdrop-blur md:block">
        <div className="mx-auto flex h-[72px] w-full max-w-[1920px] items-center gap-8 px-8">
          <div className="flex flex-1 items-center gap-3">
            <NavLink to="/" className="shrink-0 text-3xl font-bold tracking-tight text-emerald-500">
              {t('app.name')}
            </NavLink>
            <LocationPicker />
          </div>
          <SearchBar className="w-full min-w-0 max-w-lg shrink" size="sm" />
          <div className="flex flex-1 shrink-0 items-center justify-end gap-4">
            {!isAuthenticated && (
              <NavLink
                to="/login"
                className="flex h-10 items-center rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-600"
              >
                {t('auth.signIn')}
              </NavLink>
            )}
            <NavLink to="/rooms" className={({ isActive }) => cn(pill, isActive && 'bg-ink-100')}>
              {t('nav.rooms')}
            </NavLink>
            {isVendor && (
              <NavLink
                to="/vendor"
                className={({ isActive }) => cn(pill, isActive && 'bg-ink-100')}
              >
                <Store className="mr-1.5 size-4" aria-hidden />
                {t('nav.vendorPortal')}
              </NavLink>
            )}
            {isAdmin && (
              <NavLink to="/admin" className={({ isActive }) => cn(pill, isActive && 'bg-ink-100')}>
                <Shield className="mr-1.5 size-4" aria-hidden />
                {t('nav.admin')}
              </NavLink>
            )}
            <NavLink
              to="/favorites"
              aria-label={t('nav.favorites')}
              title={t('nav.favorites')}
              className={({ isActive }) =>
                cn(pill, 'w-10 justify-center px-0', isActive && 'bg-ink-100')
              }
            >
              <Heart className="size-[18px]" aria-hidden />
            </NavLink>
            <NavLink
              to="/messages"
              aria-label={unread > 0 ? `${t('nav.messages')} (${unread})` : t('nav.messages')}
              title={t('nav.messages')}
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-copper-600 text-copper-100 transition-colors hover:bg-copper-500"
            >
              <Mail className="size-[18px]" aria-hidden />
            </NavLink>
            {isAuthenticated && (
              <NavLink
                to="/profile"
                aria-label={t('nav.profile')}
                title={t('nav.profile')}
                className={({ isActive }) =>
                  cn(pill, 'w-10 justify-center px-0', isActive && 'bg-ink-100')
                }
              >
                <User className="size-[18px]" aria-hidden />
              </NavLink>
            )}
          </div>
        </div>
      </header>

      {/* Mobile: compact top bar, logo only — primary nav lives in the bottom tab bar below. */}
      <header className="sticky top-0 z-20 border-b border-ink-200 bg-ink-50/90 backdrop-blur md:hidden">
        <div className="mx-auto flex h-14 w-full items-center px-4">
          <NavLink to="/" className="text-lg font-bold tracking-tight text-emerald-500">
            {t('app.name')}
          </NavLink>
          <div className="ml-auto flex items-center gap-2">
            <NavLink
              to="/favorites"
              aria-label={t('nav.favorites')}
              title={t('nav.favorites')}
              className="flex size-9 items-center justify-center rounded-full border border-ink-200 bg-ink-50 text-ink-950"
            >
              <Heart className="size-[18px]" aria-hidden />
            </NavLink>
            {isVendor && (
              <NavLink
                to="/vendor"
                aria-label={t('nav.vendorPortal')}
                title={t('nav.vendorPortal')}
                className="flex size-9 items-center justify-center rounded-full border border-ink-200 bg-ink-50 text-ink-950"
              >
                <Store className="size-[18px]" aria-hidden />
              </NavLink>
            )}
            {isAdmin && (
              <NavLink
                to="/admin"
                aria-label={t('nav.admin')}
                title={t('nav.admin')}
                className="flex size-9 items-center justify-center rounded-full border border-ink-200 bg-ink-50 text-ink-950"
              >
                <Shield className="size-[18px]" aria-hidden />
              </NavLink>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1920px] flex-1 px-4 pb-24 pt-4 md:px-16 md:pb-10 md:pt-6">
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
                    isActive && 'text-emerald-600',
                  )
                }
              >
                <span className="relative">
                  <Icon className="size-5" aria-hidden />
                  {to === '/messages' && unread > 0 && (
                    <span
                      className="absolute -right-2 -top-1 rounded-full bg-copper-600 px-1.5 text-[10px] font-semibold text-white"
                      aria-label={`${unread}`}
                    >
                      {unread}
                    </span>
                  )}
                </span>
                {t(key)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <ToastViewport />
    </div>
  );
}
