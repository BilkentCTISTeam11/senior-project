import { Lock, Search, TriangleAlert } from 'lucide-react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { adminButton } from '../styles';

/** Figma A05 "Filtre Sonucu": centred icon, title, hint and an optional action. */
export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3.5 p-6 text-center" role="status">
      <Search className="size-7 text-ink-500" aria-hidden />
      <p className="text-lg font-semibold text-ink-950">{title}</p>
      {hint && <p className="text-[13px] text-ink-500">{hint}</p>}
      {action}
    </div>
  );
}

/**
 * Load failure. A 403 means the account lost admin rights (checked live on every request), so it explains
 * that instead of offering a retry that cannot succeed.
 */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  const forbidden = isApiError(error) && error.statusCode === 403;
  const Icon = forbidden ? Lock : TriangleAlert;
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-6 text-center" role="alert">
      <Icon className="size-7 text-danger-600" aria-hidden />
      <p className="text-lg font-semibold text-ink-950">
        {forbidden ? t('admin.state.forbiddenTitle') : t('admin.state.errorTitle')}
      </p>
      <p className="max-w-md text-[13px] text-ink-500">
        {forbidden ? t('admin.state.forbiddenHint') : t('admin.state.errorHint')}
      </p>
      {!forbidden && onRetry && (
        <Button variant="secondary" className={adminButton.secondary} onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}
