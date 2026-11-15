import { useTranslation } from 'react-i18next';
import { captureText } from '../../../components/capture/captureText';
import { captureFactsOf, closedSideOf } from '../../../components/capture/closedSide';

/**
 * OC-07 07e, admin: above the review renders, one line when the worker suspects a side the reconstruction closed
 * (`repairReview.closedSide.suspected`): the flag's code, why (the phone reported no completed pass; the file shows a
 * closed, coarse, plain side), and the side as the renders name it. Then the phone's capture facts of a root scan:
 * pass completed yes / no / unknown, the shots and the passes begun; when the phone's fact is unknown and nothing is flagged, a
 * line that no flag does not mean every side was shot. The flag repairs nothing; it only informs.
 */
export function ClosedSideNote({ repairReview, captureFacts, rootScan }: {
  repairReview: unknown;
  /** `captureFacts` of the version, as sent (absent or null: unknown). */
  captureFacts: unknown;
  /** A root vendor scan: the only version the phone's facts are stored on. */
  rootScan: boolean;
}) {
  const { t, i18n } = useTranslation();
  const flag = closedSideOf(repairReview);
  const facts = rootScan ? captureFactsOf(captureFacts) : null;
  const side = flag?.side ? captureText(i18n, `captureReview.view.${flag.side}`) : null;
  const lines: string[] = [];
  if (flag?.suspected) {
    const reasons = flag.basis.map((basis) => t(`admin.models.closedSide.basis.${basis}`));
    lines.push([flag.code, [...reasons, ...(side ? [t('admin.models.closedSide.side', { side })] : [])].join(' ')].join(' · '));
  }
  if (rootScan) {
    lines.push(facts
      ? t('admin.models.captureFacts.known', {
        completed: t(facts.userCompletedScanPass ? 'admin.models.captureFacts.yes' : 'admin.models.captureFacts.no'),
        shots: facts.shotsTaken.toLocaleString(i18n.language),
        passes: facts.scanPasses.toLocaleString(i18n.language),
      })
      : t('admin.models.captureFacts.unknown'));
    // Review m5: without the phone's fact only the file can flag, and it flags under, never over: no flag is no all-clear.
    if (!facts && !flag?.suspected) lines.push(t('admin.models.captureFacts.noFlagNote'));
  }
  if (lines.length === 0) return null;
  return (
    <div data-testid="closed-side-note" className="mb-3 space-y-1 text-[13px] text-ink-700">
      {lines.map((line, index) => (
        <p key={index} className={index === 0 && flag?.suspected ? 'font-semibold text-warning-600' : undefined}>{line}</p>
      ))}
    </div>
  );
}
