import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, isApiError, type TokenPair } from '../../api/client';
import { meQueryKey } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { LOGIN_NOTICE, loginStateOf } from '../../auth/loginState';
import { type MfaChallenge, mfaChallengeOf } from '../../auth/mfa.api';
import { Alert } from '../../components/ui/Alert';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';
import { MfaCodeStep, MfaEnrollStep } from '../auth/MfaSteps';

/** The role in an access token (the page only routes on it; the API checks the real thing on every call). */
function roleOf(accessToken: string): string | undefined {
  try {
    const part = accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    return (JSON.parse(atob(part)) as { role?: string }).role;
  } catch {
    return undefined;
  }
}

/** A non-admin account must not learn that its password was right: the same answer as a wrong password. */
const notAnAdmin = () => new ApiError({ statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' });

/** Close a session the console will not use (a customer or vendor account signed in on the admin host). Best effort. */
function discard(pair: TokenPair): void {
  void api('/auth/logout', { method: 'POST', body: {}, anonymous: true, headers: { authorization: `Bearer ${pair.accessToken}` } }).catch(() => undefined);
}

/** Where to go after signing in: the console page the guard sent us from, else its overview. */
function consoleTarget(returnTo: unknown): string {
  return typeof returnTo === 'string' && (returnTo === '/admin' || returnTo.startsWith('/admin/')) ? returnTo : '/admin';
}

function loginError(error: unknown, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (!isApiError(error)) return t('common.error');
  if (error.code === 'ADMIN_DISABLED') return t('login.adminDisabled');
  // A suspended customer/vendor account is "wrong credentials" here as well: nothing about other kinds of account.
  if (error.code === 'ACCOUNT_SUSPENDED') return t('apiErrors.INVALID_CREDENTIALS');
  return toErrorText(t, error, 'mfa');
}

/**
 * Sign-in page of the admin host (`admin.renoda.app`, subdomains-partner-admin.md 2.2; phase P6). Separate from the
 * consumer/vendor `LoginPage`: no "create account" link (admins join only by invitation), admin wording, and only an
 * admin session is kept. The second step (code from the authenticator app, a recovery code, or the first-time set-up)
 * is the same as on `LoginPage` (M2). This is presentation: the API binds roles to the host (P3a).
 */
export function AdminLoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const handed = loginStateOf(location.state);
  const target = consoleTarget(handed.returnTo);
  const [notice, setNotice] = useState(handed.notice);
  const setTokens = useAuthStore((s) => s.setTokens);
  const qc = useQueryClient();
  const [email, setEmail] = useState(handed.email ?? '');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [rejected, setRejected] = useState(false);

  // Tokens are looked at before they are stored, so a non-admin session never lands in this host's storage.
  const login = useMutation({
    mutationFn: (vars: { email: string; password: string }) =>
      api<TokenPair>('/auth/login', { method: 'POST', body: vars, anonymous: true }),
  });

  const accept = (pair: TokenPair): boolean => {
    if (roleOf(pair.accessToken) !== 'ADMIN') {
      discard(pair);
      return false;
    }
    setTokens(pair);
    void qc.invalidateQueries({ queryKey: meQueryKey });
    navigate(target, { replace: true });
    return true;
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setRejected(false);
    setNotice(undefined);
    const pair = await login.mutateAsync({ email, password }).catch((error: unknown) => {
      setChallenge(mfaChallengeOf(error));
      return null;
    });
    if (pair && !accept(pair)) setRejected(true);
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
  const finishMfa = (pair: TokenPair) => {
    if (accept(pair)) return;
    restart();
    setRejected(true);
  };

  if (challenge) {
    const Step = challenge.kind === 'code' ? MfaCodeStep : MfaEnrollStep;
    return (
      <div className="space-y-4" data-testid="admin-login">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Step key={challenge.ticket} ticket={challenge.ticket} onDone={finishMfa} onRestart={restart} onBack={otherAccount} />
      </div>
    );
  }

  const error = rejected ? notAnAdmin() : login.isError && !mfaChallengeOf(login.error) ? login.error : null;

  return (
    <form onSubmit={onSubmit} className="space-y-4" data-testid="admin-login">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('adminLogin.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('adminLogin.subtitle')}</p>
      </div>
      {notice && <Alert>{t(LOGIN_NOTICE[notice])}</Alert>}
      {error && <Alert tone="danger">{loginError(error, t)}</Alert>}
      <Field
        label={t('fields.email')}
        type="email"
        autoComplete="username"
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
      <p>
        <Link to="/forgot-password" className="text-sm text-emerald-600 underline-offset-2 hover:underline">
          {t('login.forgot')}
        </Link>
      </p>
      <p className="text-xs text-ink-500">{t('adminLogin.inviteOnly')}</p>
    </form>
  );
}
