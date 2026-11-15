import { captureReviewBandKey, captureReviewBandOf } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useCaptureText } from './captureText';

/** The band's label, or null when the value is not a band this build knows or its text is missing. */
export function useCaptureBandText(): (band: unknown) => string | null {
  const text = useCaptureText();
  return (band) => {
    const known = captureReviewBandOf(band);
    return known ? text(captureReviewBandKey(known)) : null;
  };
}

/**
 * The three-step band a vendor sees instead of a score (OC-00 rule 12), shared with OC-10a parts 12 and 13. `band` is
 * the value as it came over the wire. Nothing is rendered for an absent or unknown band or a missing text. The step is
 * told by its words; every band has the same look, so no meaning is carried by colour.
 */
export function CaptureBandChip({ band, className }: { band: unknown; className?: string }) {
  const label = useCaptureBandText()(band);
  if (!label) return null;
  return (
    <span data-capture-band className={cn('inline-flex items-center rounded-full border border-ink-200 bg-ink-100 px-3 py-1.5 text-xs font-semibold text-ink-900', className)}>
      {label}
    </span>
  );
}
