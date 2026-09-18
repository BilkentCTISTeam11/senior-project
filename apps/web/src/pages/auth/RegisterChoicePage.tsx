import { Store, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

/** Screen 26 — Create account · choose type [FR-ACC-01, FR-ACC-02]: two distinct paths. */
export function RegisterChoicePage() {
  const { t } = useTranslation();
  const location = useLocation();
  const options = [
    {
      to: '/register/user',
      icon: User,
      title: t('register.user.title'),
      body: t('register.user.body'),
    },
    {
      to: '/register/vendor',
      icon: Store,
      title: t('register.vendor.title'),
      body: t('register.vendor.body'),
    },
  ];
  return (
    <div>
      <h1 className="mb-4 text-xl font-semibold tracking-tight">{t('register.chooseTitle')}</h1>
      <div className="space-y-3">
        {options.map(({ to, icon: Icon, title, body }) => (
          <Link
            key={to}
            to={to}
            state={location.state}
            className="flex items-center gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 transition-colors hover:border-emerald-500 hover:bg-white"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
              <Icon className="size-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{title}</span>
              <span className="block text-sm text-ink-500">{body}</span>
            </span>
          </Link>
        ))}
      </div>
      <p className="mt-6 text-sm text-ink-500">
        {t('register.haveAccount')}{' '}
        <Link
          to="/login"
          state={location.state}
          className="font-semibold text-emerald-600 underline-offset-2 hover:underline"
        >
          {t('auth.signIn')}
        </Link>
      </p>
    </div>
  );
}
