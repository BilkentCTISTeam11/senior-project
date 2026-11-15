import { useTranslation } from 'react-i18next';
import { AdminWrite } from '../../../admin/components/AdminWrite';
import { useRejudge } from '../../../admin/judge.api';
import { isApiError } from '../../../api/client';

const KNOWN = ['CAPTURE_JUDGE_OFF', 'JUDGE_NOT_ELIGIBLE', 'JUDGEMENT_PENDING', 'JUDGE_LIMIT'] as const;

/**
 * OC-09 D2 (W5b): "Judge again" on the AI card, for a version under review. It asks for a new note and nothing else:
 * it is not a decision, it sits outside the decision bar, and a read-only role cannot press it (`AdminWrite`). Each of
 * the route's four refusals has its own sentence; a reason this build does not know is printed as its code.
 */
export function RejudgeButton({
  assetId,
  status,
  onRequested,
}: {
  assetId: string;
  /** The version's status: the button exists only in `ADMIN_REVIEW`. */
  status: string;
  /** After the request was accepted: the page refetches the detail and polls for the note. */
  onRequested: () => void;
}) {
  const { t } = useTranslation();
  const rejudge = useRejudge(onRequested);
  if (status !== 'ADMIN_REVIEW') return null;
  const error = rejudge.isError ? rejudge.error : null;
  const code = isApiError(error) ? KNOWN.find((known) => known === error.code) ?? null : null;
  const details = isApiError(error) && error.details !== null && typeof error.details === 'object' ? (error.details as { reason?: unknown }) : null;
  const reason = typeof details?.reason === 'string' && details.reason !== '' ? details.reason : null;
  return (
    <div className="mt-4 space-y-2 border-t border-ink-200 pt-4 text-[13px] text-ink-700" data-testid="ai-rejudge">
      <p id={`rejudge-hint-${assetId}`}>{t('admin.models.ai.rejudge.hint')}</p>
      <AdminWrite>
        <button
          type="button"
          aria-describedby={`rejudge-hint-${assetId}`}
          disabled={rejudge.isPending}
          aria-busy={rejudge.isPending || undefined}
          onClick={() => rejudge.mutate(assetId)}
          className="h-[42px] rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:text-ink-500"
        >
          {t('admin.models.ai.rejudge.button')}
        </button>
      </AdminWrite>
      {rejudge.isSuccess && <p role="status">{t('admin.models.ai.rejudge.requested')}</p>}
      {error !== null && (
        <p role="alert" className="font-semibold text-danger-600">
          {t(`admin.models.ai.rejudge.errors.${code ?? 'OTHER'}`)}
          {code === 'JUDGE_NOT_ELIGIBLE' && reason && (
            <>
              {' '}
              {t('admin.models.ai.info.reasonCode')} <code className="break-all">{reason}</code>
            </>
          )}
        </p>
      )}
    </div>
  );
}
