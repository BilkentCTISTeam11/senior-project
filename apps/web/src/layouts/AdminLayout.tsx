import { isEmbedded } from '../embed/host';
import { LogOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { AdminBottomNav } from '../admin/components/AdminPage';
import { RenodaIcon, RenodaLogo } from '../components/brand/RenodaLogo';
import { useLogout, useMe } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';
import { currentSurface, surfaceUrl } from '../surface/surface';

/**
 * Where sign-out leads (subdomains-partner-admin.md 2.4; phase P6). On the admin host there is no storefront: its own sign-in
 * page. Everywhere else (and on every host while VITE_SURFACE_HOSTS is unset) `/`, as before.
 */
function adminLogoutTarget(): string {
  return currentSurface() === 'admin' ? surfaceUrl('admin', '/login') : '/';
}

function initialsOf(name?: string, fallback = 'A'): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  return (parts[0]![0]! + (parts.length > 1 ? parts[parts.length - 1]![0]! : '')).toLocaleUpperCase(
    'tr',
  );
}

/**
 * Admin console shell (Figma "Header — Admin"): dark bar with the ADMIN chip, the admin's initials (profile settings) and
 * sign-out. Every section, the activity log included, is in the bottom bar (AdminBottomNav), as in the vendor portal.
 * Admin accounts have no customer side, so nothing here leads to the storefront. The API checks admin rights live
 * on every request; RequireRole only keeps other roles out of the client routes.
 */
export function AdminLayout() {
  const embedded = isEmbedded();
  const { t } = useTranslation();
  const principal = usePrincipal();
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();

  return (
    <div className="flex min-h-full flex-col bg-ink-50">
      {!embedded && <header className="sticky top-0 z-20 bg-ink-950">
        <div className="mx-auto flex min-h-[72px] w-full max-w-[1920px] items-center gap-[22px] px-4 py-3 md:px-8">
          <NavLink to="/admin" aria-label={t('app.name')} className="flex items-center gap-2 text-white">
            <RenodaIcon size="lg" tone="current" />
            <RenodaLogo size="lg" />
          </NavLink>
          <span className="rounded-full bg-copper-100 px-3 py-[7px] text-xs font-semibold text-ink-900">
            {t('admin.badge')}
          </span>
          <div className="flex-1" />
          <NavLink
            to="/admin/account"
            aria-label={t('admin.profile.title')}
            title={t('admin.profile.title')}
            className="flex size-9 items-center justify-center rounded-full bg-copper-500 text-xs font-semibold text-white hover:bg-copper-600"
          >
            {initialsOf(me.data?.name, principal?.email.slice(0, 1).toUpperCase())}
          </NavLink>
          <button
            type="button"
            aria-label={t('auth.signOut')}
            title={t('auth.signOut')}
            disabled={logout.isPending}
            onClick={() => void logout.mutateAsync().finally(() => navigate(adminLogoutTarget()))}
            className="flex size-9 items-center justify-center rounded-full border border-ink-700 text-ink-100 hover:bg-ink-900 disabled:opacity-50"
          >
            <LogOut className="size-4" aria-hidden />
          </button>
        </div>
      </header>}
      <main className={`mx-auto w-full max-w-[1920px] flex-1 px-4 pt-6 md:px-16 ${embedded ? 'pb-6' : 'pb-32'}`}>
        <Outlet />
      </main>
      {!embedded && <AdminBottomNav />}
    </div>
  );
}
