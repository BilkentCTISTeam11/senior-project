import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  cachedWallIndex,
  createDragContext,
  createSnapIndex,
  createWallIndex,
  designLayerIssues,
  designOf,
  effectiveRoom,
  labelsFor,
  pointInRegion,
  snapPoint,
  wallsOf,
  zoneEditRoom,
  zoneHandles,
  zoneSplit,
  type DragContext,
  type DragOptions,
  type EditableZone,
  type Handle,
  type HandleSpec,
  type SnapIndex,
  type WallIndex,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useProfiledRoom } from '../wallProfile.store';
import { isMultiTouchGesture, onSecondFinger } from '../three/touchGesture';
import { type DragView } from '../areaEdit.store';
import { handleKey } from '../areaEdit/areaEditActions';
import { handleLabelText } from '../areaEdit/AreaEditLayer';
import { computeDragView, type DragFrame } from '../areaEdit/handleSource';
import type { PlanRoom } from '../areaEdit/areaEditDraft';
import { planMapper, type PlanMapper } from '../areaEdit/planMapper';
import { labelLines } from '../areaEdit/wallLabelText';
import { createZone, nudgeZoneHandle, rectPolygon, releaseZoneDrag, splitSurface, zonesOfSurface, zoneVertexCommand, MAX_ZONE_VERTICES } from './designZoneActions';
import { useDesignZoneEdit } from './designZones.store';
import { finishColor } from './zoneColors';
import { ZoneDragPreview } from './ZoneDragPreview';

const HIT_PX = 22; // radius of a 44 px target
const DOT_PX = 6.5;
const TAP_PX = 5;
const MAX_STATIC_LABELS = 6;
const BLUE = '#2563eb';
const GREY = '#6b7280';
const RED = '#b3261e';
const r2 = (v: number) => Math.round(v * 100) / 100;
const frame = (cb: () => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (cb(), 0));
const unframe = (id: number | null) => {
  if (id !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
};
const ringPath = (pts: readonly (readonly number[])[]) => `M${pts.map((q) => q.join(',')).join('L')}Z`;
const zonePath = (z: EditableZone) => [z.polygon, ...(z.holes ?? [])].map(ringPath).join(' ');

interface Runtime {
  pointerId: number;
  key: string;
  zoneId: string;
  handle: Handle;
  frame: DragFrame;
  svg: SVGSVGElement | null;
  start: { x: number; y: number };
  last: { x: number; y: number };
  moved: boolean;
  raf: number | null;
  queued: boolean;
  el: Element | null;
  tap: 'none' | 'vertex' | 'insert' | 'pick';
  t: TFunction;
}

/** The zones of `surface` under a point, smallest first (the smallest is picked; the same spot again cycles): point-in-region on the plane, no mesh picking. */
export function zonesUnder(zones: readonly EditableZone[], p: Vec2): string[] {
  return zones
    .filter((z) => pointInRegion(p, { outline: z.polygon as Vec2[], holes: (z.holes ?? []) as Vec2[][] }))
    .map((z) => ({ id: z.id, size: Math.abs(z.polygon.reduce((a, q, i) => a + (q[0] * z.polygon[(i + 1) % z.polygon.length]![1] - z.polygon[(i + 1) % z.polygon.length]![0] * q[1]), 0)) / 2 }))
    .sort((a, b) => a.size - b.size)
    .map((h) => h.id);
}
export function pickZoneAt(zones: readonly EditableZone[], p: Vec2, current: string | null): string | null {
  const hits = zonesUnder(zones, p);
  if (hits.length === 0) return null;
  const at = hits.indexOf(current ?? '');
  return hits[at < 0 ? 0 : (at + 1) % hits.length]!;
}

/** Closes the shape being drawn (the toolbar's "Bitti"): three or more corners make a zone. Returns whether a zone was created. */
export function finishDrawing(): boolean {
  const ui = useDesignZoneEdit.getState();
  if (!ui.surface || ui.points.length < 3) return false;
  const id = createZone(ui.surface, ui.points.map((p) => [r2(p[0]), r2(p[1])] as Vec2));
  if (id) useDesignZoneEdit.getState().setTool('select');
  return id !== null;
}

/**
 * LV-8e-3 (spec §2.2): the zone layer of the 2D plan, one child of `FloorPlanView`. The 8b interaction model on the scene's zones: handles of the
 * SELECTED zone (44 px targets, 14 px dots, named-wall labels), tap to select / cycle, drag a corner / edge "+" / body, the creation tools
 * (rectangle by two corners, free polygon, "Çizgiyle böl"), the snap toggle, second-finger / Esc cancel. A drag shows the lightweight preview
 * (`ZoneDragPreview`) and commits ONCE on release as one scene `commit()`; nothing is extruded or validated per move.
 * It renders nothing while the zone panel is closed.
 */
export function DesignZonesPlanLayer() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designZonesEnabled && !s.readOnly);
  const surface = useDesignZoneEdit((s) => s.surface);
  const room = useEditorStore((s) => s.room);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const baseline = useEditorStore((s) => s.designZonesBaseline);
  const zoom = useEditorStore((s) => s.planZoom);
  const selectedId = useDesignZoneEdit((s) => s.selectedId);
  const tool = useDesignZoneEdit((s) => s.tool);
  const points = useDesignZoneEdit((s) => s.points);
  const line = useDesignZoneEdit((s) => s.line);
  const vertex = useDesignZoneEdit((s) => s.vertex);
  const dragging = useDesignZoneEdit((s) => s.gesture !== null);
  const gRef = useRef<SVGGElement>(null);
  const run = useRef<Runtime | null>(null);
  const pressAt = useRef<{ x: number; y: number } | null>(null);
  const addRef = useRef<{ down: Vec2; pointerId: number } | null>(null);
  const [mpp, setMpp] = useState(0.01);
  const [rubber, setRubber] = useState<Vec2 | null>(null);

  const svgOf = () => gRef.current?.ownerSVGElement ?? null;
  const mapper = (): PlanMapper => planMapper(svgOf());
  const active = enabled && surface !== null && room !== null;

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

  const zones = useMemo(() => (surface ? zonesOfSurface(layer ?? [], surface) : []), [layer, surface]);
  const selected = zones.find((z) => z.id === selectedId);
  // A zone that no longer exists (deleted, undone) is not selected any more.
  useEffect(() => {
    if (active && selectedId && !zones.some((z) => z.id === selectedId)) useDesignZoneEdit.getState().select(null);
  }, [active, selectedId, zones]);

  const profiledForIssues = useProfiledRoom(room); // LV-8k-2
  const issueIds = useMemo(() => {
    if (!active || !room || !layer?.length) return new Set<string>();
    // The design under the room depends on the layer only (never on items): the memo keys are the room and the layer.
    const issues = designLayerIssues(layer, designOf(effectiveRoom(profiledForIssues ?? room, { designZones: layer })), baseline ?? []);
    return new Set(issues.filter((i) => i.severity === 'BLOCK').flatMap((i) => [...i.zoneIds, ...(typeof i.details?.otherZoneId === 'string' ? [i.details.otherZoneId] : [])]));
  }, [active, room, profiledForIssues, layer, baseline]);

  const cancel = useCallback(() => {
    const rt = run.current;
    if (!rt) return;
    unframe(rt.raf);
    try {
      rt.el?.releasePointerCapture?.(rt.pointerId);
    } catch {
      /* not captured */
    }
    run.current = null;
    useDesignZoneEdit.getState().cancelGesture();
  }, []);

  useEffect(() => {
    if (!active) return;
    const off = onSecondFinger(() => cancel());
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (run.current) cancel();
      else if (useDesignZoneEdit.getState().tool !== 'select') useDesignZoneEdit.getState().setTool('select');
    };
    const blur = () => cancel();
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', blur);
    return () => {
      off();
      window.removeEventListener('keydown', esc);
      window.removeEventListener('blur', blur);
    };
  }, [active, cancel]);
  useEffect(() => () => cancel(), [cancel]);

  const scratch = useMemo(() => (active && room && surface ? zoneEditRoom(room, layer ?? [], surface) : null), [active, room, layer, surface]);
  const snapIndex = useMemo((): SnapIndex | null => (scratch ? createSnapIndex(scratch.room, scratch.kind, '') : null), [scratch]);
  const snapped = (p: Vec2, m: PlanMapper, fixed?: Vec2): { point: Vec2; angleDeg?: number } => {
    if (!snapIndex) return { point: [r2(p[0]), r2(p[1])] };
    const on = useDesignZoneEdit.getState().snapOn;
    const res = snapPoint(snapIndex, p, on ? { snap: true, metresPerPx: m.metresPerPx, ...(fixed ? { fixed } : {}) } : { snap: false });
    return { point: [r2(res.point[0]), r2(res.point[1])], ...(res.angleDeg !== undefined ? { angleDeg: res.angleDeg } : {}) };
  };

  // The split tool's pieces (the 8b chord derivation, run once per line, never per move).
  const splitGeom = useMemo(() => {
    if (tool !== 'split' || !room || !line?.b) return null;
    const source = selected ?? { polygon: room.floorPolygon };
    return zoneSplit(source, { a: line.a, b: line.b });
  }, [tool, room, line, selected]);

  const optsFor = useCallback((m: PlanMapper, ctx: DragContext): DragOptions => (useDesignZoneEdit.getState().snapOn ? { snap: true, metresPerPx: m.metresPerPx, context: ctx } : { snap: false, context: ctx }), []);

  const drawFrame = useCallback(
    (rt: Runtime) => {
      rt.raf = null;
      rt.queued = false;
      if (run.current !== rt) return;
      const m = planMapper(rt.svg);
      const view: DragView = computeDragView(rt.frame, m.toRoom(rt.last.x, rt.last.y), optsFor(m, rt.frame.ctx));
      useDesignZoneEdit.getState().setDrag(view);
    },
    [optsFor],
  );

  const begin = (e: ReactPointerEvent, handle: Handle, tap: Runtime['tap']) => {
    const ui = useDesignZoneEdit.getState();
    if (!room || !surface || !selectedId || !scratch || run.current || e.button > 0 || !e.isPrimary || isMultiTouchGesture()) return;
    const ctx = createDragContext(scratch.room, scratch.kind, selectedId);
    if (!ctx) return;
    e.stopPropagation();
    const svg = svgOf();
    const m = planMapper(svg);
    const el = e.currentTarget;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      /* a synthetic pointer cannot be captured */
    }
    const from = m.toRoom(e.clientX, e.clientY);
    const h: Handle = handle.type === 'body' ? { ...handle, from } : handle;
    const g = ui.beginGesture({ zoneId: selectedId, handle: h });
    run.current = {
      pointerId: e.pointerId,
      key: g.key,
      zoneId: selectedId,
      handle: h,
      frame: { room: scratch.room as unknown as PlanRoom, kind: scratch.kind, areaId: selectedId, handle: h, ctx, index: createWallIndex(room) as WallIndex },
      svg,
      start: { x: e.clientX, y: e.clientY },
      last: { x: e.clientX, y: e.clientY },
      moved: false,
      raf: null,
      queued: false,
      el,
      tap,
      t: t as TFunction,
    };
  };

  const move = (e: ReactPointerEvent) => {
    const rt = run.current;
    if (!rt || e.pointerId !== rt.pointerId) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      end(e);
      return;
    }
    rt.last = { x: e.clientX, y: e.clientY };
    if (!rt.moved && Math.hypot(e.clientX - rt.start.x, e.clientY - rt.start.y) > TAP_PX) rt.moved = true;
    if (rt.moved && !rt.queued) {
      rt.queued = true;
      rt.raf = frame(() => drawFrame(rt));
    }
  };

  const end = (e: ReactPointerEvent) => {
    const rt = run.current;
    if (!rt || e.pointerId !== rt.pointerId) return;
    unframe(rt.raf);
    try {
      rt.el?.releasePointerCapture?.(rt.pointerId);
    } catch {
      /* already released */
    }
    run.current = null;
    const ui = useDesignZoneEdit.getState();
    if (ui.gesture?.key !== rt.key) return; // a second finger / Esc already cancelled it
    ui.endGesture();
    const m = planMapper(rt.svg);
    const p = m.toRoom(e.clientX, e.clientY);
    if (!rt.moved) {
      if (rt.tap === 'vertex' && rt.handle.type === 'vertex') ui.setVertex({ index: rt.handle.index, ...(rt.handle.hole !== undefined ? { hole: rt.handle.hole } : {}) });
      else if (rt.tap === 'insert' && rt.handle.type === 'newVertex') {
        ui.setVertex(null);
        zoneVertexCommand(rt.zoneId, { type: 'insert', edge: rt.handle.edge, ...(rt.handle.hole !== undefined ? { hole: rt.handle.hole } : {}) });
      } else if (rt.tap === 'pick') ui.select(pickZoneAt(zones, p, rt.zoneId));
      return;
    }
    // The release flushes the last pointer position (not a pending frame): the SAME applyDrag, then the layer rules once.
    const outcome = releaseZoneDrag(rt.zoneId, rt.handle, p, useDesignZoneEdit.getState().snapOn ? { snap: true, metresPerPx: m.metresPerPx } : { snap: false });
    if (outcome === 'committed') ui.setAnnounce(t('editor.design.zone.moved'));
  };

  if (!active || !room || !surface) return null;

  const px = mpp;
  const hit = HIT_PX * px;
  const dot = DOT_PX * px;
  const specs: HandleSpec[] = selected && tool === 'select' ? zoneHandles(room, layer ?? [], selected.id) : [];
  const nearestWins = (e: ReactPointerEvent, own: HandleSpec): HandleSpec => {
    const p = mapper().toRoom(e.clientX, e.clientY);
    let best = own;
    let bd = Math.hypot(own.point[0] - p[0], own.point[1] - p[1]);
    for (const o of specs) {
      const d = Math.hypot(o.point[0] - p[0], o.point[1] - p[1]);
      if (d < bd - 1e-9 && d <= hit) {
        best = o;
        bd = d;
      }
    }
    return best;
  };
  const index = cachedWallIndex(room);
  const pointHandles = specs.filter((s) => s.handle.type !== 'edge' && s.handle.type !== 'newVertex');
  const showAllLabels = pointHandles.length <= MAX_STATIC_LABELS;
  const walls = room.floorPolygon.length > 12 ? [] : wallsOf(room.floorPolygon);
  const handleLabel = (spec: HandleSpec) => handleLabelText(t, room as PlanRoom, spec);

  const onKey = (e: KeyboardEvent<SVGGElement>, spec: HandleSpec) => {
    if (!selected) return;
    const h = spec.handle;
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      nudgeZoneHandle(selected.id, h, spec.point, e.key as 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', { shift: e.shiftKey, alt: e.altKey });
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && h.type === 'vertex') {
      e.preventDefault();
      zoneVertexCommand(selected.id, { type: 'delete', index: h.index, ...(h.hole !== undefined ? { hole: h.hole } : {}) });
    } else if ((e.key === 'Enter' || e.key === ' ') && h.type === 'vertex') {
      e.preventDefault();
      useDesignZoneEdit.getState().setVertex({ index: h.index, ...(h.hole !== undefined ? { hole: h.hole } : {}) });
    } else if (e.key === 'Escape') {
      if (run.current) cancel();
      else useDesignZoneEdit.getState().select(null);
    }
  };

  // ---- creation tools (the background rect exists only while one is active: otherwise it would eat the plan's own taps)
  const creating = tool !== 'select';
  const bgDown = (e: ReactPointerEvent) => {
    pressAt.current = { x: e.clientX, y: e.clientY };
    if (tool === 'draw') return;
    const ui = useDesignZoneEdit.getState();
    const m = mapper();
    const fixed = tool === 'split' ? (ui.line?.a ?? undefined) : tool === 'rect' ? (ui.points[0] ?? undefined) : undefined;
    if (tool === 'split' && ui.line?.b) return;
    addRef.current = { down: snapped(m.toRoom(e.clientX, e.clientY), m, fixed).point, pointerId: e.pointerId };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic */
    }
  };
  const bgMove = (e: ReactPointerEvent) => {
    const ui = useDesignZoneEdit.getState();
    const m = mapper();
    const anchor = tool === 'draw' ? (ui.points.at(-1) ?? null) : (addRef.current?.down ?? (tool === 'split' ? ui.line?.a : ui.points[0]) ?? null);
    if (!anchor || (tool === 'split' && ui.line?.b)) return;
    setRubber(snapped(m.toRoom(e.clientX, e.clientY), m, anchor).point);
  };
  const bgUp = (e: ReactPointerEvent) => {
    const ui = useDesignZoneEdit.getState();
    const m = mapper();
    const tapped = pressAt.current ? Math.hypot(e.clientX - pressAt.current.x, e.clientY - pressAt.current.y) <= TAP_PX : true;
    if (tool === 'draw') {
      if (!tapped) return;
      const pt = snapped(m.toRoom(e.clientX, e.clientY), m, ui.points.at(-1)).point;
      if (ui.points.length >= 3 && Math.hypot(pt[0] - ui.points[0]![0], pt[1] - ui.points[0]![1]) <= hit) {
        finishDrawing();
        return;
      }
      if (ui.points.length >= MAX_ZONE_VERTICES) {
        ui.setNotice({ code: 'vertexCap', params: { max: MAX_ZONE_VERTICES } });
        return;
      }
      ui.setPoints([...ui.points, pt]);
      return;
    }
    const down = addRef.current;
    addRef.current = null;
    if (!down) return;
    setRubber(null);
    const first = tool === 'split' ? ui.line?.a : ui.points[0];
    const up = snapped(m.toRoom(e.clientX, e.clientY), m, first ?? down.down).point;
    const dragged = !first && Math.hypot(up[0] - down.down[0], up[1] - down.down[1]) >= 0.1;
    const a = first ?? down.down;
    const b = dragged || first ? up : null;
    if (b && Math.hypot(b[0] - a[0], b[1] - a[1]) >= 0.05) {
      if (tool === 'rect') {
        const poly = rectPolygon(a, b);
        if (Math.abs(b[0] - a[0]) >= 0.05 && Math.abs(b[1] - a[1]) >= 0.05) {
          const id = createZone(surface, poly);
          if (id) useDesignZoneEdit.getState().setTool('select');
        }
      } else if (tool === 'split') ui.setLine({ a, b });
    } else if (!first) {
      if (tool === 'rect') ui.setPoints([a]);
      else if (tool === 'split') ui.setLine({ a, b: null });
    }
  };
  const bgClick = (e: React.MouseEvent) => {
    if (creating) return;
    const p0 = pressAt.current;
    pressAt.current = null;
    if (p0 && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) > TAP_PX) return;
    useDesignZoneEdit.getState().select(pickZoneAt(zones, mapper().toRoom(e.clientX, e.clientY), selectedId));
  };
  const applySide = (side: 'first' | 'second') => {
    if (!line?.b) return;
    const id = splitSurface(surface, selected?.id ?? null, { a: line.a, b: line.b }, side);
    if (id) useDesignZoneEdit.getState().setTool('select');
  };

  const draftPts = tool === 'draw' ? points : [];
  const pieces = splitGeom?.ok ? ([['first', splitGeom.first], ['second', splitGeom.second]] as const) : [];
  const cutLine = splitGeom?.ok ? splitGeom.cut : null;

  return (
    <g ref={gRef} data-testid="design-zones-layer" data-surface={surface} data-dragging={dragging ? 'true' : undefined}>
      <defs>
        <pattern id="design-zone-hatch" width={8 * px} height={8 * px} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1={0} y1={0} x2={0} y2={8 * px} stroke="#374151" strokeWidth={1.5 * px} strokeOpacity={0.55} />
        </pattern>
      </defs>
      {/* fills: tap selects (point-in-region); the finish colour, hatched on the ceiling */}
      <g data-testid="design-zone-fills">
        {zones.map((z) => (
          <g key={z.id} data-testid="design-zone-fill" data-zone-id={z.id} data-red={issueIds.has(z.id) ? 'true' : undefined}>
            <path d={zonePath(z)} fillRule="evenodd" fill={finishColor(z.finish)} fillOpacity={0.55} stroke={issueIds.has(z.id) ? RED : z.id === selectedId ? BLUE : GREY} strokeWidth={(z.id === selectedId ? 2.5 : 1.5) * px} strokeDasharray={issueIds.has(z.id) ? `${8 * px} ${5 * px}` : undefined} pointerEvents="none" />
            {surface === 'CEILING' && <path d={zonePath(z)} fillRule="evenodd" fill="url(#design-zone-hatch)" pointerEvents="none" />}
          </g>
        ))}
      </g>
      {creating && (
        <rect
          data-testid="design-zones-bg"
          x={-1000}
          y={-1000}
          width={2000}
          height={2000}
          fill="transparent"
          style={{ touchAction: 'none', cursor: 'crosshair' }}
          onPointerDown={bgDown}
          onPointerMove={bgMove}
          onPointerUp={bgUp}
        />
      )}
      {!creating && (
        <rect data-testid="design-zones-pick" x={-1000} y={-1000} width={2000} height={2000} fill="transparent" onPointerDown={(e) => (pressAt.current = { x: e.clientX, y: e.clientY })} onClick={bgClick} />
      )}
      {zoom >= 0.6 &&
        walls.map((w) => (
          <text key={w.index} data-testid="zone-wall-badge" x={(w.start[0] + w.end[0]) / 2 + w.inwardNormal[0] * 0.2} y={(w.start[1] + w.end[1]) / 2 + w.inwardNormal[1] * 0.2} fontSize={11 * px} textAnchor="middle" dominantBaseline="middle" fill={GREY} pointerEvents="none">
            {t('editor.areaEdit.wallBadge', { n: w.index + 1 })}
          </text>
        ))}
      {selected && tool === 'select' && (
        <g data-testid="design-zone-selection" data-zone-id={selected.id}>
          <path
            data-testid="design-zone-body"
            d={zonePath(selected)}
            fillRule="evenodd"
            fill="rgba(37,99,235,0.04)"
            stroke={BLUE}
            strokeWidth={2 * px}
            style={{ touchAction: 'none', cursor: 'move' }}
            aria-label={t('editor.design.zone.bodyLabel', { name: selected.name ?? '' })}
            onPointerDown={(e) => begin(e, { type: 'body', from: [0, 0] }, 'pick')}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={() => cancel()}
            onLostPointerCapture={() => cancel()}
          />
          {specs.map((spec) => {
            const key = handleKey(spec.handle);
            const isMid = spec.handle.type === 'edge' || spec.handle.type === 'newVertex';
            const isVertexSel = vertex !== null && spec.handle.type === 'vertex' && spec.handle.index === vertex.index && spec.handle.hole === vertex.hole;
            const lab = isMid ? [] : labelLines(t, labelsFor(index, spec.point));
            const showLabel = lab.length > 0 && (showAllLabels || isVertexSel);
            const [x, z] = spec.point;
            return (
              <g
                key={key}
                data-testid="zone-handle"
                data-handle={key}
                data-type={spec.handle.type}
                role="button"
                tabIndex={0}
                aria-label={handleLabel(spec)}
                className="group outline-none"
                style={{ touchAction: 'none', cursor: 'grab' }}
                onPointerDown={(e) => {
                  const w = nearestWins(e, spec);
                  begin(e, w.handle, w.handle.type === 'vertex' ? 'vertex' : w.handle.type === 'newVertex' ? 'insert' : 'none');
                }}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={() => cancel()}
                onLostPointerCapture={() => cancel()}
                onKeyDown={(e) => onKey(e, spec)}
              >
                <circle cx={x} cy={z} r={hit} fill="transparent" />
                <circle cx={x} cy={z} r={dot * 2.2} fill="none" stroke="#111827" strokeWidth={2.5 * px} strokeDasharray={`${4 * px} ${3 * px}`} className="opacity-0 group-focus-visible:opacity-100" pointerEvents="none" />
                {isMid ? (
                  <g stroke={GREY} strokeWidth={2 * px} strokeLinecap="round">
                    <circle cx={x} cy={z} r={dot} fill="#ffffff" />
                    <line x1={x - dot * 0.55} y1={z} x2={x + dot * 0.55} y2={z} />
                    <line x1={x} y1={z - dot * 0.55} x2={x} y2={z + dot * 0.55} />
                  </g>
                ) : (
                  <circle cx={x} cy={z} r={isVertexSel ? dot * 1.4 : dot} fill={BLUE} stroke="#ffffff" strokeWidth={2 * px} />
                )}
                {showLabel &&
                  lab.map((text, i) => (
                    <text key={i} data-testid="zone-handle-label" x={x + 12 * px} y={z + (i * 14 + 14) * px} fontSize={12 * px} fill="#1e3a8a" stroke="#ffffff" strokeWidth={3.5 * px} paintOrder="stroke" strokeLinejoin="round" pointerEvents="none">
                      {text}
                    </text>
                  ))}
              </g>
            );
          })}
        </g>
      )}
      {/* creation drafts */}
      {tool === 'rect' && points[0] && rubber && (
        <rect data-testid="zone-draft-rect" x={Math.min(points[0][0], rubber[0])} y={Math.min(points[0][1], rubber[1])} width={Math.abs(rubber[0] - points[0][0])} height={Math.abs(rubber[1] - points[0][1])} fill="rgba(37,99,235,0.14)" stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${8 * px} ${5 * px}`} pointerEvents="none" />
      )}
      {draftPts.length > 0 && (
        <g data-testid="zone-draft-poly" pointerEvents="none">
          <polyline points={[...draftPts, ...(rubber ? [rubber] : [])].map((q) => q.join(',')).join(' ')} fill="none" stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${8 * px} ${5 * px}`} />
          {draftPts.map((q, i) => (
            <circle key={i} cx={q[0]} cy={q[1]} r={i === 0 && draftPts.length >= 3 ? dot * 1.5 : dot} fill={BLUE} stroke="#fff" strokeWidth={2 * px} />
          ))}
        </g>
      )}
      {tool === 'split' && line && !line.b && (
        <g pointerEvents="none" data-testid="zone-split-rubber">
          <circle cx={line.a[0]} cy={line.a[1]} r={dot} fill={BLUE} stroke="#fff" strokeWidth={2 * px} />
          {rubber && <line x1={line.a[0]} y1={line.a[1]} x2={rubber[0]} y2={rubber[1]} stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${8 * px} ${5 * px}`} />}
        </g>
      )}
      {tool === 'split' && line?.b && splitGeom && (
        <g data-testid="zone-split-draft">
          {pieces.map(([side, piece], i) => (
            <path
              key={side}
              data-testid={`zone-split-side-${side}`}
              role="button"
              tabIndex={0}
              aria-label={t(selected ? 'editor.design.split.both' : 'editor.design.split.side', { n: i + 1 })}
              d={[piece.polygon, ...piece.holes].map(ringPath).join(' ')}
              fillRule="evenodd"
              fill={i === 0 ? 'rgba(37,99,235,0.22)' : 'rgba(217,119,6,0.22)'}
              style={{ cursor: 'pointer' }}
              onClick={() => applySide(side)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && applySide(side)}
            />
          ))}
          {cutLine && <line x1={cutLine[0][0]} y1={cutLine[0][1]} x2={cutLine[1][0]} y2={cutLine[1][1]} stroke={BLUE} strokeWidth={2.5 * px} strokeDasharray={`${10 * px} ${6 * px}`} pointerEvents="none" />}
        </g>
      )}
      <ZoneDragPreview metresPerPx={mpp} />
    </g>
  );
}
