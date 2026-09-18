import { User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { cn } from '../lib/cn';

const nav = [
  { to: '/vendor', key: 'vendorProducts.nav.dashboard', end: true },
  { to: '/vendor/products', key: 'vendorProducts.nav.products', end: false },
  { to: '/vendor/inbox', key: 'vendor.inbox', end: false },
];

/** Vendor portal shell (web-only per FR-VND-14): the Figma header with portal navigation instead of search. */
export function VendorLayout() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-20 border-b border-ink-200 bg-ink-50/95 backdrop-blur">
        <div className="mx-auto flex min-h-14 w-full max-w-[1920px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 md:h-[72px] md:gap-8 md:px-8 md:py-0">
          <NavLink to="/" className="text-xl font-bold tracking-tight text-emerald-500 md:text-2xl">
            {t('app.name')}
          </NavLink>
          <span className="rounded-full bg-copper-100 px-2 py-0.5 text-xs font-medium text-copper-600">
            {t('nav.vendorPortal')}
          </span>
          <nav
            className="flex items-center gap-1 md:ml-2"
            aria-label={t('vendorProducts.nav.label')}
          >
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'rounded-full px-3 py-1.5 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-100',
                    isActive && 'bg-emerald-100 text-emerald-600',
                  )
                }
              >
                {t(item.key)}
              </NavLink>
            ))}
          </nav>
          <NavLink
            to="/profile"
            aria-label={t('nav.profile')}
            title={t('nav.profile')}
            className="ml-auto flex size-10 items-center justify-center rounded-full border border-ink-200 bg-ink-50 text-ink-950 hover:bg-ink-100"
          >
            <User className="size-[18px]" aria-hidden />
          </NavLink>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1920px] flex-1 px-4 py-6 md:px-16">
        <Outlet />
      </main>
    </div>
  );
}
