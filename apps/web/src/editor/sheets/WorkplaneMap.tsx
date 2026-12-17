import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RenderLight } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { currentRenderSource } from '../render/renderSource';
import { resolveBulbPositions } from '../render/renderBulbs';
import { disposeIesMaps, iesYawDeg, resolveIesMapsForLights } from '../render/iesResolve';
import type { ParsedIesProfile } from '../render/iesTexture';
import { onLampShadowRefresh } from '../three/lampShadows';
import { sampleWorkingPlane, type PlaneCell } from '../workingPlane';

export interface WorkplaneInput {
  polygon: readonly Vec2[];
  inventory: ReadonlyMap<string, RenderLight>;
}

const bands = [
  [0, '#25334b'], [50, '#325f83'], [100, '#3b9290'],
  [150, '#95ca9b'], [300, '#f1db89'], [500, '#f09652'],
] as const;

const colourOf = (value: number) => bands.findLast(([level]) => value >= level)?.[1] ?? bands[0][1];

/** Dimmer and Kelvin changes never re-fetch the same distributions. This component is only mounted
 * while the map is open. A late response cannot replace a more recent distribution. */
function useProfiles(lights: readonly RenderLight[]) {
  const latest = useRef(lights);
  useLayoutEffect(() => { latest.current = lights; }, [lights]);
  const key = JSON.stringify(lights.filter((l) => l.profileId || l.customIesUrl).map((l) =>
    [l.id, l.customIesUrl, l.profileId, Math.round(iesYawDeg(l))]));
  const [resolved, setResolved] = useState<{ key: string; maps: Map<string, ParsedIesProfile> }>();
  useEffect(() => {
    if (key === '[]') return;
    const controller = new AbortController();
    let active: Map<string, ParsedIesProfile> | undefined;
    void resolveIesMapsForLights(latest.current, { signal: controller.signal }).then((maps) => {
      if (controller.signal.aborted) return disposeIesMaps(maps);
      active = maps;
      setResolved({ key, maps });
    });
    return () => {
      controller.abort();
      disposeIesMaps(active);
    };
  }, [key]);
  return { maps: resolved?.key === key ? resolved.maps : undefined, loading: key !== '[]' && resolved?.key !== key };
}

export function WorkplaneMap({ polygon, inventory, solo }: WorkplaneInput & { solo: string | null }) {
  const { t } = useTranslation();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [cm, setCm] = useState(75);
  const [at, setAt] = useState<number | null>(null);
  const [models, setModels] = useState(() => ({ root: currentRenderSource()?.scene }));
  useEffect(() => {
    let pending = 0;
    const stop = onLampShadowRefresh(() => {
      if (!pending) pending = window.requestAnimationFrame(() => {
        pending = 0;
        setModels({ root: currentRenderSource()?.scene });
      });
    });
    return () => { stop(); if (pending) window.cancelAnimationFrame(pending); };
  }, []);
  const lights = useMemo(() => {
    const root = models.root ?? currentRenderSource()?.scene;
    const selected = [...inventory.values()].filter((light) => light.lumens > 0 && (!solo || solo === light.id));
    return resolveBulbPositions(selected, (key) => root?.getObjectByName('placed-item-' + key));
    // A model load can replace a placeholder without changing the document.
  }, [inventory, solo, models]);
  const { maps, loading } = useProfiles(lights);
  const grid = useMemo(() => sampleWorkingPlane(polygon, cm / 100, lights, maps), [polygon, cm, lights, maps]);
  if (!lights.length) return <p className="mt-2 text-xs">{t('editor.lightMapNone')}</p>;
  if (!grid) return <p className="mt-2 text-xs">{t('editor.lightMapNoArea')}</p>;

  const { cols, rows, cells, width, depth, x0, z0, dx, dz } = grid;
  const active = at !== null && cells[at] ? at : Math.floor(cells.length / 2);
  const label = (cell: PlaneCell) => t('editor.lightMapCell', {
    x: Math.round((cell.x - x0) * 100), z: Math.round((cell.z - z0) * 100), lux: Math.round(cell.lux),
  });
  const move = (key: string, cell: PlaneCell) => {
    const x = Number(key === 'ArrowRight') - Number(key === 'ArrowLeft');
    const y = Number(key === 'ArrowDown') - Number(key === 'ArrowUp');
    for (let d = 1; d <= Math.max(cols, rows); d++) {
      const index = cells.findIndex((c) => c.row === cell.row + d * y && c.col === cell.col + d * x);
      if (index < 0) continue;
      setAt(index);
      document.getElementById(id + '-lux-' + index)?.focus({ preventScroll: true });
      break;
    }
  };
  const missing = lights.filter((l) => (l.profileId || l.customIesUrl) && !maps?.has(l.id)).length;
  const rings = lights.filter((l) => (l.bulbSource === 'RING' || l.bulbSource === 'SURFACE')).length;
  const outline = polygon.map(([x, z]) => [x - x0, z - z0].join(',')).join(' ');
  return (
    <div className="space-y-2 pb-1 text-xs text-ink-700" data-testid="workplane-map">
      <p>{t('editor.lightPlaneMethod')}</p>
      <label className="block">
        <span className="flex justify-between gap-2"><span>{t('editor.lightHeight')}</span><b>{cm} cm</b></span>
        <input type="range" min={0} max={150} step={5} value={cm} aria-valuetext={cm + ' cm'}
          className="h-8 w-full accent-emerald-700" onChange={(e) => setCm(Number(e.target.value))} />
      </label>
      <div className="flex gap-1">
        {[0, 75, 90].map((value) => (
          <button type="button" key={value} className="min-h-10 flex-1 rounded-md border border-ink-200 bg-white aria-pressed:border-emerald-700 aria-pressed:text-emerald-800"
            onClick={() => setCm(value)} aria-pressed={cm === value}>{value} cm</button>
        ))}
      </div>
      <svg role="grid" aria-label={t('editor.lightPlane')} aria-rowcount={rows} aria-colcount={cols}
        viewBox={[-0.04, -0.04, width + 0.08, depth + 0.08].join(' ')} className="mx-auto max-h-60 w-full" aria-busy={loading}>
        <defs><clipPath id={id + '-plan'}><polygon points={outline} /></clipPath></defs>
        <g clipPath={'url(#' + id + '-plan)'} shapeRendering="crispEdges">
          {Array.from({ length: rows }, (_, row) => (
            <g role="row" key={row} aria-rowindex={row + 1}>
              {cells.map((cell, index) => cell.row !== row ? null : (
                <rect key={cell.col} role="gridcell" aria-colindex={cell.col + 1} aria-selected={active === index}
                  aria-label={label(cell)} id={id + '-lux-' + index} tabIndex={active === index ? 0 : -1}
                  x={cell.col * dx} y={row * dz} width={dx} height={dz} fill={colourOf(cell.lux)}
                  className="cursor-crosshair focus:outline-none" onFocus={() => setAt(index)} onClick={() => setAt(index)}
                  onKeyDown={(event) => {
                    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
                    event.preventDefault();
                    move(event.key, cell);
                  }} />
              ))}
            </g>
          ))}
        </g>
        <polygon points={outline} fill="none" stroke="#263849" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
        <circle cx={cells[active]!.x - x0} cy={cells[active]!.z - z0} r={Math.min(dx, dz) * 0.45}
          stroke="white" strokeWidth={2} vectorEffect="non-scaling-stroke" fill="#172c3c" pointerEvents="none" />
      </svg>
      <div className="flex text-center text-[10px] tabular-nums" aria-hidden="true">
        {bands.map(([n, colour]) => <span key={n} className="flex-1 border-t-4 pt-1" style={{ borderColor: colour }}>{n}{n === 500 ? '+' : ''}</span>)}
        <span className="pl-1 pt-2">lx</span>
      </div>
      <p className="font-medium tabular-nums" role="status">{label(cells[active]!)}</p>
      <p>{t('editor.lightMapHint')}</p>
      <div className="rounded-lg bg-white p-2 tabular-nums">
        <b>{t('editor.lightPlaneStats', { min: Math.round(grid.min), mean: Math.round(grid.mean), max: Math.round(grid.max) })}</b>
        {grid.mean > 0 && <p>{t('editor.lightUniformity', { ratio: Math.round(grid.uniformity * 100) + '%' })}</p>}
      </div>
      <p>{loading ? t('editor.lightMapLoading') : t('editor.lightProfileCount', { count: maps?.size ?? 0, total: lights.length })}</p>
      {!loading && missing > 0 && <p className="text-amber-800">{t('editor.lightMapFallback', { count: missing })}</p>}
      {rings > 0 && <p className="text-amber-800">{t('editor.lightRingCount', { count: rings })}</p>}
    </div>
  );
}
