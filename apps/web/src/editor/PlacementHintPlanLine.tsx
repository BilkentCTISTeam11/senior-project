import { useMemo } from 'react';
import { effectiveRoom } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { PLACEMENT_HINT_COLOR, placementHintSegment } from './placementHintSegment';

/**
 * LV-8h §10 (2D plan): the edge a floor drag is held / magneted to, as a 3 px accent line inside the plan's SVG (only its real step
 * stretches, not the stretches against a wall). Renders nothing without a `magnet` hint, so the plan markup is unchanged outside a drag at a
 * raised edge. Not hit-testable. The store selections are primitives, so a held drag (same edge every move) does not recompute anything.
 */
export function PlacementHintPlanLine({ room, designZones }: { room: RoomDocument; designZones: SceneDocument['designZones'] }) {
  const areaId = useEditorStore((s) => (s.placementHint?.kind === 'magnet' ? s.placementHint.edge?.areaId ?? null : null));
  const ring = useEditorStore((s) => (s.placementHint?.kind === 'magnet' ? s.placementHint.edge?.ring ?? 0 : 0));
  const index = useEditorStore((s) => (s.placementHint?.kind === 'magnet' ? s.placementHint.edge?.index ?? 0 : 0));
  const segment = useMemo(
    () => (areaId === null ? null : placementHintSegment(effectiveRoom(room, { designZones }), { kind: 'magnet', edge: { areaId, ring, index } })),
    [areaId, ring, index, room, designZones],
  );
  if (!segment) return null;
  return (
    <g data-testid="placement-hint-plan" pointerEvents="none">
      {segment.pieces.map(([a, b], i) => (
        <line
          key={i}
          data-testid="placement-hint-plan-piece"
          x1={a[0]}
          y1={a[1]}
          x2={b[0]}
          y2={b[1]}
          stroke={PLACEMENT_HINT_COLOR}
          strokeWidth={3}
          vectorEffect="non-scaling-stroke"
          strokeLinecap="round"
        />
      ))}
    </g>
  );
}
