import { renderExclude } from '../render/renderTags';
import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import type { RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { PLACEMENT_HINT_COLOR, PLACEMENT_HINT_LIFT, placementHintSegment } from '../placementHintSegment';

/**
 * LV-8h §10 (3D): the edge a floor drag is held / magneted to, a 3 px accent line on the riser's top edge (only its real step stretches).
 * `room` is the shell's room as designed. Renders nothing without a `magnet` hint. Not pickable, casts no shadow, and belongs to no fade
 * group. The store selections are primitives and the points are memoised on them, so a held drag does not rebuild the line geometry per move.
 */
export function PlacementHintLine({ room }: { room: RoomDocument }) {
  const presenting = useEditorStore((s) => s.presenting);
  const areaId = useEditorStore((s) => (s.placementHint?.kind === 'magnet' ? s.placementHint.edge?.areaId ?? null : null));
  const ring = useEditorStore((s) => (s.placementHint?.kind === 'magnet' ? s.placementHint.edge?.ring ?? 0 : 0));
  const index = useEditorStore((s) => (s.placementHint?.kind === 'magnet' ? s.placementHint.edge?.index ?? 0 : 0));
  const pieces = useMemo<[number, number, number][][]>(() => {
    const segment = areaId === null ? null : placementHintSegment(room, { kind: 'magnet', edge: { areaId, ring, index } });
    if (!segment) return [];
    const y = segment.y + PLACEMENT_HINT_LIFT;
    return segment.pieces.map(([a, b]) => [
      [a[0], y, a[1]],
      [b[0], y, b[1]],
    ]);
  }, [areaId, ring, index, room]);
  // S1-02 §3: no hint line in presentation mode.
  if (presenting) return null;
  return (
    <>
      {pieces.map((points, i) => (
        <Line
          key={i}
          name="placement-hint-edge"
          {...renderExclude('line')}
          points={points}
          color={PLACEMENT_HINT_COLOR}
          lineWidth={3}
          toneMapped={false}
          transparent
          renderOrder={6}
          raycast={() => null}
        />
      ))}
    </>
  );
}
