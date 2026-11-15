import { CAPTURE_REVIEW_VIEWS, type CaptureReviewView } from '@keyif/scene-schema';
import type { ReviewPane, ReviewPaneImage } from './BeforeAfterViewer';
import { useCaptureText } from './captureText';

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const size = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);

/** One phase of `repairReview.previews` as it came over the wire: the renders this build knows, each view once, in the worker's order. */
function imagesOf(value: unknown): ReviewPaneImage[] {
  const found = new Map<CaptureReviewView, ReviewPaneImage>();
  for (const item of Array.isArray(value) ? value : []) {
    const entry = record(item);
    const view = CAPTURE_REVIEW_VIEWS.find((known) => known === entry?.view);
    const url = entry?.url;
    // Only an http(s) link is an image source; anything else (a newer server's shape, a script URL) is left out.
    if (!view || found.has(view) || typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
    found.set(view, { view, source: { url }, width: size(entry?.width), height: size(entry?.height) });
  }
  return CAPTURE_REVIEW_VIEWS.flatMap((view) => found.get(view) ?? []);
}

/** The phases of a `repairReview` (admin and vendor asset routes) that have renders. Reads `previews` and nothing else of it. */
export function repairPhasesOf(repairReview: unknown): { before: ReviewPaneImage[]; after: ReviewPaneImage[] } {
  const previews = record(record(repairReview)?.previews);
  return { before: imagesOf(previews?.before), after: imagesOf(previews?.after) };
}

/**
 * The panes of a version's `repairReview` for `BeforeAfterViewer`: "Before repair" and "After repair" when it has both
 * phases (a repaired version), one pane "Renders of the scan" when it has one, none when it has no renders. A pane
 * whose label has no text is left out.
 */
export function useRepairPanes(repairReview: unknown): { panes: ReviewPane[]; both: boolean } {
  const text = useCaptureText();
  const { before, after } = repairPhasesOf(repairReview);
  const both = before.length > 0 && after.length > 0;
  const pane = (id: string, images: ReviewPaneImage[]): ReviewPane[] => {
    if (images.length === 0) return [];
    const label = text(`captureReview.pane.${id}`);
    return label ? [{ id, label, images }] : [];
  };
  if (both) return { panes: [...pane('before', before), ...pane('after', after)], both };
  return { panes: pane('renders', before.length > 0 ? before : after), both };
}
