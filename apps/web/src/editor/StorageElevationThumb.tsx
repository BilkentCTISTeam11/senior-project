/**
 * CV3-09m (09m1) — a read-only mini front elevation of a storage module's interior, drawn like the interior editor's elevation
 * (the same zone boxes, door hatch, glass tint and `ZoneGlyph`s, from the same resolved layout) but without any control. The creation
 * flow's interior cards use it to show what each preset does to the module the plan built. Decorative: the card names it.
 */
import { useId } from 'react';
import type { InteriorView } from './storageInterior';
import { ZoneGlyph } from './StorageInteriorEditor';

interface Props {
  view: InteriorView;
  /** The module's outer size, metres (the box the zones stand in). */
  width: number;
  height: number;
  /** The box the drawing is fitted into, px. */
  maxW: number;
  maxH: number;
}

export function StorageElevationThumb({ view, width, height, maxW, maxH }: Props) {
  const id = useId();
  const resolved = view.resolved;
  if (!resolved) return null;
  const envW = width * 1000;
  const envH = height * 1000;
  const s = Math.min(maxW / envW, maxH / envH);
  const drawW = Math.ceil(envW * s);
  const drawH = Math.ceil(envH * s);
  const panelMm = view.ctx.panelMm;
  const px = (xu: number) => (panelMm + xu / 10) * s;
  const py = (yu: number) => drawH - (view.plinthMm + panelMm + yu / 10) * s;
  const last = resolved.bays[resolved.bays.length - 1]!;
  return (
    <svg width={drawW} height={drawH} viewBox={`0 0 ${drawW} ${drawH}`} aria-hidden="true" focusable="false" className="text-ink-950" data-testid="storage-elevation-thumb">
      <defs>
        <pattern id={`${id}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" strokeWidth="1" opacity="0.25" />
        </pattern>
      </defs>
      <rect x={0} y={0} width={drawW} height={drawH - view.plinthMm * s} fill="none" stroke="currentColor" strokeWidth={1.5} />
      {resolved.topBox && <rect x={px(0)} y={py(resolved.topBox[1])} width={px(last.x1) - px(0)} height={((resolved.topBox[1] - resolved.topBox[0]) / 10) * s} fill="currentColor" opacity={0.12} />}
      {resolved.bays.map((b, bi) =>
        b.zones.map((z) => {
          const x = px(b.x0);
          const y = py(z.y1);
          const w = ((b.x1 - b.x0) / 10) * s;
          const h = ((z.y1 - z.y0) / 10) * s;
          return (
            <g key={`${bi}-${z.key}`}>
              <rect x={x} y={y} width={w} height={h} className="fill-ink-100" stroke="currentColor" strokeWidth={1} />
              {z.front === 'DOOR' && <rect x={x} y={y} width={w} height={h} fill={`url(#${id}-hatch)`} />}
              {z.front === 'GLASS' && <rect x={x} y={y} width={w} height={h} fill="#7dd3fc" opacity={0.3} />}
              <ZoneGlyph kind={z.kind} n={z.n} x={x} y={y} w={w} h={h} />
            </g>
          );
        }),
      )}
    </svg>
  );
}
