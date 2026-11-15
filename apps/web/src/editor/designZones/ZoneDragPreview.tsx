import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useDesignZoneEdit } from './designZones.store';
import type { DragView } from '../areaEdit.store';
import { labelLines } from '../areaEdit/wallLabelText';

const OK = '#2563eb';
const BAD = '#b3261e';
const ring = (pts: readonly (readonly number[])[]) => `M${pts.map((p) => p.join(',')).join('L')}Z`;

/** The live issue of a zone drag in zone wording (8b's drag speaks in area codes: outside the room, or an invalid shape). */
export const zoneIssueCode = (code: string): 'DESIGN_ZONE_OUTSIDE_ROOM' | 'DESIGN_ZONE_GEOMETRY' => (/OUTSIDE/.test(code) ? 'DESIGN_ZONE_OUTSIDE_ROOM' : 'DESIGN_ZONE_GEOMETRY');

export function zoneDragLines(t: TFunction, drag: DragView): string[] {
  return [
    ...(drag.labels ? labelLines(t, drag.labels) : []),
    ...(drag.snapKind === 'corner' ? [t('editor.areaEdit.snappedCorner')] : drag.snapKind === 'wall' ? [t('editor.areaEdit.snappedWall')] : []),
    ...(drag.angleDeg !== undefined ? [t('editor.areaEdit.angle', { deg: drag.angleDeg })] : []),
    ...(drag.ok ? [] : drag.issues.slice(0, 1).map((i) => t(`editor.issues.${zoneIssueCode(i.code)}`))),
  ];
}

/**
 * The lightweight preview of a zone drag (the 8b approach): it subscribes ONLY to `drag` (replaced once per animation frame) and draws the candidate
 * outline, the snap ring and the named distances; nothing is extruded, triangulated or validated. Red + dashed = not buildable now (the drag reverts on
 * release; the state is also carried by the dash, not by colour alone).
 */
export const ZoneDragPreview = memo(function ZoneDragPreview({ metresPerPx }: { metresPerPx: number }) {
  const { t } = useTranslation();
  const drag = useDesignZoneEdit((s) => s.drag);
  const px = metresPerPx;
  if (!drag) return null;
  const text = zoneDragLines(t, drag);
  const stroke = drag.ok ? OK : BAD;
  const dash = drag.ok ? undefined : `${8 * px} ${5 * px}`;
  const { outline, holes } = drag.preview;
  const [x, z] = drag.point;
  return (
    <g data-testid="zone-drag-preview" data-ok={drag.ok ? 'true' : 'false'} pointerEvents="none">
      {outline.length >= 3 && <path data-testid="zone-drag-outline" d={[outline, ...holes].map(ring).join(' ')} fillRule="evenodd" fill={drag.ok ? 'rgba(37,99,235,0.14)' : 'rgba(179,38,30,0.14)'} stroke={stroke} strokeWidth={2.5 * px} strokeDasharray={dash} />}
      <circle cx={x} cy={z} r={drag.snapKind === 'none' || drag.snapKind === 'grid' ? 7 * px : 11 * px} fill="none" stroke={stroke} strokeWidth={2.5 * px} strokeDasharray={dash} />
      {text.map((line, i) => (
        <text key={i} data-testid="zone-drag-label" x={x + 16 * px} y={z + (i * 15 + 4) * px} fontSize={13 * px} fill={i === 0 && drag.ok ? '#1e3a8a' : drag.ok ? '#374151' : BAD} stroke="#ffffff" strokeWidth={3.5 * px} paintOrder="stroke" strokeLinejoin="round">
          {line}
        </text>
      ))}
    </g>
  );
});
