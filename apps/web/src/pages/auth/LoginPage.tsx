import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError, type TokenPair } from '../../api/client';
import { meQueryKey, useLogin, useLogout } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { LOGIN_NOTICE, loginStateOf } from '../../auth/loginState';
import { type MfaChallenge, mfaChallengeOf } from '../../auth/mfa.api';
import { isWrongSurface, WrongSurfaceNotice, wrongSurfaceTarget } from '../../auth/WrongSurfaceNotice';
import { Alert } from '../../components/ui/Alert';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';
import { leave, roleAllowedOn } from '../../surface/crossSurface';
import { currentSurface, surfaceUrl } from '../../surface/surface';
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

/**
 * Screen 01 — Login [FR-ACC-03]. Order on screen: Log in · Create account · Forgot password.
 * On the partner host (P5) it is the vendor sign-in: vendor copy, and "create account" opens the vendor application.
 */
export function LoginPage() {
  const { t } = useTranslation();
  const surface = currentSurface();
  const partner = surface === 'partner';
  const navigate = useNavigate();
  const location = useLocation();
  const handed = loginStateOf(location.state);
  const returnTo = handed.returnTo ?? '/';
  const [notice, setNotice] = useState(handed.notice);
  const login = useLogin();
  const logout = useLogout();
  // An account that belongs on another host signed in anyway (the API enforces this only once P3a is switched on).
  const [refused, setRefused] = useState<'wrong-surface' | 'invalid' | null>(null);
  const setTokens = useAuthStore((s) => s.setTokens);
  const qc = useQueryClient();
  const [email, setEmail] = useState(handed.email ?? '');
  const [password, setPassword] = useState('');
  // M2: after the password, an account with a sign-in code (or an admin who must set one up) continues here.
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);

  const go = (pair: TokenPair) => {
    // Vendors land on their portal, admins on the console, everyone else where they came from.
    const role = JSON.parse(atob(pair.accessToken.split('.')[1]!)).role as string;
    if (!roleAllowedOn(surface, role)) {
      // No session on the wrong host. An admin is told only that the sign-in failed, so the admin host is not revealed.
      logout.mutate();
      setChallenge(null);
      setPassword('');
      setRefused(role === 'ADMIN' ? 'invalid' : 'wrong-surface');
      return;
    }
    const target = role === 'VENDOR_USER' ? surfaceUrl('partner', '/vendor') : role === 'ADMIN' ? surfaceUrl('admin', '/admin') : returnTo;
    leave(target, navigate, { replace: true });
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setRefused(null);
    setNotice(undefined);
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
  const otherAccount = () => {
    setEmail('');
    restart();
  };

  if (challenge) {
    const Step = challenge.kind === 'code' ? MfaCodeStep : MfaEnrollStep;
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Step key={challenge.ticket} ticket={challenge.ticket} onDone={finishMfa} onRestart={restart} onBack={otherAccount} />
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{partner ? t('partner.login.title') : t('login.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{partner ? t('partner.login.subtitle') : t('login.subtitle')}</p>
      </div>
      {notice && <Alert>{t(LOGIN_NOTICE[notice])}</Alert>}
      {refused === 'wrong-surface' ? (
        <WrongSurfaceNotice target={wrongSurfaceTarget(null, surface)} />
      ) : refused === 'invalid' ? (
        <Alert tone="danger">{t('apiErrors.INVALID_CREDENTIALS')}</Alert>
      ) : (
        login.isError &&
        !mfaChallengeOf(login.error) &&
        (isWrongSurface(login.error) ? (
          <WrongSurfaceNotice target={wrongSurfaceTarget(login.error, surface)} />
        ) : (
          <Alert tone="danger">{loginError(login.error, t)}</Alert>
        ))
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
        {partner ? t('partner.login.apply') : t('auth.register')}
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
