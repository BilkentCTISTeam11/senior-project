import { type FormEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { isApiError } from '../../api/client';
import { useAcceptAdminInvite, useAdminInviteInfo } from '../../auth/auth.api';
import { type LoginState } from '../../auth/loginState';
import { type MfaChallenge, mfaChallengeOf } from '../../auth/mfa.api';
import { Alert } from '../../components/ui/Alert';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';
import { SurfaceLink } from '../../surface/crossSurface';
import { InviteMfaStep } from './InviteMfaStep';

/** A14: someone invited to the admin team follows the e-mail, chooses a password, sets the sign-in code up if one is required and lands in the console. */
export function AdminInvitePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token');
  const info = useAdminInviteInfo(token);
  const accept = useAcceptAdminInvite();
  // A ref: a double click comes before the next render, and the second request would find the invitation used up.
  const sending = useRef(false);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  // The account exists from here on (GENEL-01): its second step, or `elsewhere` when that cannot be done on this host.
  const [created, setCreated] = useState<MfaChallenge | 'elsewhere' | null>(null);
  const mismatch = repeat.length > 0 && password !== repeat;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!token || password !== repeat || sending.current) return;
    sending.current = true;
    accept.mutate(
      { token, password },
      {
        onSuccess: () => navigate('/admin', { replace: true }),
        onError: (error) => {
          sending.current = false;
          const next = mfaChallengeOf(error) ?? (isApiError(error) && error.code === 'MFA_ENROLL_ON_CONSOLE' ? 'elsewhere' : null);
          if (!next) return;
          setCreated(next);
          setPassword('');
          setRepeat('');
        },
      },
    );
  };

  // Before the invitation's own state: it is used up now, so reading it again would answer "invalid".
  const email = info.data?.email ?? '';
  if (created === 'elsewhere')
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <h1 className="text-xl font-semibold tracking-tight">{t('adminInvite.title')}</h1>
        <Alert>{t('apiErrors.MFA_ENROLL_ON_CONSOLE')}</Alert>
        <SurfaceLink surface="admin" to="/login" state={{ email } satisfies LoginState} className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('auth.signIn')}
        </SurfaceLink>
      </div>
    );
  if (created) return <InviteMfaStep challenge={created} email={email} notice="accountCreated" home="/admin" />;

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
