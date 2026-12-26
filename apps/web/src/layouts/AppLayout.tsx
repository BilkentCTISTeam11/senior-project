import { Compass, Heart, Mail, MapIcon, MessageSquare, Sofa, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useIsAuthenticated } from '../auth/auth.store';
import { RenodaLockup } from '../components/brand/RenodaLogo';
import { SearchBar } from '../components/catalog/SearchBar';
import { LocationPicker } from '../components/LocationPicker';
import { ProfileMenu } from '../components/ProfileMenu';
import { ToastViewport } from '../components/ui/Toast';
import { UnreadDot } from '../components/ui/UnreadDot';
import { cn } from '../lib/cn';
import { FloatingAssistant } from '../assistant/FloatingAssistant';
import { useStoreEntry } from '../geo/useStoreEntry';
import { useUnreadCount } from '../messaging/messaging.api';

// Phone tab bar = the mobile app's tabs (owner, 2026-11-04): Keşfet · Odalarım · Mesajlar · Profil. Search is reached
// from the search bar on Keşfet (as in the app) and from the md+ header; the /search route stays.
const tabs = [
  { to: '/', key: 'nav.discover', Icon: Compass, end: true },
  { to: '/rooms', key: 'nav.rooms', Icon: Sofa },
  { to: '/messages', key: 'nav.messages', Icon: MessageSquare },
  { to: '/profile', key: 'nav.profile', Icon: User },
] as const;

/** The logo always lands on a fresh Discover: "/" drops any category filter, and the page starts at the top. */
const toTop = () => window.scrollTo({ top: 0 });

/**
 * End-user shell. Desktop/tablet (md+): Figma "Header — Default" — emerald logo, centred search,
 * emerald "Giriş yap", "Odalarım" pill and a copper messages button. Phones keep the bottom tab bar.
 */
export function AppLayout() {
  const { t } = useTranslation();
  const isAuthenticated = useIsAuthenticated();
  const unread = useUnreadCount().data?.unread ?? 0;
  const stores = useStoreEntry();
  const storesLabel =
    stores.count > 0 ? t('nav.storesWithCount', { count: stores.count }) : t('nav.stores');
  // The count is a corner badge on the icon-only button, so it never widens the header; from xl it sits in the pill.
  const storeCount = stores.count > 0 && (
    <span
      aria-hidden
      data-store-count
      className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-emerald-600 bg-ink-50 px-1 text-[11px] font-bold leading-none text-emerald-600 xl:static"
    >
      {stores.count}
    </span>
  );
  // The full-page Renoda AI is an edge-to-edge surface under the header: no page gutters, only room for the phone tab bar.
  const fullBleed = /^\/assistant\/?$/.test(useLocation().pathname);
  const pill =
    'flex h-10 shrink-0 items-center rounded-full border border-ink-200 bg-ink-50 px-3.5 text-sm font-semibold text-ink-950 transition-colors hover:bg-ink-100';
  return (
    <div className="flex min-h-full flex-col">
      <header className={cn('sticky top-0 z-20 hidden border-b bg-ink-50/95 backdrop-blur md:block', fullBleed ? 'border-transparent' : 'border-ink-200')}>
        <div className="mx-auto flex h-[72px] w-full max-w-[1920px] items-center gap-3 px-4 lg:gap-5 lg:px-6 xl:gap-8 xl:px-8">
          <div className="flex flex-1 items-center gap-3">
            <NavLink
              to="/"
              aria-label={t('app.name')}
              onClick={toTop}
              className="flex shrink-0 items-center"
            >
              <RenodaLockup size="lg" />
            </NavLink>
            <LocationPicker className="[&_button>span]:max-w-16 lg:[&_button>span]:max-w-28 xl:[&_button>span]:max-w-[160px]" />
          </div>
          <SearchBar className="w-full min-w-0 max-w-lg shrink" size="sm" />
          <div className="flex flex-1 shrink-0 items-center justify-end gap-2 xl:gap-4">
            {/* Guest: "Giriş yap" opens the sign-in / create-account menu on hover. */}
            {!isAuthenticated && <ProfileMenu pillClassName={pill} />}
            <NavLink
              to={stores.href}
              aria-label={storesLabel}
              title={storesLabel}
              className={({ isActive }) =>
                cn(
                  pill,
                  'relative w-10 justify-center border-emerald-600 bg-emerald-600 px-0 text-white hover:bg-emerald-500 xl:w-auto xl:gap-2 xl:px-3.5',
                  isActive && 'ring-2 ring-emerald-400',
                )
              }
            >
              <MapIcon className="size-[18px]" aria-hidden />
              <span className="hidden xl:inline">{t('nav.stores')}</span>
              {storeCount}
            </NavLink>
            <NavLink to="/rooms" className={({ isActive }) => cn(pill, isActive && 'bg-ink-100')}>
              {t('nav.rooms')}
            </NavLink>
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
              className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-copper-600 text-copper-100 transition-colors hover:bg-copper-500"
            >
              <Mail className="size-[18px]" aria-hidden />
              <UnreadDot count={unread} className="right-0 top-0" />
            </NavLink>
            {/* Signed in: the profile icon slides the account menu down on hover (Trendyol "Hesabım"). */}
            {isAuthenticated && <ProfileMenu pillClassName={pill} />}
          </div>
        </div>
      </header>

      {/* Mobile: compact top bar, logo, location, stores and favourites — primary nav lives in the bottom tab bar below. */}
      <header className={cn('sticky top-0 z-20 border-b bg-ink-50/90 backdrop-blur md:hidden', fullBleed ? 'border-transparent' : 'border-ink-200')}>
        <div className="mx-auto flex h-14 w-full items-center px-4">
          <NavLink to="/" aria-label={t('app.name')} onClick={toTop} className="flex shrink-0 items-center">
            <RenodaLockup size="md" />
          </NavLink>
          <div className="ml-auto flex min-w-0 items-center gap-2 pl-2">
            <LocationPicker compact className="min-w-0" />
            <NavLink
              to={stores.href}
              aria-label={storesLabel}
              title={storesLabel}
              className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white before:absolute before:-inset-1 before:content-['']"
            >
              <MapIcon className="size-[18px]" aria-hidden />
              {storeCount}
            </NavLink>
            <NavLink
              to="/favorites"
              aria-label={t('nav.favorites')}
              title={t('nav.favorites')}
              className="relative flex size-9 shrink-0 items-center justify-center rounded-full border border-ink-200 bg-ink-50 text-ink-950 before:absolute before:-inset-1 before:content-['']"
            >
              <Heart className="size-[18px]" aria-hidden />
            </NavLink>
          </div>
        </div>
      </header>

      <main
        className={cn(
          'mx-auto w-full flex-1',
          fullBleed
            ? 'pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0'
            : 'max-w-[1920px] px-4 pb-24 pt-4 md:px-16 md:pb-10 md:pt-6',
            // The floating Renoda AI launcher must not permanently cover the last row.
            '[html[data-ai-launcher]_&]:pb-40 md:[html[data-ai-launcher]_&]:pb-20',
        )}
      >
        <Outlet />
      </main>

      <nav
        aria-label={t('nav.discover')}
        className="fixed inset-x-0 bottom-0 z-20 border-t border-ink-200 bg-ink-50/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        <ul className="grid grid-cols-4">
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
                  {to === '/messages' && <UnreadDot count={unread} className="-right-1 -top-0.5" />}
                </span>
                {t(key)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <FloatingAssistant />
      <ToastViewport />
    </div>
  );
}
