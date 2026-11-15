import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';

/** How long the `stepped` text stays after the store's hint is gone (the next pointer move already reports ON_LEVEL and clears the hint). */
export const STEPPED_HINT_MS = 1000;

/**
 * LV-8h §10: the feedback of a floor move at a raised edge. `stepped` (the item climbed onto or down from a level) and `blocked` (it fits
 * no level and stayed where it was; the validator keeps its STEP_STRADDLE red state). Renders nothing for no hint or any other kind, so an
 * editor without raised floors is unchanged.
 *
 * `blocked` follows the store hint exactly. `stepped` is remembered here for `STEPPED_HINT_MS` (keyed on the hint's `seq`, so a second step
 * restarts the time) because the very next move clears the store hint; the memory ends at once when the drag is released or cancelled.
 * A blocked hint wins while it lasts; a joinery hold is shown by its own component, so this stays silent then.
 */
export function PlacementHintText() {
  const { t } = useTranslation();
  const kind = useEditorStore((s) => s.placementHint?.kind ?? null);
  const steppedSeq = useEditorStore((s) => (s.placementHint?.kind === 'stepped' ? s.placementHint.seq : null));
  const dragging = useEditorStore((s) => s.dragging);
  const [remembered, setRemembered] = useState<number | null>(null);
  // Adjusted during render (no effect): a new step remembers its `seq`; the end of the drag forgets it, so a stale text never opens the next drag.
  if (dragging && steppedSeq !== null && steppedSeq !== remembered) setRemembered(steppedSeq);
  else if (!dragging && remembered !== null) setRemembered(null);
  // The time runs from the (re)started memory; its cleanup stops it on a new step, on release and on unmount.
  useEffect(() => {
    if (remembered === null) return;
    const timer = setTimeout(() => setRemembered(null), STEPPED_HINT_MS);
    return () => clearTimeout(timer);
  }, [remembered]);

  const shown: 'stepped' | 'blocked' | null =
    kind === 'blocked'
      ? 'blocked'
      : kind === 'stepped' || (kind !== 'joinery' && remembered !== null && dragging)
        ? 'stepped'
        : null;
  if (!shown) return null;
  return (
    <p
      role="status"
      data-testid={`placement-hint-${shown}`}
      className={`pointer-events-none absolute inset-x-4 top-16 z-20 mx-auto w-fit max-w-[90vw] rounded-xl px-3 py-2 text-xs shadow ${
        shown === 'blocked' ? 'bg-red-50/95 text-red-800' : 'bg-accent-100/95 text-accent-600'
      }`}
    >
      {t(shown === 'blocked' ? 'editor.placement.blockedStraddle' : 'editor.placement.stepped')}
    </p>
  );
}
