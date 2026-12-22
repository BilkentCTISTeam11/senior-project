import type { CaptureReviewView } from '@keyif/scene-schema';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BeforeAfterViewer } from '../../../components/capture/BeforeAfterViewer';
import { useRepairPanes } from '../../../components/capture/repairPanes';

/** A signed render link lives 300 s; an answer older than this is refetched when its renders are about to be shown. */
export const RENDER_LINKS_STALE_MS = 4 * 60_000;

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
  fetchedAt,
}: {
  /** `asset.id + updatedAt`: what the signed links are held by, so the list's polling reloads no image. */
  identity: string;
  /** `repairReview` of the version as it came over the wire. */
  repairReview: unknown;
  /** Refetches the asset list; offered by a render that could not be loaded. */
  onRetry: () => void;
  /** When the list was last fetched (`dataUpdatedAt`): the links of an older answer may have expired. */
  fetchedAt?: number;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<CaptureReviewView>('front');
  const { panes, both } = useRepairPanes(repairReview);
  const drawn = both && panes.length >= 2;
  // The section mounts when a version is picked. Its links are those of the list's last answer, valid for 300 s: when
  // that answer is older than about four minutes the list is refetched once, and the images take the fresh links
  // before (or right after) the old ones fail.
  const refetch = useRef(onRetry);
  const age = useRef(fetchedAt);
  useEffect(() => {
    if (drawn && age.current !== undefined && Date.now() - age.current > RENDER_LINKS_STALE_MS) refetch.current();
    // Once per mount, by design: the holder takes later links by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!drawn) return null;
  return (
    <div data-testid="repair-renders" className="mt-5 border-t border-ink-200 pt-4">
      <h3 className="mb-3 text-base font-semibold text-ink-950">{t('vendorModel.renders.title')}</h3>
      <BeforeAfterViewer identity={identity} panes={panes} selectedView={view} onSelectView={setView} onRetry={onRetry} />
    </div>
  );
}
