import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { isApiError } from '../../api/client';
import { useAcceptAdminInvite, useAdminInviteInfo } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';

/** A14: someone invited to the admin team follows the e-mail, chooses a password and lands in the console. */
export function AdminInvitePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token');
  const info = useAdminInviteInfo(token);
  const accept = useAcceptAdminInvite();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const mismatch = repeat.length > 0 && password !== repeat;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!token || password !== repeat) return;
    accept.mutate({ token, password }, { onSuccess: () => navigate('/admin', { replace: true }) });
  };

  if (!token || info.isError)
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Alert tone="danger">{t('adminInvite.invalid')}</Alert>
        <p className="text-sm text-ink-700">{t('adminInvite.invalidHint')}</p>
        <Link to="/login" className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('auth.signIn')}
        </Link>
      </div>
    );

  if (info.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <h1 className="text-xl font-semibold tracking-tight">{t('adminInvite.title')}</h1>
      <p className="text-sm text-ink-700">{t('adminInvite.intro', { name: info.data.name, email: info.data.email, role: t(`admin.roles.${info.data.role}`) })}</p>
      {accept.isError && (
        <Alert tone="danger">
          {isApiError(accept.error) && accept.error.code === 'EMAIL_TAKEN' ? t('adminInvite.emailTaken') : toErrorText(t, accept.error)}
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
      <Button type="submit" block disabled={mismatch} loading={accept.isPending}>
        {t('adminInvite.join')}
      </Button>
    </form>
  );
}
