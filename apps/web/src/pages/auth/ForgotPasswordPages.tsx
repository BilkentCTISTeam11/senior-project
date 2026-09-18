import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { BrandMark } from '../../components/ui/BrandMark';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';

/**
 * Screens 27–29 — Forgot password [FR-ACC-05]. The API has no reset endpoint yet, so these are the
 * designed screens wired as a UI-only flow: request → "check your e-mail" → new password.
 */
export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    navigate('/forgot-password/sent', { state: { email } });
  };
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <BrandMark className="mb-6" />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('forgot.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('forgot.body')}</p>
      </div>
      <Field
        label={t('fields.email')}
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <Button type="submit" block>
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
  const email = (location.state as { email?: string } | null)?.email ?? 'ornek@eposta.com';
  const [resent, setResent] = useState(false);
  return (
    <div className="space-y-4">
      <BrandMark className="mb-6" />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('forgot.sentTitle')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('forgot.sentBody', { email })}</p>
      </div>
      {resent && <Alert tone="info">{t('forgot.notAvailable')}</Alert>}
      <a
        href="mailto:"
        className="flex h-12 w-full items-center justify-center rounded-xl bg-emerald-500 text-[15px] font-semibold text-white hover:bg-emerald-600"
      >
        {t('forgot.openMail')}
      </a>
      <button
        type="button"
        onClick={() => setResent(true)}
        className="text-sm text-ink-700 underline-offset-2 hover:underline"
      >
        {t('forgot.resend')}
      </button>
    </div>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const mismatch = repeat.length > 0 && password !== repeat;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mismatch) return;
    setSubmitted(true);
  };
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <BrandMark className="mb-6" />
      <h1 className="text-xl font-semibold tracking-tight">{t('reset.title')}</h1>
      {submitted && <Alert tone="info">{t('forgot.notAvailable')}</Alert>}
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
      <Button type="submit" block disabled={mismatch}>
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
