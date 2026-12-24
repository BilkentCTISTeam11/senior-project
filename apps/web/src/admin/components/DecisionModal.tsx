import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiErrorMessage } from './apiErrorMessage';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { type ReasonCode } from '../api';
import { adminButton, adminControl } from '../styles';
import { useAdminReadOnly } from './AdminWrite';

export interface Decision {
  reasonCode?: ReasonCode;
  note: string;
}

/**
 * Figma A05 "Karar Modalı": every hard-to-undo decision (reject, suspend, hide…) is confirmed here with a reason
 * category and a written note; both are required unless `optional` (e.g. approving). The server records the
 * decision, the admin and the reason in the audit log.
 */
export function DecisionModal({
  title,
  description,
  warning,
  confirmLabel,
  tone = 'danger',
  reasons,
  optional = false,
  noteLabel,
  noteMaxLength = 500,
  errorText,
  initial,
  extra,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  description?: string;
  warning?: string;
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  reasons: readonly ReasonCode[];
  optional?: boolean;
  noteLabel?: string;
  noteMaxLength?: number;
  /** The refusal in the caller's own words; without it `error` is read by its code. */
  errorText?: string | null;
  /** Prefill (A27: the inline decision panel hands its draft to the confirmation). */
  initial?: Partial<Decision>;
  /** Fields of the decision itself (e.g. a suspension's length), shown above the reason. */
  extra?: ReactNode;
  pending?: boolean;
  error?: unknown;
  onConfirm: (decision: Decision) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const readOnly = useAdminReadOnly();
  const id = useId();
  const [reasonCode, setReasonCode] = useState<ReasonCode | ''>(initial?.reasonCode ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [touched, setTouched] = useState(false);
  const firstField = useRef<HTMLSelectElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // Focus the reason when there is one, otherwise the note (reopen has only a note).
    // Without scrolling: on a short screen the dialog must open at its title, not at the field.
    (firstField.current ?? noteField.current)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pending]);

  const noteOk = optional ? note.trim().length === 0 || note.trim().length >= 3 : note.trim().length >= 3;
  // An empty `reasons` list means the decision takes a note only (no reason category to pick).
  const hasReasons = reasons.length > 0;
  const reasonOk = optional || !hasReasons || reasonCode !== '';
  const valid = noteOk && reasonOk;

  const submit = () => {
    setTouched(true);
    if (!valid) return;
    onConfirm({ reasonCode: reasonCode || undefined, note: note.trim() });
  };

  // A known refusal code has its own text (admin.errors.<CODE>, e.g. PROFESSIONAL_CHANGED); only an unnamed 409 reads as
  // "another admin decided first" (smoke B1).
  const serverMessage = errorText ?? apiErrorMessage(t, error);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={description ? `${id}-desc` : undefined}
        className="max-h-full w-full max-w-[560px] space-y-4 overflow-y-auto rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
      >
        <h2 id={`${id}-title`} className="text-[17px] font-semibold text-ink-950">
          {title}
        </h2>
        {description && (
          <p id={`${id}-desc`} className="text-[13px] text-ink-500">
            {description}
          </p>
        )}
        {warning && (
          <p className="rounded-[10px] bg-[#fde6e3] p-3.5 text-[13px] font-semibold text-danger-600">{warning}</p>
        )}

        {extra}

        {hasReasons && (
          <div className="space-y-[7px]">
            <label htmlFor={`${id}-reason`} className="block text-xs font-semibold text-ink-700">
              {t('admin.decision.reasonLabel')}
              {optional && <span className="font-normal text-ink-500"> · {t('admin.decision.optional')}</span>}
            </label>
            <select
              ref={firstField}
              id={`${id}-reason`}
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as ReasonCode | '')}
              aria-invalid={touched && !reasonOk ? true : undefined}
              className={cn(adminControl, touched && !reasonOk && 'border-danger-600')}
            >
              <option value="">{t('admin.decision.reasonPlaceholder')}</option>
              {reasons.map((code) => (
                <option key={code} value={code}>
                  {t(`admin.reasons.${code}`)}
                </option>
              ))}
            </select>
            {touched && !reasonOk && <p className="text-xs text-danger-600">{t('admin.decision.reasonRequired')}</p>}
          </div>
        )}

        <div className="space-y-[7px]">
          <label htmlFor={`${id}-note`} className="block text-xs font-semibold text-ink-700">
            {noteLabel ?? t('admin.decision.noteLabel')}
            {optional && <span className="font-normal text-ink-500"> · {t('admin.decision.optional')}</span>}
          </label>
          <textarea
            ref={noteField}
            id={`${id}-note`}
            value={note}
            maxLength={noteMaxLength}
            rows={3}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('admin.decision.notePlaceholder')}
            aria-invalid={touched && !noteOk ? true : undefined}
            className={cn(adminControl, 'h-auto py-2.5', touched && !noteOk && 'border-danger-600')}
          />
          {touched && !noteOk && <p className="text-xs text-danger-600">{t('admin.decision.noteRequired')}</p>}
        </div>

        <p className="text-xs text-ink-500">{t('admin.decision.logged')}</p>
        {serverMessage && (
          <p role="alert" className="text-sm text-danger-600">
            {serverMessage}
          </p>
        )}

        <div className="flex justify-end gap-2.5">
          <Button variant="secondary" className={adminButton.secondary} onClick={onClose} disabled={pending}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            className={tone === 'danger' ? adminButton.danger : adminButton.primary}
            loading={pending}
            disabled={readOnly}
            onClick={submit}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
