import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { useLogin } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';

/** Screen 01 — Login [FR-ACC-03]. Order on screen: Log in · Create account · Forgot password. */
export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo ?? '/';
  const login = useLogin();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const pair = await login.mutateAsync({ email, password }).catch(() => null);
    if (!pair) return;
    // Vendors land on their portal, admins on the console, everyone else where they came from.
    const role = JSON.parse(atob(pair.accessToken.split('.')[1]!)).role as string;
    navigate(role === 'VENDOR_USER' ? '/vendor' : role === 'ADMIN' ? '/admin' : returnTo, { replace: true });
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="flex size-20 items-center justify-center rounded-xl bg-ink-100 text-lg font-semibold text-ink-700">
        {t('app.name')}
      </div>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('login.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('login.subtitle')}</p>
      </div>
      {login.isError && (
        <Alert tone="danger">{isApiError(login.error) ? login.error.message : t('common.error')}</Alert>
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
        className="flex h-12 w-full items-center justify-center rounded-xl border border-ink-300 bg-white text-[15px] font-semibold hover:bg-ink-100"
      >
        {t('auth.register')}
      </Link>
      <p className="text-center">
        <Link to="/forgot-password" className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('login.forgot')}
        </Link>
      </p>
    </form>
  );
}
