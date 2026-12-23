import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { SaveErrorAlert } from '../components/SaveErrorAlert';
import { Button } from '../components/ui/Button';
import { showToast } from '../components/ui/Toast';
import { useAcceptInvite, useInvitePreview } from '../editor/share/share.api';
import { useReferrerPolicy } from '../lib/useReferrerPolicy';

export function InvitePage() {
  useReferrerPolicy();
  const { t, i18n } = useTranslation();
  const { code } = useParams();
  const preview = useInvitePreview(code);
  const accept = useAcceptInvite(code);
  const navigate = useNavigate();
  const error = accept.error ?? preview.error;
  const apiError = isApiError(error) ? error : null;
  const quota = apiError?.code === 'QUOTA_EXCEEDED';
  // This design has more products than the plan allows in one room: no space the person makes changes that.
  const tooManyProducts = (apiError?.details as { scope?: unknown } | undefined)?.scope === 'perRoom';
  const invalid = apiError?.statusCode === 404;
  return (
    <main className="mx-auto my-8 max-w-lg rounded-2xl bg-white p-6 ring-1 ring-ink-200">
      <h1 className="text-xl font-semibold">{t('invite.title')}</h1>
      {preview.isPending && <p className="mt-4">{t('common.loading')}</p>}
      {preview.data && !invalid && (
        <div className="my-4 space-y-2">
          <h2 className="font-semibold">{preview.data.designName}</h2>
          <p>{t('invite.room', { name: preview.data.roomName })}</p>
          <p>{t('invite.items', { count: preview.data.itemCount })}</p>
          <p>
            {t('share.expires', {
              date: new Date(preview.data.expiresAt).toLocaleString(i18n.language),
            })}
          </p>
        </div>
      )}
      {quota && (
        <SaveErrorAlert error={error} className="my-4">
          <p className="mt-1">{t('invite.notUsed')}{!tooManyProducts && ` ${t('invite.stillValid')}`}</p>
        </SaveErrorAlert>
      )}
      {error && !quota && (
        <p role="alert" className="my-4 text-danger-600">
          {t(invalid ? 'invite.invalid' : apiError?.code === 'OWN_DESIGN' ? 'invite.ownDesign' : 'share.error')}
        </p>
      )}
      {preview.isError && !invalid && (
        <Button onClick={() => void preview.refetch()}>{t('share.retry')}</Button>
      )}
      {preview.data && !invalid && (
        <Button
          loading={accept.isPending}
          onClick={() => {
            void accept
              .mutateAsync()
              .then((result) => {
                showToast(t('invite.accepted'));
                navigate(`/editor/${result.designId}`);
              })
              .catch(() => {});
          }}
        >
          {t('invite.accept')}
        </Button>
      )}
    </main>
  );
}
