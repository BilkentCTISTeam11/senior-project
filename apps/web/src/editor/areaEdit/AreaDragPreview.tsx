import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useAreaEdit, type DragView } from '../areaEdit.store';
import { labelLines } from './wallLabelText';
import { issueText } from './areaEditErrors';
import type { AreaKind } from '../sheets/areaListDraft';

const OK = '#2563eb';
const BAD = '#b3261e';
export function dragLines(t: TFunction, drag: DragView, kind: AreaKind | null): string[] {
  return [
    ...(drag.labels ? labelLines(t, drag.labels) : []),
    ...(drag.chord ? [t('editor.areaEdit.chordInfo', { deg: Math.round(drag.chord.angleDeg), len: drag.chord.lengthM.toFixed(2) })] : []),
    ...(drag.snapKind === 'corner' ? [t('editor.areaEdit.snappedCorner')] : drag.snapKind === 'wall' ? [t('editor.areaEdit.snappedWall')] : []),
    ...(drag.angleDeg !== undefined ? [t('editor.areaEdit.angle', { deg: drag.angleDeg })] : []),
    ...(drag.ok ? [] : drag.issues.slice(0, 1).map((i) => issueText(t, i.code, kind, i.message))),
  ];
}

/** The `aria-live` readout of the live labels, at most 4 Hz (rendered by the toolbar, so the plan layer never re-renders per move). */
export function AreaEditLive() {
  const { t } = useTranslation();
  const drag = useAreaEdit((s) => s.drag);
  const kind = useAreaEdit((s) => s.gesture?.kind ?? null);
  const announce = useAreaEdit((s) => s.announce);
  const live = useThrottledText(drag ? dragLines(t, drag, kind).join('. ') : announce, 250);
  return (
    <span className="sr-only" role="status" aria-live="polite" data-testid="area-edit-live">
      {live}
    </span>
  );
}

const ring = (pts: readonly (readonly number[])[]) => `M${pts.map((p) => p.join(',')).join('L')}Z`;

/**
 * LV-8b §3: the LIGHTWEIGHT drag preview. It subscribes ONLY to `drag` (replaced once per animation frame) and draws an outline,
 * the full wall-to-wall chords, the snap ring, the named distance labels and the angle; nothing here extrudes, triangulates or
 * validates. Red + dashed = unbuildable now (the zone reverts on release); blue = fine. The state is also carried by shape
 * (dashed), not only colour. The label text goes to an `aria-live` node at 4 Hz at most.
 */
export const AreaDragPreview = memo(function AreaDragPreview({ metresPerPx }: { metresPerPx: number }) {
  const { t } = useTranslation();
  const drag = useAreaEdit((s) => s.drag);
  const kind: AreaKind | null = useAreaEdit((s) => s.gesture?.kind ?? null);
  const px = metresPerPx;
  if (!drag) return null;
  const text = dragLines(t, drag, kind);
  const stroke = drag.ok ? OK : BAD;
  const dash = drag.ok ? undefined : `${8 * px} ${5 * px}`;
  const { outline, holes, chords } = drag.preview;
  const [x, z] = drag.point;
  return (
    <g data-testid="area-drag-preview" data-ok={drag.ok ? 'true' : 'false'} pointerEvents="none">
      {outline.length >= 3 && (
        <path
          data-testid="area-drag-outline"
          d={[outline, ...holes].map(ring).join(' ')}
          fillRule="evenodd"
          fill={drag.ok ? 'rgba(37,99,235,0.14)' : 'rgba(179,38,30,0.14)'}
          stroke={stroke}
          strokeWidth={2.5 * px}
          strokeDasharray={dash}
        />
      )}
      {chords.map(
        (c, i) =>
          c && (
            <line key={i} data-testid="area-drag-chord" x1={c[0][0]} y1={c[0][1]} x2={c[1][0]} y2={c[1][1]} stroke={stroke} strokeWidth={2 * px} strokeDasharray={`${10 * px} ${6 * px}`} />
          ),
      )}
      <circle cx={x} cy={z} r={drag.snapKind === 'none' || drag.snapKind === 'grid' ? 7 * px : 11 * px} fill="none" stroke={stroke} strokeWidth={2.5 * px} strokeDasharray={dash} />
      {text.map((line, i) => (
        <text
          key={i}
          data-testid="area-drag-label"
          x={x + 16 * px}
          y={z + (i * 15 + 4) * px}
          fontSize={13 * px}
          fill={i === 0 && drag.ok ? '#1e3a8a' : drag.ok ? '#374151' : BAD}
          stroke="#ffffff"
          strokeWidth={3.5 * px}
          paintOrder="stroke"
          strokeLinejoin="round"
        >
          {line}
        </text>
      ))}
    </g>
  );
});

/** The latest `value`, published at most every `ms` while it keeps changing (the live region must not chatter at 60 Hz). */
function useThrottledText(value: string, ms: number): string {
  const [shown, setShown] = useState('');
  const latest = useRef(value);
  const active = value !== '';
  useEffect(() => {
    latest.current = value;
  });
  useEffect(() => {
    if (!active) {
      const clear = setTimeout(() => setShown(''), 0);
      return () => clearTimeout(clear);
    }
    const first = setTimeout(() => setShown(latest.current), 0);
    const timer = setInterval(() => setShown(latest.current), ms);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active, ms]);
  return shown;
}
