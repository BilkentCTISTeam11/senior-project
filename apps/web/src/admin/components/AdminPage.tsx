import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation } from 'react-router';
import { cn } from '../../lib/cn';
import { useAdminMe } from '../access.api';
import { adminTabs, navTarget } from '../nav';

/**
 * Admin sections as a row of buttons fixed to the bottom of the screen (the vendor portal's pattern); the current
 * section is filled. Only sections the admin's role covers are shown. It scrolls sideways when it does not fit, and
 * the page keeps bottom padding so nothing sits under it.
 */
export function AdminBottomNav() {
  const { t } = useTranslation();
  const me = useAdminMe();
  const { pathname } = useLocation();
  const tabs = adminTabs.flatMap((tab) => {
    const to = navTarget(tab, me.data?.areas);
    return to ? [{ ...tab, to }] : [];
  });
  return (
    <nav
      aria-label={t('admin.nav.sections')}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
    >
      <ul className="mx-auto flex w-full max-w-[1920px] justify-center-safe gap-1 overflow-x-auto px-2 py-2 md:px-8 [scrollbar-width:none]">
        {tabs.map(({ to, key, end, also, Icon }) => (
          <li key={to} className="shrink-0">
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  'flex min-w-[84px] flex-col items-center gap-1 rounded-xl px-3 py-1.5 text-[11px] font-semibold transition-colors',
                  isActive || also?.some((p) => pathname.startsWith(p))
                    ? 'bg-copper-500 text-white'
                    : 'text-ink-700 hover:bg-ink-100',
                )
              }
            >
              {Icon && <Icon className="size-5" aria-hidden />}
              {t(key)}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Page frame of every admin screen: 28 px title, subtitle, actions on the right, a section sub-nav. */
export function AdminPage({
  title,
  description,
  actions,
  subNav,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  subNav?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const me = useAdminMe();
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center gap-4">
        {/* Full width on phones so the description is not squeezed beside the actions. */}
        <div className="w-full min-w-0 space-y-1.5 md:w-auto md:flex-1">
          <h1 className="text-[28px] font-bold leading-tight text-ink-950">{title}</h1>
          {description && <p className="text-sm text-ink-500">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2.5">{actions}</div>}
      </header>
      {me.data?.readOnly && (
        <p role="status" className="rounded-xl border border-ink-200 bg-white px-4 py-3 text-[13px] text-ink-700">
          {t('admin.access.readOnly')}
        </p>
      )}
      {subNav}
      {children}
    </div>
  );
}
