import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useAdminMe } from '../admin/access.api';
import { adminQuickLinks, navTarget } from '../admin/nav';
import { useMe } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';
import { cn } from '../lib/cn';

function initialsOf(name?: string, fallback = 'A'): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  return (parts[0]![0]! + (parts.length > 1 ? parts[parts.length - 1]![0]! : '')).toLocaleUpperCase(
    'tr',
  );
}

const quickLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    'whitespace-nowrap rounded-full px-3 py-[7px] text-xs font-semibold transition-colors',
    isActive ? 'bg-white text-ink-900' : 'bg-ink-900 text-ink-100 hover:bg-ink-700',
  );

/**
 * Admin console shell (Figma "Header — Admin"): dark bar with the ADMIN chip, quick links and the admin's
 * initials. The section tabs live under each page title (AdminPage). The API checks admin rights live on
 * every request; RequireRole only keeps other roles out of the client routes.
 */
export function AdminLayout() {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const me = useMe();
  const adminMe = useAdminMe();
  const links = adminQuickLinks.filter((item) => navTarget(item, adminMe.data?.areas) !== null);

  return (
    <div className="flex min-h-full flex-col bg-ink-50">
      <header className="sticky top-0 z-20 bg-ink-950">
        <div className="mx-auto flex min-h-[72px] w-full max-w-[1920px] flex-wrap items-center gap-x-[22px] gap-y-2 px-4 py-3 md:px-8">
          <NavLink to="/" className="text-[25px] font-bold tracking-tight text-white">
            {t('app.name').toLowerCase()}
          </NavLink>
          <span className="rounded-full bg-copper-100 px-3 py-[7px] text-xs font-semibold text-ink-900">
            {t('admin.badge')}
          </span>
          <div className="hidden h-px flex-1 bg-ink-900 md:block" />
          <nav
            aria-label={t('admin.nav.quick')}
            className="flex items-center gap-2 max-md:order-last max-md:w-full max-md:overflow-x-auto"
          >
            {links.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className={quickLink}>
                {t(item.key)}
              </NavLink>
            ))}
          </nav>
          <NavLink
            to="/profile"
            aria-label={t('nav.profile')}
            title={t('nav.profile')}
            className="ml-auto flex size-9 items-center justify-center rounded-full bg-copper-500 text-xs font-semibold text-white hover:bg-copper-600 md:ml-0"
          >
            {initialsOf(me.data?.name, principal?.email.slice(0, 1).toUpperCase())}
          </NavLink>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1920px] flex-1 px-4 pb-16 pt-6 md:px-16">
        <Outlet />
      </main>
    </div>
  );
}
