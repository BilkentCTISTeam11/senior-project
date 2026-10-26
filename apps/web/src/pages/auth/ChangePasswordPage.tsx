import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { useChangePassword } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';

/** `backTo`: where "Back" goes — the customer settings, or the vendor portal settings for vendor accounts. */
export function ChangePasswordPage({ backTo = '/settings' }: { backTo?: string }) {
  const { t } = useTranslation();
  const change = useChangePassword();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const mismatch = repeat.length > 0 && newPassword !== repeat;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (newPassword !== repeat) return;
    change.mutate(
      { currentPassword, newPassword },
      {
        onSuccess: () => {
          setCurrentPassword('');
          setNewPassword('');
          setRepeat('');
        },
      },
    );
  };

  return (
    <form onSubmit={onSubmit} className="mx-auto max-w-[400px] space-y-4 md:pt-10">
      <h1 className="text-xl font-semibold tracking-tight">{t('settings.changePassword')}</h1>
      {change.isSuccess && <Alert tone="success">{t('settings.passwordChanged')}</Alert>}
      {change.isError && (
        <Alert tone="danger">
          {isApiError(change.error)
            ? change.error.code === 'PASSWORD_INCORRECT'
              ? t('settings.passwordIncorrect')
              : change.error.code === 'PASSWORD_UNCHANGED'
                ? t('settings.passwordUnchanged')
                : toErrorText(t, change.error)
            : t('common.error')}
        </Alert>
      )}
      <Field
        label={t('settings.currentPassword')}
        type="password"
        autoComplete="current-password"
        required
        value={currentPassword}
        onChange={(e) => setCurrentPassword(e.target.value)}
      />
      <Field
        label={t('reset.password')}
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        hint={t('fields.passwordHint')}
        value={newPassword}
        onChange={(e) => setNewPassword(e.target.value)}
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
      <Button type="submit" block loading={change.isPending} disabled={mismatch}>
        {t('reset.save')}
      </Button>
      <Link to={backTo} className="text-sm text-ink-700 underline-offset-2 hover:underline">
        {t('common.back')}
      </Link>
    </form>
  );
}
