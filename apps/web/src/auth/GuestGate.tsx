import { Sofa } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

/** Screen 30 — "My Rooms needs an account" (FR-ACC-08). Never onboarding, never an empty list. */
export function GuestGate({ feature }: { feature: 'rooms' | 'messages' | 'profile' }) {
  const { t } = useTranslation();
  const location = useLocation();
  const state = { returnTo: location.pathname + location.search };
  const primary =
    'flex h-12 w-full items-center justify-center rounded-xl bg-ink-950 text-[15px] font-semibold text-ink-50 hover:bg-ink-900';
  const secondary =
    'flex h-12 w-full items-center justify-center rounded-xl border border-ink-300 bg-white text-[15px] font-semibold text-ink-950 hover:bg-ink-100';
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center py-16 text-center">
      <div className="flex size-24 items-center justify-center rounded-full bg-ink-100 text-ink-500">
        <Sofa className="size-10" aria-hidden />
      </div>
      <h1 className="mt-6 text-2xl font-semibold tracking-tight">{t(`gate.${feature}.title`)}</h1>
      <p className="mt-3 text-ink-700">{t('gate.body')}</p>
      <div className="mt-8 w-full space-y-3">
        <Link to="/login" state={state} className={primary}>
          {t('auth.signIn')}
        </Link>
        <Link to="/register" state={state} className={secondary}>
          {t('auth.register')}
        </Link>
        <Link to="/" className="block pt-2 text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('gate.keepBrowsing')}
        </Link>
      </div>
    </div>
  );
}
