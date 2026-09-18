import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { isApiError } from '../../api/client';
import { useVerifyEmail } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';

/** Landing page for the verification link in the registration e-mail (FR-ACC-01). */
export function VerifyEmailPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const verify = useVerifyEmail();

  useEffect(() => {
    if (token) verify.mutate(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <div className="space-y-4 py-8 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{t('verify.title')}</h1>
      {verify.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {verify.isSuccess && <Alert tone="success">{t('verify.success')}</Alert>}
      {(verify.isError || !token) && (
        <Alert tone="danger">{isApiError(verify.error) ? verify.error.message : t('verify.invalid')}</Alert>
      )}
      <Link to="/" className="inline-block text-sm text-ink-700 underline-offset-2 hover:underline">
        {t('nav.discover')}
      </Link>
    </div>
  );
}
