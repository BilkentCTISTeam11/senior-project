import type { CaptureReviewView } from '@keyif/scene-schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BeforeAfterViewer } from '../../../components/capture/BeforeAfterViewer';
import { useRepairPanes } from '../../../components/capture/repairPanes';

/**
 * OC-09 D4 (W6v), vendor: the repair's before and after renders of the selected version (owner answer 3). Drawn only
 * for a repaired version, one that has both phases; otherwise nothing is drawn and nothing is said (an unrepaired
 * scan's single set is for admins; the 3D preview already shows the model). Images and the caption only: no flaw
 * marks, no analysis numbers.
 */
export function RepairRendersSection({
  identity,
  repairReview,
  onRetry,
}: {
  /** `asset.id + updatedAt`: what the signed links are held by, so the list's polling reloads no image. */
  identity: string;
  /** `repairReview` of the version as it came over the wire. */
  repairReview: unknown;
  /** Refetches the asset list; offered by a render that could not be loaded. */
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<CaptureReviewView>('front');
  const { panes, both } = useRepairPanes(repairReview);
  if (!both || panes.length < 2) return null;
  return (
    <div data-testid="repair-renders" className="mt-5 border-t border-ink-200 pt-4">
      <h3 className="mb-3 text-base font-semibold text-ink-950">{t('vendorModel.renders.title')}</h3>
      <BeforeAfterViewer identity={identity} panes={panes} selectedView={view} onSelectView={setView} onRetry={onRetry} />
    </div>
  );
}
