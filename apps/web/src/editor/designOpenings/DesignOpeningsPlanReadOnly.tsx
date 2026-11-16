import { useMemo } from 'react';
import { designOf, effectiveRoom, type DesignRoom } from '@keyif/scene-engine';
import { isDesignZoneOfKind, type CeilingOpening } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { designOpeningsEditEnabled } from './designOpeningsGate';
import { useDesignOpeningEdit } from './designOpenings.store';
import { openingCorners } from './openingGeometry';

const ringPath = (pts: readonly (readonly number[])[]) => `M${pts.map((q) => q.join(',')).join('L')}Z`;

/**
 * LV-8g-2: the plan's read-only drawing of the skylights of a stored layer (a rectangle crossed by its diagonals; dashed grey when the engine dropped it
 * for the current room). Without it a stored opening would be invisible in 2D whenever the skylight editor is off. No handles, no pointer events. While
 * the "Işıklık" panel is open the edit layer draws them instead. Nothing renders for a design without an opening.
 */
export function DesignOpeningsPlanReadOnly() {
  const room = useEditorStore((s) => s.room);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const editing = useDesignOpeningEdit((s) => s.open) && designOpeningsEditEnabled();
  const stored = useMemo(() => (layer ?? []).filter((z): z is CeilingOpening => isDesignZoneOfKind(z, 'CEILING_OPENING')), [layer]);
  const applied = useMemo(() => (stored.length > 0 && room ? new Set(designOf(effectiveRoom(room, { designZones: layer }) as DesignRoom).ceilingOpenings.map((o) => o.id)) : null), [stored.length, room, layer]);
  if (!applied || editing) return null;
  return (
    <g data-testid="design-openings-readonly" pointerEvents="none">
      {stored.map((o) => {
        const c = openingCorners(o);
        const ok = applied.has(o.id);
        const stroke = ok ? '#2563eb' : '#6b7280';
        return (
          <g key={o.id} data-testid="readonly-opening" data-zone-id={o.id} data-applied={ok ? 'true' : 'false'}>
            <path d={ringPath(c)} fill={ok ? '#2563eb' : 'none'} fillOpacity={0.25} stroke={stroke} strokeWidth={0.015} strokeDasharray={ok ? undefined : '0.06 0.04'} />
            <line x1={c[0]![0]} y1={c[0]![1]} x2={c[2]![0]} y2={c[2]![1]} stroke={stroke} strokeWidth={0.01} />
            <line x1={c[1]![0]} y1={c[1]![1]} x2={c[3]![0]} y2={c[3]![1]} stroke={stroke} strokeWidth={0.01} />
          </g>
        );
      })}
    </g>
  );
}
