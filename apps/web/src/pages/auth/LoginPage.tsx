import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError, type TokenPair } from '../../api/client';
import { meQueryKey, useLogin } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { type MfaChallenge, mfaChallengeOf } from '../../auth/mfa.api';
import { Alert } from '../../components/ui/Alert';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';
import { MfaCodeStep, MfaEnrollStep } from './MfaSteps';

/** A suspended account (A24) or a disabled admin (A14) is told why, in the page's language. */
function loginError(error: unknown, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (!isApiError(error)) return t('common.error');
  if (error.code === 'ACCOUNT_SUSPENDED') {
    const until = (error.details as { until?: string | null } | undefined)?.until;
    return until
      ? t('login.suspendedUntil', { date: new Date(until).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }) })
      : t('login.suspended');
  }
  if (error.code === 'ADMIN_DISABLED') return t('login.adminDisabled');
  return toErrorText(t, error, 'mfa');
}

/** Screen 01 — Login [FR-ACC-03]. Order on screen: Log in · Create account · Forgot password. */
export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo ?? '/';
  const login = useLogin();
  const setTokens = useAuthStore((s) => s.setTokens);
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // M2: after the password, an account with a sign-in code (or an admin who must set one up) continues here.
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);

  const go = (pair: TokenPair) => {
    // Vendors land on their portal, admins on the console, everyone else where they came from.
    const role = JSON.parse(atob(pair.accessToken.split('.')[1]!)).role as string;
    navigate(role === 'VENDOR_USER' ? '/vendor' : role === 'ADMIN' ? '/admin' : returnTo, {
      replace: true,
    });
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const pair = await login.mutateAsync({ email, password }).catch((error: unknown) => {
      setChallenge(mfaChallengeOf(error));
      return null;
    });
    if (pair) go(pair);
  };

  const finishMfa = (pair: TokenPair) => {
    setTokens(pair);
    void qc.invalidateQueries({ queryKey: meQueryKey });
    go(pair);
  };
  const restart = () => {
    setChallenge(null);
    setPassword('');
    login.reset();
  };

  if (challenge) {
    const Step = challenge.kind === 'code' ? MfaCodeStep : MfaEnrollStep;
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Step key={challenge.ticket} ticket={challenge.ticket} onDone={finishMfa} onRestart={restart} />
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('login.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('login.subtitle')}</p>
      </div>
      {login.isError && !mfaChallengeOf(login.error) && (
        <Alert tone="danger">
          {loginError(login.error, t)}
        </Alert>
      )}
      <Field
        label={t('fields.email')}
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <Field
        label={t('fields.password')}
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Button type="submit" block loading={login.isPending}>
        {t('auth.signIn')}
      </Button>
      <Link
        to="/register"
        state={{ returnTo }}
        className="flex h-12 w-full items-center justify-center rounded-xl border border-ink-200 bg-ink-50 text-[15px] font-semibold hover:bg-ink-100"
      >
        {t('auth.register')}
      </Link>
      <p>
        <Link
          to="/forgot-password"
          className="text-sm text-emerald-600 underline-offset-2 hover:underline"
        >
          {t('login.forgot')}
        </Link>
      </p>
    </form>
  );
}
