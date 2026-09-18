import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { useRegisterUser } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { Field } from '../../components/ui/Field';

/** Screen 31 — Register · End user [FR-ACC-01]. Account is active immediately; e-mail verification is sent. */
export function RegisterUserPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo ?? '/';
  const register = useRegisterUser();
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    privacy: false,
    marketing: false,
  });
  const set =
    (k: keyof typeof form) =>
    (e: { target: { value: string; checked?: boolean; type?: string } }) =>
      setForm((f) => ({
        ...f,
        [k]: e.target.type === 'checkbox' ? Boolean(e.target.checked) : e.target.value,
      }));

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.privacy) return;
    const ok = await register
      .mutateAsync({
        name: form.name,
        email: form.email,
        password: form.password,
        privacyConsent: true,
        marketingConsent: form.marketing,
      })
      .catch(() => null);
    if (ok) navigate(returnTo, { replace: true });
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">{t('auth.register')}</h1>
      {register.isError && (
        <Alert tone="danger">
          {isApiError(register.error) ? register.error.message : t('common.error')}
        </Alert>
      )}
      <Field
        label={t('fields.name')}
        autoComplete="name"
        required
        minLength={2}
        value={form.name}
        onChange={set('name')}
      />
      <Field
        label={t('fields.email')}
        type="email"
        autoComplete="email"
        required
        value={form.email}
        onChange={set('email')}
      />
      <Field
        label={t('fields.password')}
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        hint={t('fields.passwordHint')}
        value={form.password}
        onChange={set('password')}
      />
      <Checkbox required checked={form.privacy} onChange={set('privacy')}>
        {t('register.privacyPrefix')}{' '}
        <Link to="/privacy" className="underline">
          {t('register.privacyLink')}
        </Link>
      </Checkbox>
      <Checkbox checked={form.marketing} onChange={set('marketing')} muted>
        {t('register.marketing')}
      </Checkbox>
      <Button type="submit" block loading={register.isPending}>
        {t('auth.register')}
      </Button>
      <p className="text-xs text-ink-500">{t('register.user.note')}</p>
      <p className="text-sm text-ink-500">
        <Link
          to="/register"
          state={location.state}
          className="font-semibold text-emerald-600 underline-offset-2 hover:underline"
        >
          {t('register.changeType')}
        </Link>
      </p>
    </form>
  );
}
