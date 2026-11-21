import { useFloorQuestion, useFloorQuestionUi } from './floorQuestionModel';

const ring = (pts: readonly (readonly number[])[]) => `M${pts.map((p) => p.join(',')).join('L')}Z`;

/**
 * M9-9 9d (spec §3): while a kitchen row is on screen (the user is choosing), the 2D plan outlines the kitchen area: the stored
 * `floorq-kitchen` zone, or the proposed one before the answer. A dashed line only (no fill, no hit target); nothing otherwise.
 */
export function FloorQuestionPlanOutline() {
  const choosing = useFloorQuestionUi((s) => s.choosing > 0);
  const { kitchen } = useFloorQuestion();
  if (!choosing || kitchen.kind !== 'two') return null;
  const { polygon, holes } = kitchen.piece;
  return (
    <path
      data-testid="floor-question-kitchen-outline"
      data-stored={kitchen.zone ? 'true' : undefined}
      d={[polygon, ...holes].map(ring).join(' ')}
      fill="none"
      stroke="#047857"
      strokeWidth={0.05}
      strokeDasharray="0.18 0.1"
      pointerEvents="none"
    />
  );
}
