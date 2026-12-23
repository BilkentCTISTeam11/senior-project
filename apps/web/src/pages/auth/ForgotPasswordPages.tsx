import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { isApiError } from '../../api/client';
import { useForgotPassword, useResetPassword } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';

/** Screens 27–29 — Forgot password [FR-ACC-05]. */
export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const forgot = useForgotPassword();
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const sent = await forgot.mutateAsync(email).then(
      () => true,
      () => false,
    );
    if (!sent) return;
    navigate('/forgot-password/sent', { state: { email } });
  };
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('forgot.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('forgot.body')}</p>
      </div>
      {forgot.isError && (
        <Alert tone="danger">
          {toErrorText(t, forgot.error)}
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
      <Button type="submit" block loading={forgot.isPending}>
        {t('forgot.send')}
      </Button>
      <p>
        <Link to="/login" className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('common.back')}
        </Link>
      </p>
    </form>
  );
}

export function ForgotPasswordSentPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const email = (location.state as { email?: string } | null)?.email;
  const forgot = useForgotPassword();
  return (
    <div className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('forgot.sentTitle')}</h1>
        <p className="mt-1 text-sm text-ink-500">
          {email ? t('forgot.sentBody', { email }) : t('forgot.sentBodyGeneric')}
        </p>
      </div>
      {forgot.isSuccess && <Alert tone="success">{t('forgot.resent')}</Alert>}
      {forgot.isError && (
        <Alert tone="danger">
          {toErrorText(t, forgot.error)}
        </Alert>
      )}
      <a
        href="mailto:"
        className="flex h-12 w-full items-center justify-center rounded-xl bg-emerald-500 text-[15px] font-semibold text-white hover:bg-emerald-600"
      >
        {t('forgot.openMail')}
      </a>
      {email ? (
        <button
          type="button"
          onClick={() => forgot.mutate(email)}
          disabled={forgot.isPending}
          className="text-sm text-ink-700 underline-offset-2 hover:underline"
        >
          {t('forgot.resend')}
        </button>
      ) : (
        <Link
          to="/forgot-password"
          className="text-sm text-ink-700 underline-offset-2 hover:underline"
        >
          {t('forgot.requestNew')}
        </Link>
      )}
      <p>
        <Link to="/login" className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('common.back')}
        </Link>
      </p>
    </div>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token');
  const reset = useResetPassword();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const mismatch = repeat.length > 0 && password !== repeat;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!token || password !== repeat) return;
    reset.mutate({ token, password });
  };
  if (!token)
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Alert tone="danger">{t('reset.missingToken')}</Alert>
        <Link
          to="/forgot-password"
          className="text-sm text-ink-700 underline-offset-2 hover:underline"
        >
          {t('forgot.requestNew')}
        </Link>
      </div>
    );
  if (reset.isSuccess)
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Alert tone="success">{t('reset.success')}</Alert>
        <Link
          to="/login"
          className="flex h-12 w-full items-center justify-center rounded-xl bg-emerald-500 text-white"
        >
          {t('auth.signIn')}
        </Link>
      </div>
    );
  if (reset.isError && isApiError(reset.error) && reset.error.code === 'TOKEN_INVALID')
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Alert tone="danger">{t('reset.expired')}</Alert>
        <Link
          to="/forgot-password"
          className="text-sm text-ink-700 underline-offset-2 hover:underline"
        >
          {t('forgot.requestNew')}
        </Link>
      </div>
    );
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <h1 className="text-xl font-semibold tracking-tight">{t('reset.title')}</h1>
      {reset.isError && (
        <Alert tone="danger">
          {toErrorText(t, reset.error)}
        </Alert>
      )}
      <Field
        label={t('reset.password')}
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        hint={t('fields.passwordHint')}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Field
        label={t('reset.repeat')}
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        error={mismatch ? t('reset.mismatch') : undefined}
        value={repeat}
        onChange={(e) => setRepeat(e.target.value)}
      />
      <Button type="submit" block disabled={mismatch} loading={reset.isPending}>
        {t('reset.save')}
      </Button>
      <p>
        <Link to="/login" className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('auth.signIn')}
        </Link>
      </p>
    </form>
  );
}
