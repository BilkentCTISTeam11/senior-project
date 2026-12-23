import { type FormEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useAcceptVendorInvite, useVendorInviteInfo } from '../../auth/auth.api';
import { type MfaChallenge, mfaChallengeOf } from '../../auth/mfa.api';
import { Alert } from '../../components/ui/Alert';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';
import { InviteMfaStep } from './InviteMfaStep';

/** V19: a colleague follows the invitation e-mail, chooses a password and lands in the vendor portal. */
export function VendorInvitePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token');
  const info = useVendorInviteInfo(token);
  const accept = useAcceptVendorInvite();
  // A ref: a double click comes before the next render, and the second request would find the invitation used up.
  const sending = useRef(false);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  // The invitation is accepted and the account asks for its sign-in code (GENEL-01).
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const existing = info.data?.existingAccount ?? false;
  // A returning colleague only types the password they already have.
  const mismatch = !existing && repeat.length > 0 && password !== repeat;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!token || (!existing && password !== repeat) || sending.current) return;
    sending.current = true;
    accept.mutate(
      { token, password },
      {
        onSuccess: () => navigate('/vendor', { replace: true }),
        onError: (error) => {
          sending.current = false;
          const next = mfaChallengeOf(error);
          if (!next) return;
          setChallenge(next);
          setPassword('');
          setRepeat('');
        },
      },
    );
  };

  // Before the invitation's own state: it is used up now, so reading it again would answer "invalid".
  if (challenge) return <InviteMfaStep challenge={challenge} email={info.data?.email ?? ''} notice="teamJoined" home="/vendor" />;

  if (!token || info.isError)
    return (
      <div className="space-y-4">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <Alert tone="danger">{t('vendorInvite.invalid')}</Alert>
        <p className="text-sm text-ink-700">{t('vendorInvite.invalidHint')}</p>
        <Link to="/login" className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {t('auth.signIn')}
        </Link>
      </div>
    );

  if (info.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <h1 className="text-xl font-semibold tracking-tight">
        {t('vendorInvite.title', { company: info.data.companyName })}
      </h1>
      <p className="text-sm text-ink-700">
        {info.data.existingAccount
          ? t('vendorInvite.introExisting', { name: info.data.name, email: info.data.email })
          : t('vendorInvite.intro', { name: info.data.name, email: info.data.email })}
      </p>
      {accept.isError && (
        <Alert tone="danger">
          {toErrorText(t, accept.error)}
        </Alert>
      )}
      <Field
        label={existing ? t('vendorInvite.currentPassword') : t('reset.password')}
        type="password"
        autoComplete={existing ? 'current-password' : 'new-password'}
        required
        minLength={existing ? 1 : 8}
        hint={existing ? undefined : t('fields.passwordHint')}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {!existing && (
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
      )}
      <Button type="submit" block disabled={mismatch} loading={accept.isPending}>
        {t('vendorInvite.join')}
      </Button>
    </form>
  );
}
