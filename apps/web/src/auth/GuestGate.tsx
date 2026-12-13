import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { RenodaLogo } from '../components/brand/RenodaLogo';

/** Screen 30 — "Sign in to continue" card (FR-ACC-08). Never onboarding, never an empty list. */
export function GuestGate({ feature }: { feature: 'rooms' | 'messages' | 'profile' | 'favorites' | 'checkout' }) {
  const { t } = useTranslation();
  const location = useLocation();
  const state = { returnTo: location.pathname + location.search };
  return (
    <div className="mx-auto mt-4 w-full max-w-[440px] rounded-[20px] bg-white p-5 ring-1 ring-ink-200 md:mt-16 md:p-8">
      <RenodaLogo size="lg" className="mb-5 text-ink-950" />
      <h1 className="text-xl font-semibold tracking-tight">{t('gate.title')}</h1>
      <p className="mt-1 text-sm text-ink-500">{t(`gate.${feature}.title`)}</p>
      <p className="mt-3 text-sm text-ink-700">{t('gate.body')}</p>
      <div className="mt-5 space-y-3">
        <Link
          to="/login"
          state={state}
          className="flex h-12 w-full items-center justify-center rounded-xl bg-emerald-500 text-[15px] font-semibold text-white hover:bg-emerald-600"
        >
          {t('auth.signIn')}
        </Link>
        <Link
          to="/register"
          state={state}
          className="flex h-12 w-full items-center justify-center rounded-xl border border-ink-200 bg-ink-50 text-[15px] font-semibold text-ink-950 hover:bg-ink-100"
        >
          {t('auth.register')}
        </Link>
      </div>
      <Link
        to="/"
        className="mt-4 inline-block text-sm text-ink-700 underline-offset-2 hover:underline"
      >
        {t('gate.keepBrowsing')}
      </Link>
    </div>
  );
}
