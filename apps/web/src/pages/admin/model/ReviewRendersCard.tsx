import type { CaptureReviewView } from '@keyif/scene-schema';
import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../../admin/components/AdminCard';
import { BeforeAfterViewer } from '../../../components/capture/BeforeAfterViewer';
import { useRepairPanes } from '../../../components/capture/repairPanes';
import { ClosedSideNote } from './ClosedSideNote';

/** The element a flaw's "view" button brings into sight. */
export const REVIEW_RENDERS_ID = 'review-renders';

/**
 * OC-09 D4 (W6), admin: the review renders of a version. A repaired version shows "Before repair" beside "After
 * repair"; a version with one set shows one pane; a version without renders says so (never an empty box, rule 19).
 */
export function ReviewRendersCard({
  identity,
  repairReview,
  selectedView,
  onSelectView,
  onRetry,
  captureFacts,
  rootScan = false,
}: {
  /** OC-07 07e: the version's `captureFacts`, as sent; read only for a root vendor scan. */
  captureFacts?: unknown;
  /** A root vendor scan (TIER3_VENDOR_SCAN without a repair source): its capture facts are shown. */
  rootScan?: boolean;
  /** `asset.id + updatedAt`: what the signed links of these renders are held by. */
  identity: string;
  /** `repairReview` of `GET admin/assets/:id`, as sent; absent for a version without repair metadata. */
  repairReview: unknown;
  selectedView: CaptureReviewView;
  onSelectView: (view: CaptureReviewView) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const { panes } = useRepairPanes(repairReview);
  return (
    <AdminCard title={t('admin.models.renders.title')} className="scroll-mt-4">
      <div id={REVIEW_RENDERS_ID}>
        <ClosedSideNote repairReview={repairReview} captureFacts={captureFacts} rootScan={rootScan} />
        {panes.length === 0 ? (
          <p className="text-sm text-ink-500">{t('admin.models.renders.none')}</p>
        ) : (
          <BeforeAfterViewer identity={identity} panes={panes} selectedView={selectedView} onSelectView={onSelectView} onRetry={onRetry} />
        )}
      </div>
    </AdminCard>
  );
}
