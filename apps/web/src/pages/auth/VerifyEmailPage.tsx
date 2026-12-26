import { Check } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { isApiError } from '../../api/client';
import { useVerifyEmail } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { toErrorText } from '../../lib/errorText';
import { currentSurface } from '../../surface/surface';

/** Screen 34 — landing page for the verification link in the registration e-mail (FR-ACC-01). */
export function VerifyEmailPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const verify = useVerifyEmail();
  const attempted = useRef<string | null>(null);

  useEffect(() => {
    if (!token) {
      attempted.current = null;
      verify.reset();
      return;
    }
    if (attempted.current === token) return;
    attempted.current = token;
    verify.mutate(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">
        {verify.isPending ? t('verify.verifying') : t('verify.title')}
      </h1>
      {verify.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {Boolean(token) && verify.isSuccess && (
        <p
          role="status"
          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1.5 text-sm font-medium text-emerald-600"
        >
          <Check className="size-4" aria-hidden /> {t('verify.success')}
        </p>
      )}
      {((Boolean(token) && verify.isError) || !token) && (
        <Alert tone="danger">
          {Boolean(token) && isApiError(verify.error) ? toErrorText(t, verify.error) : t('verify.invalid')}
        </Alert>
      )}
      <p>
        <Link to="/" className="text-sm text-ink-700 underline-offset-2 hover:underline">
          {currentSurface() === 'partner' ? t('partner.verifyBack') : t('verify.back')}
        </Link>
      </p>
    </div>
  );
}
