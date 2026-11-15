import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { designLayerIssues, designOf, effectiveRoom, factsOf, type DesignRoom } from '@keyif/scene-engine';
import { useProfiledRoom } from '../wallProfile.store';
import { isDesignZoneOfKind, type DesignZone, type Joinery, type WallZone } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { isMultiTouchGesture, onSecondFinger } from '../three/touchGesture';
import { planMapper } from '../areaEdit/planMapper';
import { finishColor } from '../designZones/zoneColors';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import { createJoinery, createWallZone, joineryOf, setWallItemRect, wallZonesOf } from './designWallActions';
import { useDesignWallEdit, type StripDrag } from './designWalls.store';
import { dragRect, MIN_SIDE, openingRects, r2, rectBetween, snapTargets, snapValue, type Rect, type RectLimits, type StripHandle } from './wallFrame';

const HIT_PX = 22; // radius of a 44 px target
const DOT_PX = 6.5;
const TAP_PX = 5;
const SNAP_PX = 12;
const PAD = 0.18;
const RED = '#b3261e';
const BLUE = '#2563eb';
const frame = (cb: () => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (cb(), 0));
const unframe = (id: number | null) => {
  if (id !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
};

/** The rectangle a wall zone or a joinery box occupies in the wall frame (an absent `top` is the ceiling, an absent `bottom` the floor). */
export function itemRect(zone: DesignZone, ceiling: number): Rect | null {
  if (isDesignZoneOfKind(zone, 'WALL_ZONE')) return { u0: zone.from, u1: zone.to, y0: zone.bottom ?? 0, y1: Math.min(zone.top ?? ceiling, ceiling) };
  if (isDesignZoneOfKind(zone, 'JOINERY')) return { u0: zone.from, u1: zone.to, y0: zone.baseY, y1: Math.min(zone.baseY + zone.height, ceiling) };
  return null;
}

interface Runtime {
  pointerId: number;
  key: string;
  /** 'draw' = a new rectangle; 'move' = an existing item's handle or body. */
  mode: 'draw' | 'move';
  handle: StripHandle;
  zoneId: string;
  rect0: Rect;
  grab: { u: number; y: number };
  start: { x: number; y: number };
  last: { x: number; y: number };
  moved: boolean;
  raf: number | null;
  queued: boolean;
  el: Element | null;
  svg: SVGSVGElement | null;
  /** A tap on a zone body selects it. */
  tapId: string | null;
  candidate: Rect | null;
}

/**
 * LV-8f-2 (spec §3.2): the wall strip, a flat elevation drawing of ONE wall (length x ceiling height) and the editor of its zones. A vertical plane is
 * not editable by 8b's horizontal-plane drag rule, so the gestures live here: press-drag a rectangle (tool "Panel çiz" / "Dolap / ünite") = a new
 * accent panel or box; drag a SIDE (44 px handle) = `from` / `to` / `top` / `bottom`; drag the BODY = move; taps select. 12 px snap to opening edges,
 * wall ends and the ceiling, else the 5 cm grid (snap toggle off: plain 1 cm). The drag shows a lightweight preview with named cm labels and commits
 * ONCE on release as one scene commit (`setWallItemRect`): no 3D work per move. Second finger and Esc cancel.
 */
export function WallStrip({ wallId, wallIndex, length, room }: { wallId: string; wallIndex: number; length: number; room: DesignRoom }) {
  const { t } = useTranslation();
  const layer = useEditorStore((s) => s.scene?.designZones);
  const baseline = useEditorStore((s) => s.designZonesBaseline);
  const selectedId = useDesignWallEdit((s) => s.selectedId);
  const tool = useDesignWallEdit((s) => s.tool);
  const svgRef = useRef<SVGSVGElement>(null);
  const run = useRef<Runtime | null>(null);
  const [mpp, setMpp] = useState(0.01);
  const ceiling = room.ceilingHeight;
  const limits: RectLimits = useMemo(() => ({ length, height: ceiling, min: MIN_SIDE }), [length, ceiling]);
  const targets = useMemo(() => snapTargets(room, wallIndex, length), [room, wallIndex, length]);
  const holes = useMemo(() => openingRects(room, wallIndex), [room, wallIndex]);
  const zones = useMemo(() => wallZonesOf(layer ?? [], wallId), [layer, wallId]);
  const boxes = useMemo(() => joineryOf(layer ?? [], wallId), [layer, wallId]);
  const profiled = useProfiledRoom(factsOf(room)); // LV-8k-2: the raw room under its wall profile
  const red = useMemo(() => {
    if (!layer?.length) return new Set<string>();
    const issues = designLayerIssues(layer, designOf(effectiveRoom((profiled ?? room) as never, { designZones: layer }) as DesignRoom), baseline ?? []);
    return new Set(issues.filter((i) => i.severity === 'BLOCK').flatMap((i) => [...i.zoneIds, ...(typeof i.details?.otherZoneId === 'string' ? [i.details.otherZoneId] : [])]));
  }, [layer, room, profiled, baseline]);
  const selected = [...zones, ...boxes].find((z) => z.id === selectedId) as WallZone | Joinery | undefined;
  const selectedRect = selected ? itemRect(selected, ceiling) : null;

  useLayoutEffect(() => {
    const measure = () => {
      const m = planMapper(svgRef.current).metresPerPx;
      setMpp((cur) => (Math.abs(cur - m) / m > 0.005 ? m : cur));
    };
    measure();
    window.addEventListener('resize', measure);
    const svg = svgRef.current;
    const ro = typeof ResizeObserver === 'function' && svg ? new ResizeObserver(measure) : null;
    if (ro && svg) ro.observe(svg);
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [length, ceiling]);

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
    useDesignWallEdit.getState().cancelGesture();
  }, []);
  useEffect(() => {
    const off = onSecondFinger(() => cancel());
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (run.current) cancel();
      else if (useDesignWallEdit.getState().tool !== 'select') useDesignWallEdit.getState().setTool('select');
    };
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', cancel);
    return () => {
      off();
      window.removeEventListener('keydown', esc);
      window.removeEventListener('blur', cancel);
    };
  }, [cancel]);
  useEffect(() => () => cancel(), [cancel]);

  const toWall = (svg: SVGSVGElement | null, x: number, y: number): { u: number; y: number } => {
    const p = planMapper(svg).toRoom(x, y);
    return { u: p[0], y: ceiling - p[1] };
  };
  const snapU = (v: number) => snapValue(v, targets.along, SNAP_PX * mpp, useDesignZoneEdit.getState().snapOn, length);
  const snapY = (v: number) => snapValue(v, targets.up, SNAP_PX * mpp, useDesignZoneEdit.getState().snapOn, ceiling);

  /** The rectangle the gesture currently asks for (snapped); null while it is not a valid rectangle yet. */
  const candidateOf = (rt: Runtime): Rect | null => {
    const m = toWall(rt.svg, rt.last.x, rt.last.y);
    if (rt.mode === 'draw') {
      const a = { u: snapU(rt.grab.u), y: snapY(rt.grab.y) };
      const b = { u: snapU(m.u), y: snapY(m.y) };
      if (useDesignWallEdit.getState().tool === 'joinery') {
        // A box is drawn along the wall only: its height and base height come from the preset.
        const u0 = Math.min(a.u, b.u);
        const u1 = Math.max(a.u, b.u);
        return u1 - u0 >= MIN_SIDE ? { u0: r2(u0), u1: r2(u1), y0: 0, y1: 1 } : null;
      }
      return rectBetween(a, b, limits);
    }
    if (rt.handle === 'body') {
      const free = dragRect(rt.rect0, 'body', m.u, m.y, limits, rt.grab);
      if (!useDesignZoneEdit.getState().snapOn) return free;
      // Snap the leading edge: the start or the end, whichever is nearer a target; the size stays.
      const w = free.u1 - free.u0;
      const a = snapU(free.u0);
      const b = snapU(free.u1);
      const u0 = Math.abs(a - free.u0) <= Math.abs(b - free.u1) ? a : b - w;
      const clamped = Math.max(0, Math.min(length - w, u0));
      return { ...free, u0: r2(clamped), u1: r2(clamped + w) };
    }
    return dragRect(rt.rect0, rt.handle, snapU(m.u), snapY(m.y), limits);
  };

  const preview = (rect: Rect | null): StripDrag | null => {
    if (!rect) return null;
    const n = wallIndex + 1;
    return {
      rect,
      lines: [
        t('editor.design.wall.label.along', { n, from: Math.round(rect.u0 * 100), to: Math.round(rect.u1 * 100) }),
        t('editor.design.wall.label.up', { from: Math.round(rect.y0 * 100), to: Math.round(rect.y1 * 100) }),
      ],
    };
  };

  const drawFrame = (rt: Runtime) => {
    rt.raf = null;
    rt.queued = false;
    if (run.current !== rt) return;
    rt.candidate = candidateOf(rt);
    useDesignWallEdit.getState().setDrag(preview(rt.candidate));
  };

  const begin = (e: ReactPointerEvent<SVGSVGElement>, init: Pick<Runtime, 'mode' | 'handle' | 'zoneId' | 'rect0' | 'tapId'>) => {
    if (run.current || e.button > 0 || !e.isPrimary || isMultiTouchGesture()) return;
    e.stopPropagation();
    const svg = svgRef.current;
    const el = e.currentTarget;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      /* a synthetic pointer cannot be captured */
    }
    const g = useDesignWallEdit.getState().beginGesture({ zoneId: init.zoneId, handle: init.handle });
    run.current = {
      ...init,
      pointerId: e.pointerId,
      key: g.key,
      grab: toWall(svg, e.clientX, e.clientY),
      start: { x: e.clientX, y: e.clientY },
      last: { x: e.clientX, y: e.clientY },
      moved: false,
      raf: null,
      queued: false,
      el,
      svg,
      candidate: null,
    };
  };

  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const target = (e.target as Element).closest('[data-strip]');
    const kind = target?.getAttribute('data-strip') ?? 'bg';
    const id = target?.getAttribute('data-id') ?? '';
    const st = useDesignWallEdit.getState();
    if (st.tool === 'panel' || st.tool === 'joinery') {
      begin(e, { mode: 'draw', handle: 'body', zoneId: '', rect0: { u0: 0, u1: 0, y0: 0, y1: 0 }, tapId: null });
      return;
    }
    if (kind === 'handle' && selected && selectedRect) {
      begin(e, { mode: 'move', handle: id as StripHandle, zoneId: selected.id, rect0: selectedRect, tapId: null });
      return;
    }
    if (kind === 'zone') {
      const z = [...zones, ...boxes].find((q) => q.id === id);
      const rect = z ? itemRect(z, ceiling) : null;
      if (z && rect) {
        // The first press selects; a drag on the selected body moves it (a press on another zone selects it and moves it too: one gesture).
        begin(e, { mode: 'move', handle: 'body', zoneId: z.id, rect0: rect, tapId: z.id });
        return;
      }
    }
    if (st.selectedId !== null) st.select(null);
  };

  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const rt = run.current;
    if (!rt || e.pointerId !== rt.pointerId) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      onUp(e);
      return;
    }
    rt.last = { x: e.clientX, y: e.clientY };
    if (!rt.moved && Math.hypot(e.clientX - rt.start.x, e.clientY - rt.start.y) > TAP_PX) rt.moved = true;
    if (rt.moved && !rt.queued) {
      rt.queued = true;
      rt.raf = frame(() => drawFrame(rt));
    }
  };

  const onUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const rt = run.current;
    if (!rt || e.pointerId !== rt.pointerId) return;
    unframe(rt.raf);
    try {
      rt.el?.releasePointerCapture?.(rt.pointerId);
    } catch {
      /* already released */
    }
    run.current = null;
    const st = useDesignWallEdit.getState();
    if (st.gesture?.key !== rt.key) return; // a second finger / Esc already cancelled it
    st.endGesture();
    if (!rt.moved) {
      if (rt.tapId) st.select(rt.tapId);
      return;
    }
    // The release flushes the last pointer position (not a pending frame).
    rt.last = { x: e.clientX, y: e.clientY };
    const rect = candidateOf(rt);
    if (!rect) return;
    if (rt.mode === 'draw') {
      const made = st.tool === 'joinery' ? createJoinery(wallId, rect.u0, rect.u1, st.joineryType) : createWallZone(wallId, rect);
      if (made) {
        useDesignWallEdit.getState().finishCreate();
        useDesignWallEdit.getState().setAnnounce(t('editor.design.wall.added'));
      }
      return;
    }
    if (rt.tapId) st.select(rt.tapId);
    if (setWallItemRect(rt.zoneId, rect) === 'committed') useDesignWallEdit.getState().setAnnounce(t('editor.design.wall.moved'));
  };

  const onKey = (e: KeyboardEvent<SVGGElement>, handle: StripHandle) => {
    if (!selected || !selectedRect || !e.key.startsWith('Arrow')) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.1 : e.altKey ? 0.05 : 0.01;
    const du = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowDown' ? -step : e.key === 'ArrowUp' ? step : 0;
    const r = selectedRect;
    const next =
      handle === 'body' ? dragRect(r, 'body', r.u0 + du, r.y0 + dy, limits, { u: r.u0, y: r.y0 })
      : handle === 'from' ? dragRect(r, 'from', r.u0 + du, 0, limits)
      : handle === 'to' ? dragRect(r, 'to', r.u1 + du, 0, limits)
      : handle === 'top' ? dragRect(r, 'top', 0, r.y1 + dy, limits)
      : dragRect(r, 'bottom', 0, r.y0 + dy, limits);
    if (setWallItemRect(selected.id, next) === 'committed') useDesignWallEdit.getState().setAnnounce(t('editor.design.wall.moved'));
  };

  const px = mpp;
  const hit = HIT_PX * px;
  const dot = DOT_PX * px;
  const toY = (y: number) => ceiling - y;
  const handles: { name: StripHandle; x: number; y: number }[] = selectedRect
    ? [
        { name: 'from', x: selectedRect.u0, y: (selectedRect.y0 + selectedRect.y1) / 2 },
        { name: 'to', x: selectedRect.u1, y: (selectedRect.y0 + selectedRect.y1) / 2 },
        { name: 'bottom', x: (selectedRect.u0 + selectedRect.u1) / 2, y: selectedRect.y0 },
        { name: 'top', x: (selectedRect.u0 + selectedRect.u1) / 2, y: selectedRect.y1 },
      ]
    : [];
  const rectAttrs = (r: Rect) => ({ x: r.u0, y: toY(r.y1), width: Math.max(0, r.u1 - r.u0), height: Math.max(0, r.y1 - r.y0) });
  const drawing = tool === 'panel' || tool === 'joinery';
  return (
    <svg
      ref={svgRef}
      data-testid="wall-strip"
      role="group"
      aria-label={t('editor.design.wall.strip')}
      viewBox={`${-PAD} ${-PAD} ${length + 2 * PAD} ${ceiling + 2 * PAD}`}
      preserveAspectRatio="xMidYMid meet"
      className="w-full touch-none select-none rounded-xl bg-white ring-1 ring-ink-200"
      style={{ aspectRatio: `${length + 2 * PAD} / ${ceiling + 2 * PAD}`, maxHeight: '45vh', cursor: drawing ? 'crosshair' : 'default' }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => cancel()}
    >
      <rect data-strip="bg" data-testid="wall-strip-bg" x={0} y={0} width={length} height={ceiling} fill="#f5f2ec" stroke="#8d8579" strokeWidth={2 * px} />
      {holes.map((h, i) => (
        <rect key={i} data-testid="wall-strip-opening" {...rectAttrs(h)} fill="#c6c9cf" stroke="#9aa0a8" strokeWidth={px} pointerEvents="none" />
      ))}
      {zones.map((z) => {
        const r = itemRect(z, ceiling)!;
        const sel = z.id === selectedId;
        return (
          <g key={z.id} data-testid="wall-strip-zone" data-zone-id={z.id}>
            <rect
              data-strip="zone"
              data-id={z.id}
              {...rectAttrs(r)}
              fill={finishColor(z.finish)}
              fillOpacity={0.75}
              stroke={red.has(z.id) ? RED : sel ? BLUE : '#4b5563'}
              strokeWidth={(sel || red.has(z.id) ? 2.5 : 1) * px}
              strokeDasharray={red.has(z.id) ? `${6 * px} ${4 * px}` : undefined}
              style={{ cursor: 'move' }}
            />
            {(z.protrusion !== undefined || z.niche !== undefined) && (
              <text x={r.u0 + 4 * px} y={toY(r.y1) + 14 * px} fontSize={12 * px} fill="#111" pointerEvents="none">
                {z.protrusion !== undefined ? `+${Math.round(z.protrusion * 100)}` : `-${Math.round(z.niche! * 100)}`}
              </text>
            )}
          </g>
        );
      })}
      {boxes.map((j) => {
        const r = itemRect(j, ceiling)!;
        const sel = j.id === selectedId;
        return (
          <g key={j.id} data-testid="wall-strip-joinery" data-zone-id={j.id}>
            <rect
              data-strip="zone"
              data-id={j.id}
              {...rectAttrs(r)}
              fill={finishColor(j.finish, '#c9b79c')}
              fillOpacity={0.55}
              stroke={red.has(j.id) ? RED : sel ? BLUE : '#6b4f2a'}
              strokeWidth={(sel || red.has(j.id) ? 2.5 : 1.2) * px}
              strokeDasharray={`${8 * px} ${3 * px}`}
              style={{ cursor: 'move' }}
            />
            <text x={r.u0 + 4 * px} y={toY(r.y1) + 14 * px} fontSize={12 * px} fill="#3b2a12" pointerEvents="none">
              {t(`editor.design.joinery.type.${j.type}`, { defaultValue: j.type })}
            </text>
          </g>
        );
      })}
      {selected && selectedRect && !drawing && (
        <g data-testid="wall-strip-handles">
          <g tabIndex={0} role="button" aria-label={t('editor.design.wall.handle.body', { name: selected.name ?? t('editor.design.zone.defaultName', { n: 1 }) })} data-testid="wall-handle-body" onKeyDown={(e) => onKey(e, 'body')}>
            <rect {...rectAttrs(selectedRect)} fill="none" pointerEvents="none" />
          </g>
          {handles.map((h) => (
            <g
              key={h.name}
              data-strip="handle"
              data-id={h.name}
              data-testid={`wall-handle-${h.name}`}
              tabIndex={0}
              role="button"
              aria-label={t(`editor.design.wall.handle.${h.name}`)}
              onKeyDown={(e) => onKey(e, h.name)}
              style={{ cursor: h.name === 'from' || h.name === 'to' ? 'ew-resize' : 'ns-resize' }}
            >
              <circle data-strip="handle" data-id={h.name} cx={h.x} cy={toY(h.y)} r={hit} fill="transparent" />
              <circle data-strip="handle" data-id={h.name} cx={h.x} cy={toY(h.y)} r={dot} fill="#fff" stroke={BLUE} strokeWidth={2 * px} pointerEvents="none" />
            </g>
          ))}
        </g>
      )}
      <StripPreview px={px} ceiling={ceiling} length={length} />
    </svg>
  );
}

/** The drag preview alone subscribes to `drag`, so the strip itself never re-renders per pointer move. */
function StripPreview({ px, ceiling, length }: { px: number; ceiling: number; length: number }) {
  const drag = useDesignWallEdit((s) => s.drag);
  if (!drag) return null;
  const r = drag.rect;
  return (
    <g data-testid="wall-strip-preview" pointerEvents="none">
      <rect x={r.u0} y={ceiling - r.y1} width={r.u1 - r.u0} height={r.y1 - r.y0} fill={BLUE} fillOpacity={0.15} stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${6 * px} ${4 * px}`} />
      {drag.lines.map((line, i) => (
        <text key={i} data-testid="wall-strip-label" x={Math.min(length - 2 * px, Math.max(2 * px, r.u0))} y={Math.max(14 * px, ceiling - r.y1 - 6 * px) + i * 14 * px} fontSize={12 * px} fill={BLUE} fontWeight={600}>
          {line}
        </text>
      ))}
    </g>
  );
}
