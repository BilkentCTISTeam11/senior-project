import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { useDeleteAccount } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { purgeAllResume } from '../../editor/ai/aiResume';
import { clearAllPendingTrays } from '../../editor/pendingPlacements';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { Field } from '../../components/ui/Field';
import { toErrorText } from '../../lib/errorText';
import { clearSampleLists } from '../../projects/sampleList.store';
import { clearRoomDraft } from '../../rooms/roomDraft';

/** M9-3D: the customer's account deletion. The password is the re-authentication; a checkbox makes the irreversible step deliberate. */
export function DeleteAccountPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const remove = useDeleteAccount();
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [understood, setUnderstood] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!password || !understood || remove.isPending) return;
    remove.mutate(
      { password },
      {
        onSuccess: () => {
          // Leave the guarded page first, then drop the session (the server already revoked it).
          navigate('/account-deleted', { replace: true });
          purgeAllResume();
          clearAllPendingTrays(); // M9-1f N5
          clearRoomDraft(); // GENEL-02
          clearSampleLists(); // PRO-V1-25
          useAuthStore.getState().clear();
          qc.clear();
        },
      },
    );
  };

  return (
    <form onSubmit={onSubmit} className="mx-auto max-w-[400px] space-y-4 md:pt-10" aria-labelledby="delete-account-title">
      <h1 id="delete-account-title" className="text-xl font-semibold tracking-tight">
        {t('settings.delete.title')}
      </h1>
      <Alert tone="warning">{t('settings.delete.intro')}</Alert>
      <p className="text-sm text-ink-700">{t('settings.delete.evidenceNote')}</p>
      {remove.isError && (
        <Alert tone="danger">
          {isApiError(remove.error)
            ? remove.error.code === 'PASSWORD_INCORRECT'
              ? t('settings.delete.wrongPassword')
              : remove.error.code === 'ACCOUNT_DELETE_UNSUPPORTED'
                ? t('settings.delete.unsupported')
                : toErrorText(t, remove.error)
            : t('common.error')}
        </Alert>
      )}
      <Field
        label={t('settings.delete.password')}
        type="password"
        autoComplete="current-password"
        required
        maxLength={128}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Checkbox checked={understood} onChange={(e) => setUnderstood(e.target.checked)}>
        {t('settings.delete.confirm')}
      </Checkbox>
      <Button type="submit" variant="danger" block loading={remove.isPending} disabled={!password || !understood}>
        {t('settings.delete.submit')}
      </Button>
      <Link to="/settings" className="text-sm text-ink-700 underline-offset-2 hover:underline">
        {t('settings.delete.cancel')}
      </Link>
    </form>
  );
}

/** Shown after the deletion, outside the signed-in area (the session is already gone). */
export function AccountDeletedPage() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-[400px] space-y-4 md:pt-10">
      <h1 className="text-xl font-semibold tracking-tight">{t('settings.delete.doneTitle')}</h1>
      <Alert tone="success">{t('settings.delete.doneBody')}</Alert>
      <Link to="/" className="inline-block text-sm text-ink-700 underline-offset-2 hover:underline">
        {t('settings.delete.toHome')}
      </Link>
    </div>
  );
}
