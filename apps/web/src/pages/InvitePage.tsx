import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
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
  const details = apiError?.details as
    { action?: string; used?: number; limit?: number } | undefined;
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
      {error && (
        <p role="alert" className="my-4 text-danger-600">
          {invalid
            ? t('invite.invalid')
            : apiError?.code === 'OWN_DESIGN'
              ? t('invite.ownDesign')
              : quota
                ? t('invite.quota', {
                    action: t(
                      details?.action === 'design.place'
                        ? 'invite.placements'
                        : details?.action === 'design.create'
                          ? 'invite.designs'
                          : 'invite.rooms',
                    ),
                    used: details?.used,
                    limit: details?.limit,
                  })
                : t('share.error')}
        </p>
      )}
      {quota && (
        <Link to="/plans" className="my-4 block text-emerald-600 underline">
          {t('invite.plans')}
        </Link>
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
