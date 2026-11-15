import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { createWallIndex, designLayerIssues, designOf, effectiveRoom, labelsFor, type WallIndex } from '@keyif/scene-engine';
import { CEILING_OPENING_LIMITS, type CeilingOpening, type Vec2 } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useProfiledRoom } from '../wallProfile.store';
import { planMapper } from '../areaEdit/planMapper';
import { labelLines } from '../areaEdit/wallLabelText';
import { isMultiTouchGesture, onSecondFinger } from '../three/touchGesture';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import { zonesOf } from '../designZones/designZoneActions';
import { createOpening, layerRefusal, nudgeOpening, openingsOf, releaseOpening, withOpening } from './designOpeningActions';
import { useDesignOpeningEdit, type OpeningHandle } from './designOpenings.store';
import { openingCorners, r2, resizeFromCorner, rotateKnob, rotateTowards, snapToClearance, type OpeningRectLike } from './openingGeometry';
import { openingNoticeText } from './openingText';

const HIT_PX = 22; // radius of a 44 px target
const DOT_PX = 6.5;
const TAP_PX = 5;
const KNOB_PX = 28;
const BLUE = '#2563eb';
const GREY = '#6b7280';
const RED = '#b3261e';
const ringPath = (pts: readonly (readonly number[])[]) => `M${pts.map((q) => q.join(',')).join('L')}Z`;
const frame = (cb: () => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (cb(), 0));
const unframe = (id: number | null) => {
  if (id !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
};

interface Runtime {
  pointerId: number;
  key: string;
  id: string;
  handle: OpeningHandle;
  from: Vec2;
  base: OpeningRectLike;
  start: { x: number; y: number };
  last: { x: number; y: number };
  moved: boolean;
  raf: number | null;
  queued: boolean;
  el: Element | null;
  svg: SVGSVGElement | null;
}

const rectOf = (o: OpeningRectLike): OpeningRectLike => ({ x: o.x, z: o.z, width: o.width, depth: o.depth, rotationY: o.rotationY });

/** The candidate rectangle of a gesture at pointer position `p` (room metres). Pure of the DOM; snaps only with the toggle on. */
export function candidateRect(base: OpeningRectLike, handle: OpeningHandle, from: Vec2, p: Vec2, polygon: readonly Vec2[], snapOn: boolean, metresPerPx: number): OpeningRectLike {
  if (handle.type === 'corner') return resizeFromCorner(base, handle.index, p);
  if (handle.type === 'rotate') return { ...base, rotationY: rotateTowards(base, p, polygon, snapOn) };
  const moved = { ...base, x: r2(base.x + p[0] - from[0]), z: r2(base.z + p[1] - from[1]) };
  return snapOn ? snapToClearance(moved, polygon, 12 * metresPerPx) : moved;
}

/**
 * LV-8g-2 (spec §4.5): the skylight layer of the 2D plan, one child of `FloorPlanView`, mounted only with `VITE_DESIGN_OPENINGS_EDIT`. While the "Işıklık"
 * panel is open every stored opening is drawn as a rectangle crossed by its diagonals; the SELECTED one has 44 px handles: four corners (resize, the
 * opposite corner stays), a rotate knob (15 degree steps or a wall direction), and the body (move, snapping to the 0.50 m clearance line of the walls).
 * A drag shows a lightweight preview with named-wall labels and the engine's refusal live; the rules run on the release and the release is ONE scene
 * `commit()`. The "Işıklık ekle" tool draws a rectangle by press-drag (a tap places a 1 x 1 m one). Second finger and Esc cancel. Renders nothing while closed.
 */
export function DesignOpeningsPlanLayer() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designOpeningsEnabled && !s.readOnly);
  const open = useDesignOpeningEdit((s) => s.open);
  const room = useEditorStore((s) => s.room);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const baseline = useEditorStore((s) => s.designZonesBaseline);
  const zoom = useEditorStore((s) => s.planZoom);
  const selectedId = useDesignOpeningEdit((s) => s.selectedId);
  const tool = useDesignOpeningEdit((s) => s.tool);
  const drag = useDesignOpeningEdit((s) => s.drag);
  const gRef = useRef<SVGGElement>(null);
  const run = useRef<Runtime | null>(null);
  const add = useRef<{ down: Vec2; pointerId: number } | null>(null);
  const [mpp, setMpp] = useState(0.01);
  const [rubber, setRubber] = useState<{ rect: OpeningRectLike; blocked: boolean } | null>(null);
  const active = enabled && open && room !== null;
  const svgOf = () => gRef.current?.ownerSVGElement ?? null;

  useLayoutEffect(() => {
    if (!active) return;
    const measure = () => {
      const m = planMapper(svgOf()).metresPerPx;
      setMpp((cur) => (Math.abs(cur - m) / m > 0.005 ? m : cur));
    };
    measure();
    window.addEventListener('resize', measure);
    const svg = svgOf();
    const ro = typeof ResizeObserver === 'function' && svg ? new ResizeObserver(measure) : null;
    if (ro && svg) ro.observe(svg);
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [active, zoom, room?.floorPolygon]);

  const openings = useMemo(() => openingsOf(layer ?? []), [layer]);
  const selected = openings.find((o) => o.id === selectedId);
  useEffect(() => {
    if (active && selectedId && !openings.some((o) => o.id === selectedId)) useDesignOpeningEdit.getState().select(null);
  }, [active, selectedId, openings]);
  const profiledForIssues = useProfiledRoom(room); // LV-8k-2
  const redIds = useMemo(() => {
    if (!active || !room || openings.length === 0) return new Set<string>();
    const issues = designLayerIssues(layer ?? [], designOf(effectiveRoom(profiledForIssues ?? room, { designZones: layer })), baseline ?? []);
    return new Set(issues.filter((i) => i.severity === 'BLOCK').flatMap((i) => [...i.zoneIds, ...(typeof i.details?.otherZoneId === 'string' ? [i.details.otherZoneId] : [])]));
  }, [active, room, profiledForIssues, layer, baseline, openings.length]);

  const cancel = useCallback(() => {
    const rt = run.current;
    if (rt) {
      unframe(rt.raf);
      try {
        (rt.el as Element & { releasePointerCapture?: (id: number) => void } | null)?.releasePointerCapture?.(rt.pointerId);
      } catch {
        /* not captured */
      }
      run.current = null;
    }
    add.current = null;
    setRubber(null);
    useDesignOpeningEdit.getState().cancelGesture();
  }, []);
  useEffect(() => {
    if (!active) return;
    const off = onSecondFinger(() => cancel());
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (run.current || add.current) cancel();
      else if (useDesignOpeningEdit.getState().tool !== 'select') useDesignOpeningEdit.getState().setTool('select');
    };
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', cancel);
    return () => {
      off();
      window.removeEventListener('keydown', esc);
      window.removeEventListener('blur', cancel);
    };
  }, [active, cancel]);
  useEffect(() => () => cancel(), [cancel]);

  const wallIndex = useMemo(() => (room ? (createWallIndex(room) as WallIndex) : null), [room]);
  const snapOn = () => useDesignZoneEdit.getState().snapOn;

  const preview = useCallback(
    (rt: Runtime) => {
      rt.raf = null;
      rt.queued = false;
      if (run.current !== rt || !room || !wallIndex) return;
      const m = planMapper(rt.svg);
      const rect = candidateRect(rt.base, rt.handle, rt.from, m.toRoom(rt.last.x, rt.last.y), room.floorPolygon, snapOn(), m.metresPerPx);
      const current = openingsOf(zonesOf()).find((o) => o.id === rt.id);
      const refusal = current ? layerRefusal(withOpening(zonesOf(), { ...current, ...rect }), rt.id) : null;
      useDesignOpeningEdit.getState().setDrag({ rect, refusal, lines: labelLines(t, labelsFor(wallIndex, [rect.x, rect.z])) });
    },
    [room, wallIndex, t],
  );

  if (!active || !room) return null;
  const px = mpp;
  const ui = useDesignOpeningEdit.getState;

  const begin = (e: ReactPointerEvent, o: CeilingOpening, handle: OpeningHandle) => {
    if (run.current || e.button > 0 || !e.isPrimary || isMultiTouchGesture()) return;
    e.stopPropagation();
    const svg = svgOf();
    const m = planMapper(svg);
    const el = e.currentTarget;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      /* a synthetic pointer cannot be captured */
    }
    if (o.id !== selectedId) ui().select(o.id);
    const g = ui().beginGesture({ id: o.id, handle });
    run.current = { pointerId: e.pointerId, key: g.key, id: o.id, handle, from: m.toRoom(e.clientX, e.clientY), base: rectOf(o), start: { x: e.clientX, y: e.clientY }, last: { x: e.clientX, y: e.clientY }, moved: false, raf: null, queued: false, el, svg };
  };
  const move = (e: ReactPointerEvent) => {
    const rt = run.current;
    if (!rt || e.pointerId !== rt.pointerId) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) return end(e);
    rt.last = { x: e.clientX, y: e.clientY };
    if (!rt.moved && Math.hypot(e.clientX - rt.start.x, e.clientY - rt.start.y) > TAP_PX) rt.moved = true;
    if (rt.moved && !rt.queued) {
      rt.queued = true;
      rt.raf = frame(() => preview(rt));
    }
  };
  const end = (e: ReactPointerEvent) => {
    const rt = run.current;
    if (!rt || e.pointerId !== rt.pointerId) return;
    unframe(rt.raf);
    try {
      (rt.el as Element & { releasePointerCapture?: (id: number) => void } | null)?.releasePointerCapture?.(rt.pointerId);
    } catch {
      /* already released */
    }
    run.current = null;
    if (ui().gesture?.key !== rt.key) return; // a second finger / Esc already cancelled it
    ui().endGesture();
    if (!rt.moved) return;
    const m = planMapper(rt.svg);
    // The release flushes the last pointer position (not a pending frame); the layer rules run once.
    const rect = candidateRect(rt.base, rt.handle, rt.from, m.toRoom(e.clientX, e.clientY), room.floorPolygon, snapOn(), m.metresPerPx);
    if (releaseOpening(rt.id, rect) === 'committed') ui().setAnnounce(t('editor.design.skylight.moved'));
  };

  const addRect = (a: Vec2, b: Vec2): OpeningRectLike => {
    const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    const [z0, z1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    const clamp = (v: number) => Math.min(CEILING_OPENING_LIMITS.maxSide, Math.max(CEILING_OPENING_LIMITS.minSide, v));
    return { x: r2((x0 + x1) / 2), z: r2((z0 + z1) / 2), width: r2(clamp(x1 - x0)), depth: r2(clamp(z1 - z0)), rotationY: 0 };
  };
  const bgDown = (e: ReactPointerEvent) => {
    if (add.current || e.button > 0 || !e.isPrimary || isMultiTouchGesture()) return;
    const m = planMapper(svgOf());
    add.current = { down: m.toRoom(e.clientX, e.clientY), pointerId: e.pointerId };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
  };
  const bgMove = (e: ReactPointerEvent) => {
    const a = add.current;
    if (!a || e.pointerId !== a.pointerId) return;
    const m = planMapper(svgOf());
    const p = m.toRoom(e.clientX, e.clientY);
    if (Math.hypot(p[0] - a.down[0], p[1] - a.down[1]) < TAP_PX * m.metresPerPx) return;
    const rect = addRect(a.down, p);
    const candidate = { id: 'new', kind: 'CEILING_OPENING', ...rect, wellDepth: 0.3, host: 'ROOF' } as CeilingOpening;
    setRubber({ rect, blocked: layerRefusal([...zonesOf(), candidate], 'new') !== null });
  };
  const bgUp = (e: ReactPointerEvent) => {
    const a = add.current;
    if (!a || e.pointerId !== a.pointerId) return;
    add.current = null;
    setRubber(null);
    const m = planMapper(svgOf());
    const p = m.toRoom(e.clientX, e.clientY);
    const tap = Math.hypot(p[0] - a.down[0], p[1] - a.down[1]) < TAP_PX * m.metresPerPx;
    const rect = tap ? { x: r2(p[0]), z: r2(p[1]), width: 1, depth: 1 } : addRect(a.down, p);
    if (createOpening(rect.x, rect.z, rect.width, rect.depth)) {
      ui().setTool('select');
      ui().setAnnounce(t('editor.design.skylight.added'));
    }
  };
  const onKey = (e: React.KeyboardEvent, o: CeilingOpening) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    nudgeOpening(o.id, e.key as 'ArrowLeft', { shift: e.shiftKey, alt: e.altKey });
  };

  const draw = (o: OpeningRectLike, key: string, props: { stroke: string; fill?: string; dashed?: boolean; width?: number }) => {
    const c = openingCorners(o);
    return (
      <g key={key} pointerEvents="none">
        <path d={ringPath(c)} fill={props.fill ?? 'none'} fillOpacity={0.3} stroke={props.stroke} strokeWidth={(props.width ?? 1.5) * px} strokeDasharray={props.dashed ? `${6 * px} ${4 * px}` : undefined} />
        <line x1={c[0]![0]} y1={c[0]![1]} x2={c[2]![0]} y2={c[2]![1]} stroke={props.stroke} strokeWidth={px} />
        <line x1={c[1]![0]} y1={c[1]![1]} x2={c[3]![0]} y2={c[3]![1]} stroke={props.stroke} strokeWidth={px} />
      </g>
    );
  };

  const hit = (cx: number, cy: number, label: string, testid: string, handle: OpeningHandle, o: CeilingOpening, cursor: string) => (
    <g key={testid + (handle.type === 'corner' ? handle.index : '')} data-testid={testid}>
      <circle cx={cx} cy={cy} r={DOT_PX * px} fill="#fff" stroke={BLUE} strokeWidth={2 * px} pointerEvents="none" />
      <circle cx={cx} cy={cy} r={HIT_PX * px} fill="transparent" style={{ cursor, touchAction: 'none' }} role="button" aria-label={label} tabIndex={0} onPointerDown={(e) => begin(e, o, handle)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => cancel()} onKeyDown={(e) => onKey(e, o)} />
    </g>
  );

  return (
    <g ref={gRef} data-testid="design-openings-layer" data-tool={tool}>
      {openings.map((o) => {
        const sel = o.id === selectedId;
        const red = redIds.has(o.id);
        const c = openingCorners(o);
        return (
          <g key={o.id} data-testid="plan-opening" data-zone-id={o.id} data-selected={sel ? 'true' : undefined} data-red={red ? 'true' : undefined}>
            {draw(o, 'sym', { stroke: red ? RED : sel ? BLUE : GREY, fill: red ? RED : BLUE, width: sel ? 2.5 : 1.5 })}
            <path d={ringPath(c)} fill="transparent" role="button" tabIndex={0} aria-label={t('editor.design.skylight.body', { name: o.name ?? t('editor.design.skylight.title') })} style={{ cursor: sel ? 'move' : 'pointer', touchAction: 'none' }} onPointerDown={(e) => tool === 'select' && begin(e, o, { type: 'body' })} onPointerMove={move} onPointerUp={end} onPointerCancel={() => cancel()} onKeyDown={(e) => onKey(e, o)} />
          </g>
        );
      })}
      {selected && tool === 'select' && (
        <g data-testid="opening-handles">
          {openingCorners(selected).map((c, i) => hit(c[0], c[1], t('editor.design.skylight.corner', { n: i + 1 }), 'opening-corner', { type: 'corner', index: i }, selected, 'nwse-resize'))}
          {(() => {
            const knob = rotateKnob(selected, KNOB_PX * px);
            const edge = rotateKnob(selected, 0);
            return (
              <>
                <line x1={edge[0]} y1={edge[1]} x2={knob[0]} y2={knob[1]} stroke={BLUE} strokeWidth={px} pointerEvents="none" />
                {hit(knob[0], knob[1], t('editor.design.skylight.rotate'), 'opening-rotate', { type: 'rotate' }, selected, 'grab')}
              </>
            );
          })()}
          <text data-testid="opening-size" x={selected.x} y={selected.z} fontSize={11 * px} textAnchor="middle" dominantBaseline="middle" fill={BLUE} pointerEvents="none">
            {Math.round(selected.width * 100)}×{Math.round(selected.depth * 100)}
          </text>
        </g>
      )}
      {drag && selected && (
        <g data-testid="opening-drag" data-refused={drag.refusal ? 'true' : undefined}>
          {draw(drag.rect, 'drag', { stroke: drag.refusal ? RED : BLUE, fill: drag.refusal ? RED : BLUE, dashed: true, width: 2 })}
          {drag.lines.map((line, i) => (
            <text key={i} x={drag.rect.x} y={drag.rect.z + (i + 1) * 13 * px} fontSize={11 * px} textAnchor="middle" fill={drag.refusal ? RED : BLUE} pointerEvents="none" data-testid="opening-label">
              {line}
            </text>
          ))}
          {drag.refusal && (
            <text data-testid="opening-refusal" x={drag.rect.x} y={drag.rect.z - (drag.rect.depth / 2 + 10 * px)} fontSize={11 * px} textAnchor="middle" fill={RED} pointerEvents="none">
              {openingNoticeText(t, drag.refusal)}
            </text>
          )}
        </g>
      )}
      {tool === 'add' && (
        <>
          <rect data-testid="design-openings-bg" x={-1000} y={-1000} width={2000} height={2000} fill="transparent" style={{ touchAction: 'none', cursor: 'crosshair' }} onPointerDown={bgDown} onPointerMove={bgMove} onPointerUp={bgUp} onPointerCancel={() => cancel()} />
          {rubber && draw(rubber.rect, 'rubber', { stroke: rubber.blocked ? RED : BLUE, fill: rubber.blocked ? RED : BLUE, dashed: true, width: 2 })}
        </>
      )}
    </g>
  );
}
