import { isEmbedded } from '../embed/host';
import { LogOut } from 'lucide-react';
import { Link, NavLink, Outlet, useMatch, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { RenodaLockup } from '../components/brand/RenodaLogo';
import { Button } from '../components/ui/Button';
import { ToastViewport } from '../components/ui/Toast';
import { NoticeBanner } from '../components/ui/NoticeBanner';
import { UnreadDot } from '../components/ui/UnreadDot';
import { useUnreadCount } from '../messaging/messaging.api';
import { usePrincipal } from '../auth/auth.store';
import { useLogout, useMe } from '../auth/auth.api';
import { cn } from '../lib/cn';
import { leave } from '../surface/crossSurface';
import { surfaceUrl } from '../surface/surface';
import { VendorAccessProvider } from '../vendor/access';
import { commerceOrdersNav, moduleNav, primaryNav, type PortalNavItem } from '../vendor/nav';
import { useVendorMe } from '../vendor/vendor.api';

function initialsOf(name?: string, fallback = 'V'): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  return (parts[0]![0]! + (parts.length > 1 ? parts[parts.length - 1]![0]! : '')).toLocaleUpperCase(
    'tr',
  );
}

/**
 * Every portal section as a row of buttons fixed to the bottom of the screen; the active section is filled.
 * It scrolls sideways on narrow screens, and the page keeps bottom padding so nothing sits under it.
 */
function BottomNav({ items }: { items: PortalNavItem[] }) {
  const { t } = useTranslation();
  const unread = useUnreadCount().data?.unread ?? 0;
  return (
    <nav
      aria-label={t('vendorPortal.nav.label')}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
    >
      <ul className="mx-auto flex w-full max-w-[1920px] justify-center-safe gap-1 overflow-x-auto px-2 py-2 md:px-8 [scrollbar-width:none]">
        {items.map(({ to, key, end, Icon }) => (
          <li key={to} className="shrink-0">
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  'flex min-w-[76px] flex-col items-center gap-1 rounded-xl px-3 py-1.5 text-[11px] font-semibold transition-colors',
                  isActive ? 'bg-emerald-500 text-white' : 'text-ink-700 hover:bg-ink-100',
                )
              }
            >
              <span className="relative">
                <Icon className="size-5" aria-hidden />
                {to === '/vendor/inbox' && <UnreadDot count={unread} className="-right-1 -top-0.5" />}
              </span>
              {t(key)}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * Vendor portal shell (web-only per FR-VND-14): a slim header with the account actions, every section in the
 * bottom menu bar, and the account-status gate (V02). Children read the account through useVendorAccess().
 */
export function VendorLayout() {
  const embedded = isEmbedded();
  const { t } = useTranslation();
  const principal = usePrincipal();
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const vendor = useVendorMe();
  const onHome = useMatch({ path: '/vendor', end: true }) !== null;
  const onAppeal = useMatch('/vendor/appeal') !== null;
  const sections = [...primaryNav, ...(vendor.data?.commerceAvailable ? [commerceOrdersNav] : []), ...moduleNav].filter((item) => item.ready);

  return (
    <div className="flex min-h-full flex-col bg-ink-50">
      {!embedded && <header className="sticky top-0 z-20 border-b border-ink-200 bg-white">
        <div className="mx-auto flex min-h-[72px] w-full max-w-[1920px] items-center gap-4 px-4 py-3 md:px-8">
          <NavLink to="/vendor" aria-label={t('app.name')} className="flex items-center">
            <RenodaLockup size="lg" />
          </NavLink>
          <div className="flex-1" />
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-ink-950 px-3 py-[7px] text-xs font-semibold text-white">
              {t('vendorPortal.account')}
            </span>
            <NavLink
              to="/vendor/profile"
              aria-label={t('vendorProfile.title')}
              title={t('vendorProfile.title')}
              className="flex size-9 items-center justify-center rounded-full bg-emerald-500 text-[13px] font-bold text-white hover:bg-emerald-600"
            >
              {initialsOf(me.data?.name, principal?.email.slice(0, 1).toUpperCase())}
            </NavLink>
            <button
              type="button"
              aria-label={t('auth.signOut')}
              title={t('auth.signOut')}
              disabled={logout.isPending}
              onClick={() => void logout.mutateAsync().finally(() => leave(surfaceUrl('partner', '/'), navigate))}
              className="flex size-9 items-center justify-center rounded-full border border-ink-200 bg-white text-ink-700 hover:bg-ink-100 disabled:opacity-50"
            >
              <LogOut className="size-4" aria-hidden />
            </button>
          </div>
        </div>
      </header>}

      <main className={`mx-auto w-full max-w-[1920px] flex-1 px-4 pt-6 md:px-16 ${embedded ? 'pb-6' : 'pb-32'}`}>
        {vendor.isPending ? (
          <p className="text-ink-500" role="status">
            {t('common.loading')}
          </p>
        ) : vendor.isError || !vendor.data ? (
          <div className="space-y-3" role="alert">
            <NoticeBanner tone="danger">{t('vendorPortal.loadError')}</NoticeBanner>
            <Button variant="secondary" size="sm" onClick={() => void vendor.refetch()}>
              {t('common.retry')}
            </Button>
          </div>
        ) : (
          <VendorAccessProvider vendor={vendor.data}>
            {!onHome &&
              !onAppeal &&
              (vendor.data.status === 'REJECTED' || vendor.data.status === 'SUSPENDED') && (
                <NoticeBanner tone="danger" className="mb-6">
                  {t(`vendorPortal.banner.${vendor.data.status}`)}
                  {vendor.data.memberRole === 'OWNER' && (
                    <Link to="/vendor/appeal" className="ml-3 font-semibold underline">
                      {t('vendorPortal.banner.appeal')}
                    </Link>
                  )}
                </NoticeBanner>
              )}
            <Outlet />
          </VendorAccessProvider>
        )}
      </main>

      {!embedded && <BottomNav items={sections} />}
      {/* Above the bottom bar, which the portal has at every width. */}
      <ToastViewport className="md:bottom-[calc(5rem+env(safe-area-inset-bottom))]" />
    </div>
  );
}
