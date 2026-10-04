import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation } from 'react-router';
import { cn } from '../../lib/cn';
import { useAdminMe } from '../access.api';
import { adminTabs, navTarget } from '../nav';

/** Figma admin tab bar: a white strip of section tabs under the page title, the current one copper-tinted. */
export function AdminTabs() {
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
      className="flex gap-1 overflow-x-auto rounded-xl border border-ink-200 bg-white p-1.5 [scrollbar-width:none]"
    >
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) =>
            cn(
              'whitespace-nowrap rounded-lg px-5 py-2 text-xs font-medium text-ink-700 transition-colors hover:bg-ink-100',
              (isActive || tab.also?.some((p) => pathname.startsWith(p))) && 'bg-copper-100 font-semibold text-ink-900 hover:bg-copper-100',
            )
          }
        >
          {t(tab.key)}
        </NavLink>
      ))}
    </nav>
  );
}

/** Page frame of every admin screen: 28 px title, subtitle, actions on the right, the tab bar, a section sub-nav. */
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
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="text-[28px] font-bold leading-tight text-ink-950">{title}</h1>
          {description && <p className="text-sm text-ink-500">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2.5">{actions}</div>}
      </header>
      <AdminTabs />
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
