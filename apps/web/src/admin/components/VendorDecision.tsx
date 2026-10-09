import { useTranslation } from 'react-i18next';
import { type ReasonCode, VENDOR_REASONS } from '../api';
import { useVendorDecision, type VendorAction } from '../vendors.api';
import { type Decision, DecisionModal } from './DecisionModal';

/** Lifting a suspension is only ever "resolved" or "other"; the suspension/rejection reasons don't apply. */
const REINSTATE_REASONS: readonly ReasonCode[] = ['RESOLVED', 'OTHER'];

/**
 * The vendor account decisions (approve, reject, suspend, reinstate, reopen) through the shared decision modal.
 * Used by the lists (A01/A03/A04) and the detail pages (A02/A25/A27).
 */
export function VendorDecisionModal({
  vendor,
  action,
  initial,
  onClose,
  onDone,
}: {
  vendor: { id: string; companyName: string };
  action: VendorAction;
  initial?: Partial<Decision>;
  onClose: () => void;
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const decide = useVendorDecision();
  const positive = action === 'approve' || action === 'reinstate';
  return (
    <DecisionModal
      title={t(`admin.vendors.modal.${action}.title`, { name: vendor.companyName })}
      description={t(`admin.vendors.modal.${action}.body`)}
      warning={action === 'suspend' ? t('admin.vendors.modal.suspend.warning', { name: vendor.companyName }) : undefined}
      confirmLabel={t(`admin.vendors.actions.${action}`)}
      tone={positive ? 'primary' : 'danger'}
      optional={action === 'approve'}
      noteLabel={t('admin.vendors.modal.noteLabel')}
      // Reopen takes a note only: a rejected application has no reason category to pick from.
      reasons={
        action === 'reinstate' ? REINSTATE_REASONS : action === 'reopen' ? [] : VENDOR_REASONS
      }
      initial={initial}
      pending={decide.isPending}
      error={decide.error}
      onClose={onClose}
      onConfirm={(decision) =>
        decide.mutate(
          { id: vendor.id, action, reasonCode: decision.reasonCode, note: decision.note },
          {
            onSuccess: () => {
              onClose();
              onDone?.();
            },
          },
        )
      }
    />
  );
}
