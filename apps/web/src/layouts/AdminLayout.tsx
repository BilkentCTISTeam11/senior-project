import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';

/** Admin console shell. Only vendor approval ships in the First Increment (FR-ADM-01). */
export function AdminLayout() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-col">
      <header className="border-b border-ink-200 bg-ink-900 text-ink-50">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-4 px-4">
          <NavLink to="/" className="text-lg font-semibold tracking-tight">
            {t('app.name')}
          </NavLink>
          <span className="rounded-full bg-ink-700 px-2 py-0.5 text-xs font-medium">
            {t('nav.admin')}
          </span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
