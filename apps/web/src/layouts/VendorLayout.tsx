import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { cn } from '../lib/cn';

/** Vendor portal shell (web-only per FR-VND-14). Role gating is added with the auth module. */
export function VendorLayout() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-col">
      <header className="border-b border-ink-200 bg-white">
        <div className="mx-auto flex min-h-14 w-full max-w-6xl flex-wrap items-center gap-x-4 px-4 py-2">
          <NavLink to="/" className="text-lg font-semibold tracking-tight">
            {t('app.name')}
          </NavLink>
          <span className="rounded-full bg-accent-100 px-2 py-0.5 text-xs font-medium text-accent-600">
            {t('nav.vendorPortal')}
          </span>
          <nav
            className="ml-auto flex items-center gap-1"
            aria-label={t('vendorProducts.nav.label')}
          >
            <NavLink
              to="/vendor"
              end
              className={({ isActive }) =>
                cn(
                  'rounded-lg px-3 py-2 text-sm font-medium text-ink-700 hover:bg-ink-100',
                  isActive && 'bg-ink-100 text-ink-950',
                )
              }
            >
              {t('vendorProducts.nav.dashboard')}
            </NavLink>
            <NavLink
              to="/vendor/products"
              className={({ isActive }) =>
                cn(
                  'rounded-lg px-3 py-2 text-sm font-medium text-ink-700 hover:bg-ink-100',
                  isActive && 'bg-ink-100 text-ink-950',
                )
              }
            >
              {t('vendorProducts.nav.products')}
            </NavLink>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
