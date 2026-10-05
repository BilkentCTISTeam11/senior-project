import { LogOut } from 'lucide-react';
import { Link, NavLink, Outlet, useMatch, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/Button';
import { NoticeBanner } from '../components/ui/NoticeBanner';
import { usePrincipal } from '../auth/auth.store';
import { useLogout, useMe } from '../auth/auth.api';
import { cn } from '../lib/cn';
import { VendorAccessProvider } from '../vendor/access';
import { moduleNav, primaryNav, type PortalNavItem } from '../vendor/nav';
import { useVendorMe } from '../vendor/vendor.api';

const pill = ({ isActive }: { isActive: boolean }) =>
  cn(
    'rounded-full px-3 py-[7px] text-xs font-semibold transition-colors',
    isActive ? 'bg-emerald-100 text-emerald-500' : 'bg-white text-ink-700 hover:bg-ink-100',
  );

function initialsOf(name?: string, fallback = 'V'): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  return (parts[0]![0]! + (parts.length > 1 ? parts[parts.length - 1]![0]! : '')).toLocaleUpperCase(
    'tr',
  );
}

function ModuleNav({ items }: { items: PortalNavItem[] }) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('vendorPortal.module.label')}
      className="mx-auto flex w-full max-w-[1920px] gap-1 overflow-x-auto px-4 py-2 md:px-16 [scrollbar-width:none]"
    >
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className={pill}>
          {t(item.key)}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * Vendor portal shell (web-only per FR-VND-14): the Figma "Header — Vendor · Fixed" with portal navigation,
 * the module tab bar, and the account-status gate (V02). Children read the account through useVendorAccess().
 */
export function VendorLayout() {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const vendor = useVendorMe();
  const onHome = useMatch({ path: '/vendor', end: true }) !== null;
  const onAppeal = useMatch('/vendor/appeal') !== null;
  const modules = moduleNav.filter((item) => item.ready);

  return (
    <div className="flex min-h-full flex-col bg-ink-50">
      <header className="sticky top-0 z-20 border-b border-ink-200 bg-white">
        <div className="mx-auto flex min-h-[72px] w-full max-w-[1920px] flex-wrap items-center gap-x-7 gap-y-2 px-4 py-3 md:px-8">
          <NavLink to="/vendor" className="text-2xl font-bold tracking-tight text-ink-900">
            {t('app.name').toLowerCase()}
          </NavLink>
          <div className="hidden flex-1 md:block" />
          <nav
            className="flex items-center gap-2 max-md:order-last max-md:w-full"
            aria-label={t('vendorPortal.nav.label')}
          >
            {primaryNav
              .filter((item) => item.ready)
              .map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} className={pill}>
                  {t(item.key)}
                </NavLink>
              ))}
          </nav>
          <div className="ml-auto flex items-center gap-2 md:ml-0">
            <span className="rounded-full bg-ink-950 px-3 py-[7px] text-xs font-semibold text-white">
              {t('vendorPortal.account')}
            </span>
            <NavLink
              to="/vendor/settings"
              aria-label={t('vendorPortal.accountSettings')}
              title={t('vendorPortal.accountSettings')}
              className="flex size-9 items-center justify-center rounded-full bg-emerald-500 text-[13px] font-bold text-white hover:bg-emerald-600"
            >
              {initialsOf(me.data?.name, principal?.email.slice(0, 1).toUpperCase())}
            </NavLink>
            <button
              type="button"
              aria-label={t('auth.signOut')}
              title={t('auth.signOut')}
              disabled={logout.isPending}
              onClick={() => void logout.mutateAsync().finally(() => navigate('/'))}
              className="flex size-9 items-center justify-center rounded-full border border-ink-200 bg-white text-ink-700 hover:bg-ink-100 disabled:opacity-50"
            >
              <LogOut className="size-4" aria-hidden />
            </button>
          </div>
        </div>
        {modules.length > 0 && <ModuleNav items={modules} />}
      </header>

      <main className="mx-auto w-full max-w-[1920px] flex-1 px-4 pb-16 pt-6 md:px-16">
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
    </div>
  );
}
