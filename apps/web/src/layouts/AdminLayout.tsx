import { User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';

/** Admin console shell. Only vendor approval ships in the First Increment (FR-ADM-01). */
export function AdminLayout() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-20 border-b border-ink-200 bg-ink-50/95 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-[1920px] items-center gap-4 px-4 md:h-[72px] md:px-8">
          <NavLink to="/" className="text-xl font-bold tracking-tight text-emerald-500 md:text-2xl">
            {t('app.name')}
          </NavLink>
          <span className="rounded-full bg-ink-950 px-2 py-0.5 text-xs font-medium text-ink-50">
            {t('nav.admin')}
          </span>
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
