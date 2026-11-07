import { type ReactNode, useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { adminButton } from '../styles';
import { useAdminReadOnly } from './AdminWrite';
import { apiErrorMessage } from './apiErrorMessage';

/**
 * A plain confirmation for content changes that are not decisions about a person or a listing (publish a policy
 * version, archive a home module, delete an empty category). The change is still written to the audit log.
 */
export function ConfirmModal({
  title,
  description,
  confirmLabel,
  tone = 'primary',
  pending,
  error,
  children,
  onConfirm,
  onClose,
}: {
  title: string;
  description?: string;
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  pending?: boolean;
  error?: unknown;
  /** Extra content between the description and the confirm buttons (e.g. a list of preconditions). */
  children?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const readOnly = useAdminReadOnly();
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pending]);

  const message = apiErrorMessage(t, error);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={description ? `${id}-desc` : undefined}
        className="w-full max-w-[480px] space-y-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
      >
        <h2 id={`${id}-title`} className="text-[17px] font-semibold text-ink-950">
          {title}
        </h2>
        {description && (
          <p id={`${id}-desc`} className="text-[13px] text-ink-500">
            {description}
          </p>
        )}
        {children}
        <p className="text-xs text-ink-500">{t('admin.decision.logged')}</p>
        {message && (
          <p role="alert" className="text-sm text-danger-600">
            {message}
          </p>
        )}
        <div className="flex justify-end gap-2.5">
          <Button ref={cancel} variant="secondary" className={adminButton.secondary} onClick={onClose} disabled={pending}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            className={tone === 'danger' ? adminButton.danger : adminButton.primary}
            loading={pending}
            disabled={readOnly}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
