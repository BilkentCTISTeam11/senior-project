import { ChevronRight, Store, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { PageHeader } from '../../components/ui/PageHeader';

/** Screen 26 — Create account · choose type [FR-ACC-01, FR-ACC-02]: two distinct paths. */
export function RegisterChoicePage() {
  const { t } = useTranslation();
  const location = useLocation();
  const options = [
    { to: '/register/user', icon: User, title: t('register.user.title'), body: t('register.user.body') },
    { to: '/register/vendor', icon: Store, title: t('register.vendor.title'), body: t('register.vendor.body') },
  ];
  return (
    <div>
      <PageHeader title={t('auth.register')} back="/login" />
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">{t('register.choose')}</h1>
      <div className="space-y-3">
        {options.map(({ to, icon: Icon, title, body }) => (
          <Link
            key={to}
            to={to}
            state={location.state}
            className="flex items-center gap-4 rounded-card border border-ink-200 bg-white p-4 hover:bg-ink-50"
          >
            <span className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-700">
              <Icon className="size-5" aria-hidden />
            </span>
            <span className="flex-1">
              <span className="block text-[15px] font-semibold">{title}</span>
              <span className="block text-sm text-ink-500">{body}</span>
            </span>
            <ChevronRight className="size-4 text-ink-300" aria-hidden />
          </Link>
        ))}
      </div>
    </div>
  );
}
