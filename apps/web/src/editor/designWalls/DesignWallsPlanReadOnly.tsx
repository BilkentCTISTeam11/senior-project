import { useMemo } from 'react';
import { designOf, effectiveRoom, structureCorners, type DesignRoom } from '@keyif/scene-engine';
import { isDesignZoneOfKind, type NewWall } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useProfiledRoom } from '../wallProfile.store';
import { finishColor } from '../designZones/zoneColors';
import { designWallsEditEnabled } from './designWallsGate';
import { useDesignWallEdit } from './designWalls.store';

const ringPath = (pts: readonly (readonly number[])[]) => `M${pts.map((q) => q.join(',')).join('L')}Z`;

/**
 * LV-8f: the plan's read-only drawing of what the design layer built (joinery boxes, new walls). The plan draws `room.structures` (facts), so without
 * this a stored layer would be invisible in 2D whenever the wall editor is off. No handles, no pointer events. While the wall panel is open the edit
 * layer (`DesignWallsPlanLayer`) draws them instead. Nothing renders for a design without a layer.
 */
export function DesignWallsPlanReadOnly() {
  const room = useEditorStore((s) => s.room);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const editing = useDesignWallEdit((s) => s.open) && designWallsEditEnabled();
  const has = Boolean(layer?.some((z) => z.kind === 'JOINERY' || z.kind === 'NEW_WALL'));
  const profiled = useProfiledRoom(room); // LV-8k-2
  const design = useMemo(() => (has && profiled ? designOf(effectiveRoom(profiled, { designZones: layer }) as DesignRoom) : null), [has, profiled, layer]);
  if (!design || editing) return null;
  const walls = (layer ?? []).filter((z): z is NewWall => isDesignZoneOfKind(z, 'NEW_WALL'));
  return (
    <g data-testid="design-walls-readonly" pointerEvents="none">
      {walls.map((w) => (
        <path key={w.id} data-testid="readonly-newwall" d={ringPath(structureCorners({ id: w.id, kind: 'WALL', shape: 'RECT', x: w.x, z: w.z, width: w.width, depth: w.depth, rotationY: w.rotationY, ...(w.drop !== undefined ? { drop: w.drop } : {}) }))} fill={finishColor(w.finish)} fillOpacity={0.6} stroke="#6b7280" strokeWidth={0.015} strokeDasharray={w.drop !== undefined ? '0.06 0.04' : undefined} />
      ))}
      {design.joinery.map((j) => (
        <path key={j.zoneId} data-testid="readonly-joinery" d={ringPath(j.footprint)} fill={finishColor(j.finish, '#c9b79c')} fillOpacity={0.6} stroke="#6b4f2a" strokeWidth={0.012} strokeDasharray="0.06 0.03" />
      ))}
    </g>
  );
}
