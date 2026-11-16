import { useTranslation } from 'react-i18next';
import { northArrowDirection, northArrowTransform, northToDegrees } from './northAngle';

/** A north arrow drawn at the origin with the given radius: a ring, an arrow turned to north (see `northAngle.ts`) and the letter beyond its tip. */
export function NorthArrow({ radians, radius, fontSize }: { radians: number; radius: number; fontSize: number }) {
  const { t } = useTranslation();
  const [dx, dz] = northArrowDirection(radians);
  const r = radius;
  return (
    <g>
      <circle r={r} className="fill-white stroke-ink-300" strokeWidth={r / 25} />
      <polygon
        data-testid="north-arrow"
        transform={northArrowTransform(radians)}
        points={`0,${-r * 0.8} ${r * 0.3},${r * 0.55} 0,${r * 0.3} ${-r * 0.3},${r * 0.55}`}
        className="fill-emerald-600"
      />
      <text x={dx * r * 1.3} y={dz * r * 1.3} fontSize={fontSize} textAnchor="middle" dominantBaseline="central" className="fill-ink-700 select-none">{t('buildings.north.short')}</text>
    </g>
  );
}

/** The small compass next to the north field: follows what is typed; a ring with no arrow while none is set. */
export function NorthPreview({ radians }: { radians: number | null }) {
  const { t } = useTranslation();
  const label = radians === null ? t('buildings.north.notSet') : t('buildings.north.preview', { deg: northToDegrees(radians) });
  return (
    <svg role="img" aria-label={label} viewBox="-1.9 -1.9 3.8 3.8" className="size-14 shrink-0" data-testid="north-preview">
      {radians === null ? <circle r={1.4} className="fill-white stroke-ink-300" strokeWidth={0.06} strokeDasharray="0.2 0.15" /> : <NorthArrow radians={radians} radius={1.2} fontSize={0.5} />}
    </svg>
  );
}
