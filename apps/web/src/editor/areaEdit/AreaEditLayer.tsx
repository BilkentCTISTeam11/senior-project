import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  applyDrag,
  areaRegionArea,
  areaShape,
  cachedWallIndex,
  chordEnds,
  chordInfo,
  createDragContext,
  createSnapIndex,
  createWallIndex,
  deriveSplitRegion,
  handlesOf,
  labelsFor,
  openingsBelowRaisedFloor,
  pointInRegion,
  raisedAreaCorners,
  raisedRegion,
  releaseDrag,
  snapPoint,
  wallsOf,
  type DragContext,
  type DragOptions,
  type EditableArea,
  type Handle,
  type HandleSpec,
  type WallIndex,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { useAreaEdit, type DragView } from '../areaEdit.store';
import { isMultiTouchGesture, onSecondFinger } from '../three/touchGesture';
import type { AreaKind } from '../sheets/areaListDraft';
import { AreaDragPreview } from './AreaDragPreview';
import { areaOf, type PlanRoom } from './areaEditDraft';
import { addVertexCommand, applyAddStep, deleteSelectedVertex, finishRelease, handleKey, nudgeHandle, selectArea } from './areaEditActions';
import { planMapper, type PlanMapper } from './planMapper';
import { labelLines } from './wallLabelText';
import { issueText } from './areaEditErrors';

const HIT_PX = 22; // radius of a 44 px target
const DOT_PX = 6.5;
const TAP_PX = 5;
const MAX_STATIC_LABELS = 6;
const BLUE = '#2563eb';
const GREY = '#6b7280';
const RED = '#b3261e';
const AMBER = '#d97706';

type StepGeom =
  | { fail: string }
  | { fail: null; P: Vec2; Q: Vec2; one: Vec2[]; two: Vec2[] | null; labelP: string[]; labelQ: string[]; info: ReturnType<typeof chordInfo> };

const cm = (v: number) => Math.round(v * 100) / 100;

interface Runtime {
  pointerId: number;
  key: string;
  kind: AreaKind;
  areaId: string;
  handle: Handle;
  ctx: DragContext;
  index: WallIndex;
  room: PlanRoom;
  svg: SVGSVGElement | null;
  t: TFunction;
  start: { x: number; y: number };
  last: { x: number; y: number };
  moved: boolean;
  raf: number | null;
  /** A frame is queued (the callback clears it; `raf` alone cannot tell, a synchronous frame runs before the id is stored). */
  queued: boolean;
  el: Element | null;
  /** A tap (no movement) selects the vertex / inserts at the midpoint / picks the zone under the finger. */
  tap: 'none' | 'vertex' | 'insert' | 'pick';
}

const frame = (cb: () => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (cb(), 0));
const unframe = (id: number | null) => {
  if (id !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
};

const slotOf = (h: Handle): number | null => (h.type === 'end' || h.type === 'line' ? (h.line === 'second' ? 1 : 0) : null);

/** The zones under a point, smallest first (the smallest-area zone is picked; the same spot again cycles). */
export function zonesAt(room: PlanRoom, p: Vec2): { kind: AreaKind; id: string }[] {
  const hits: { kind: AreaKind; id: string; size: number }[] = [];
  for (const kind of ['raised', 'ceiling'] as const) {
    for (const a of kind === 'raised' ? room.raisedAreas : room.ceilingAreas) {
      if (pointInRegion(p, raisedRegion(a))) hits.push({ kind, id: a.id, size: areaRegionArea(a) });
    }
  }
  return hits.sort((x, y) => x.size - y.size);
}

export function pickZone(room: PlanRoom, p: Vec2, current: string | null): { kind: AreaKind; id: string } | null {
  const hits = zonesAt(room, p);
  if (hits.length === 0) return null;
  const at = hits.findIndex((h) => h.id === current);
  const hit = at < 0 ? hits[0]! : hits[(at + 1) % hits.length]!;
  return { kind: hit.kind, id: hit.id };
}

/** The list a zone is in according to the DRAFT (the truth), which can be one render ahead of the published plan room. */
function draftKindOf(id: string): AreaKind | null {
  const d = useAreaEdit.getState().history?.draft;
  if (!d) return null;
  if (d.raised.some((r) => r.key === id)) return 'raised';
  if (d.ceiling.some((r) => r.key === id)) return 'ceiling';
  return null;
}

/** The screen-reader name of a handle: its zone part and the named distances at its point. */
export function handleLabelText(t: TFunction, room: PlanRoom, spec: HandleSpec): string {
  const h = spec.handle;
  const lines = h.type === 'edge' || h.type === 'newVertex' ? [] : labelLines(t, labelsFor(cachedWallIndex(room), spec.point));
  const head =
    h.type === 'corner'
      ? t('editor.areaEdit.handle.corner', { n: h.index + 1 })
      : h.type === 'edge'
        ? t('editor.areaEdit.handle.edge', { n: h.index + 1 })
        : h.type === 'vertex'
          ? h.hole !== undefined
            ? t('editor.areaEdit.handle.holeVertex', { h: h.hole + 1, n: h.index + 1 })
            : t('editor.areaEdit.handle.vertex', { n: h.index + 1 })
          : h.type === 'newVertex'
            ? t('editor.areaEdit.handle.newVertex', { n: h.edge + 1 })
            : h.type === 'end'
              ? t('editor.areaEdit.handle.end', { line: h.line, end: h.end })
              : t('editor.areaEdit.handle.body');
  return [head, ...lines].join(', ');
}

const ringPath = (pts: readonly (readonly number[])[]) => `M${pts.map((q) => q.join(',')).join('L')}Z`;

/**
 * LV-8b step 3 (spec §1): the plan editor's SVG layer, one child of `FloorPlanView`. Handles of the SELECTED zone only
 * (44 px targets, 14 px dots), tap to select / cycle, drag corner / edge / vertex / "+" / chord end / line / body, add a step by
 * two touches. Pointer model: pointer events with pointer capture on the pressed handle; one rAF-coalesced `applyDrag` per frame
 * against a `DragContext` built on pointer down; release runs `releaseDrag` once (rounding + 8a validation); a second finger
 * (`onSecondFinger`, the shared touch tracker) cancels the gesture with no history entry. Nothing heavy runs per move.
 */
export function AreaEditLayer() {
  const { t } = useTranslation();
  const room = useAreaEdit((s) => s.draftRoom);
  const editing = useAreaEdit((s) => s.editing);
  const selected = useAreaEdit((s) => s.selected);
  const vertex = useAreaEdit((s) => s.vertex);
  const addStepState = useAreaEdit((s) => s.addStep);
  const issues = useAreaEdit((s) => s.issues);
  const pendingAnnounce = useAreaEdit((s) => s.pendingAnnounce);
  const dragging = useAreaEdit((s) => s.gesture !== null);
  const zoom = useEditorStore((s) => s.planZoom);
  const hlSelected = useAreaHighlight((s) => s.selectedId);
  const gRef = useRef<SVGGElement>(null);
  const run = useRef<Runtime | null>(null);
  const [mpp, setMpp] = useState(0.01);
  const [rubber, setRubber] = useState<{ p: Vec2; angleDeg?: number } | null>(null);
  const addRef = useRef<{ down: Vec2; pointerId: number } | null>(null);
  const pressAt = useRef<{ x: number; y: number } | null>(null);

  const svgOf = () => gRef.current?.ownerSVGElement ?? null;
  const mapper = (): PlanMapper => planMapper(svgOf());

  // metres per screen pixel follows the viewport and the plan zoom (never a metre constant).
  useLayoutEffect(() => {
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
  }, [zoom, editing, room?.floorPolygon]);

  // The list row and the plan share one selection.
  useEffect(() => {
    if (!room) return;
    const cur = useAreaEdit.getState().selected;
    if (hlSelected && hlSelected !== cur?.id) {
      const kind = draftKindOf(hlSelected);
      if (kind) useAreaEdit.getState().select({ kind, id: hlSelected });
    } else if (!hlSelected && cur && useAreaHighlight.getState().ids.length === 0) {
      useAreaEdit.getState().select(null);
    }
  }, [hlSelected, room]);
  // A zone that no longer exists (deleted, undone) is not selected any more.
  useEffect(() => {
    if (room && selected && !areaOf(room, selected.kind, selected.id) && draftKindOf(selected.id) === null) selectArea(null);
  }, [room, selected]);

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
    useAreaEdit.getState().cancelGesture();
  }, []);

  // A second finger cancels an area gesture (no history entry) and hands both fingers to the camera / the page.
  useEffect(() => {
    if (!editing) return;
    const off = onSecondFinger(() => cancel());
    const esc = (e: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && run.current) cancel();
    };
    const blur = () => cancel();
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', blur);
    return () => {
      off();
      window.removeEventListener('keydown', esc);
      window.removeEventListener('blur', blur);
    };
  }, [editing, cancel]);
  useEffect(() => () => cancel(), [cancel]);

  const area = room && selected ? areaOf(room, selected.kind, selected.id) : undefined;
  const stepKind = addStepState?.kind ?? 'raised';
  const stepA = addStepState?.a ?? null;
  const stepB = addStepState?.b ?? null;
  const stepGeom = useMemo((): StepGeom | null => {
    if (!room || !stepA || !stepB) return null;
    const a = stepA;
    const b = stepB;
    const s1 = deriveSplitRegion(room.floorPolygon, { a, b, side: 1 });
    const s2 = deriveSplitRegion(room.floorPolygon, { a, b, side: -1 });
    if (!s1.ok) return { fail: s1.reason };
    const index = createWallIndex(room);
    const [P, Q] = s1.cut;
    return {
      fail: null,
      P,
      Q,
      one: s1.polygon,
      two: s2.ok ? s2.polygon : null,
      labelP: labelLines(t, labelsFor(index, P)),
      labelQ: labelLines(t, labelsFor(index, Q)),
      info: chordInfo(index, [P, Q]),
    };
  }, [stepA, stepB, room, t]);

  const lifted = useMemo(() => {
    if (!room || !area || selected?.kind !== 'raised') return [] as string[];
    return openingsBelowRaisedFloor({ ...room, raisedAreas: [area as never] }).map((o) => o.openingId);
  }, [area, selected?.kind, room]);


  const optsFor = useCallback((rt: Runtime, m: PlanMapper): DragOptions => (useAreaEdit.getState().snapOn ? { snap: true, metresPerPx: m.metresPerPx, context: rt.ctx } : { snap: false, context: rt.ctx }), []);

  const drawFrame = useCallback((rt: Runtime) => {
    rt.raf = null;
    rt.queued = false;
    if (run.current !== rt) return;
    const m = planMapper(rt.svg);
    const p = m.toRoom(rt.last.x, rt.last.y);
    const r = applyDrag(rt.room, rt.kind, rt.areaId, rt.handle, p, optsFor(rt, m));
    const slot = slotOf(rt.handle);
    const chord = slot !== null ? r.preview.chords[slot] : null;
    const view: DragView = {
      ok: r.ok,
      issues: r.issues,
      point: r.point,
      snapKind: r.snap.kind,
      ...(r.snap.angleDeg !== undefined ? { angleDeg: r.snap.angleDeg } : {}),
      preview: r.preview,
      labels: rt.handle.type === 'body' || rt.handle.type === 'line' ? null : labelsFor(rt.index, r.point),
      chord: chord ? { lengthM: chordInfo(rt.index, chord).lengthM, angleDeg: chordInfo(rt.index, chord).angleDeg } : null,
    };
    useAreaEdit.getState().setDrag(view);
  }, [optsFor]);

  const begin = (e: ReactPointerEvent, handle: Handle, tap: Runtime['tap']) => {
    const s = useAreaEdit.getState();
    // A second finger never starts a drag (it belongs to the pinch), even when it lands on another handle.
    if (!s.draftRoom || !s.selected || run.current || e.button > 0 || !e.isPrimary || isMultiTouchGesture()) return;
    const { kind, id } = s.selected;
    const ctx = createDragContext(s.draftRoom, kind, id);
    if (!ctx) return;
    e.stopPropagation();
    const svg = svgOf();
    const m = planMapper(svg);
    const el = e.currentTarget;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      /* a synthetic pointer (the perf script) cannot be captured; its events are sent to the element directly */
    }
    const from = m.toRoom(e.clientX, e.clientY);
    const h: Handle = handle.type === 'body' || handle.type === 'line' ? { ...handle, from } : handle;
    const g = s.beginGesture({ kind, areaId: id, handle: h });
    run.current = {
      pointerId: e.pointerId,
      key: g.key,
      kind,
      areaId: id,
      handle: h,
      ctx,
      index: createWallIndex(s.draftRoom),
      room: s.draftRoom,
      svg,
      t: t as TFunction,
      start: { x: e.clientX, y: e.clientY },
      last: { x: e.clientX, y: e.clientY },
      moved: false,
      raf: null,
      queued: false,
      el,
      tap,
    };
  };

  const move = (e: ReactPointerEvent) => {
    const rt = run.current;
    if (!rt || e.pointerId !== rt.pointerId) return;
    // A mouse button released outside the window / a missed pointerup: finish the gesture instead of dragging on.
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
    const store = useAreaEdit.getState();
    // A second finger (or Esc) already cancelled this gesture: nothing to commit.
    if (store.gesture?.key !== rt.key) return;
    store.endGesture();
    const m = planMapper(rt.svg);
    if (!rt.moved) {
      if (rt.tap === 'vertex' && rt.handle.type === 'vertex') {
        store.setVertex({ index: rt.handle.index, ...(rt.handle.hole !== undefined ? { hole: rt.handle.hole } : {}) });
      } else if (rt.tap === 'insert' && rt.handle.type === 'newVertex') {
        store.setVertex(null);
        addVertexAt(rt);
      } else if (rt.tap === 'pick') {
        const pick = pickZone(rt.room, m.toRoom(e.clientX, e.clientY), rt.areaId);
        selectArea(pick);
      }
      return;
    }
    const p = m.toRoom(e.clientX, e.clientY);
    // Release pipeline (spec §3): the SAME applyDrag, then the 8a validators once. The last pointer position is flushed here, not
    // left to a pending animation frame.
    const rel = releaseDrag(rt.room, rt.kind, rt.areaId, rt.handle, p, optsFor(rt, m));
    if (finishRelease(rel, rt.kind, rt.areaId, rt.key)) {
      const spec = handlesOf(rt.room, areaOf(rt.room, rt.kind, rt.areaId)!).find((h) => handleKey(h.handle) === handleKey(rt.handle));
      if (spec) useAreaEdit.getState().setPendingAnnounce({ key: handleKey(rt.handle), before: handleLabelText(rt.t, rt.room, spec) });
    }
  };

  const addVertexAt = (rt: Runtime) => {
    if (rt.handle.type !== 'newVertex') return;
    const { edge, hole } = rt.handle;
    useAreaEdit.getState().setVertex(hole !== undefined ? { index: edge, hole } : { index: edge });
    addVertexCommand();
  };

  if (!room || !editing) return null;

  const px = mpp;
  const hit = HIT_PX * px;
  const dot = DOT_PX * px;
  const grouped = area?.groupId !== undefined;
  const shape = area ? areaShape(area) : null;
  const specs: HandleSpec[] = area && !grouped ? handlesOf(room, area) : [];
  const nearestWins = (e: ReactPointerEvent, own: HandleSpec): HandleSpec => {
    // Overlapping 44 px discs: the handle nearer the press wins.
    const p = planMapper(svgOf()).toRoom(e.clientX, e.clientY);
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
  const labelled = (() => {
    if (!area || specs.length === 0) return new Map<string, string[]>();
    const index = cachedWallIndex(room);
    const out = new Map<string, string[]>();
    for (const spec of specs) {
      if (spec.handle.type === 'edge' || spec.handle.type === 'newVertex') continue;
      out.set(handleKey(spec.handle), labelLines(t, labelsFor(index, spec.point)));
    }
    return out;
  })();
  const pointHandles = specs.filter((s) => s.handle.type !== 'edge' && s.handle.type !== 'newVertex');
  const showAllLabels = pointHandles.length <= MAX_STATIC_LABELS;

  const handleLabel = (spec: HandleSpec): string => handleLabelText(t, room, spec);

  const onKey = (e: KeyboardEvent<SVGGElement>, spec: HandleSpec) => {
    if (!selected) return;
    const h = spec.handle;
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      nudgeHandle(selected.kind, selected.id, spec, e.key as 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', { shift: e.shiftKey, alt: e.altKey }, handleLabel(spec));
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && h.type === 'vertex') {
      e.preventDefault();
      useAreaEdit.getState().setVertex({ index: h.index, ...(h.hole !== undefined ? { hole: h.hole } : {}) });
      deleteSelectedVertex();
    } else if ((e.key === 'Enter' || e.key === ' ') && (h.type === 'vertex' || h.type === 'corner')) {
      e.preventDefault();
      useAreaEdit.getState().setVertex({ index: h.index, ...(h.type === 'vertex' && h.hole !== undefined ? { hole: h.hole } : {}) });
    } else if (e.key === 'Escape') {
      if (run.current) cancel();
      else selectArea(null);
    }
  };

  // ---- add step: two touches (or one drag) draw the line; the dashed wall-to-wall chord and the two sides follow.
  const stepOpts = (m: PlanMapper, fixed?: Vec2) => {
    const idx = createSnapIndex(room, stepKind, '');
    return (p: Vec2) => {
      const r = snapPoint(idx, p, useAreaEdit.getState().snapOn ? { snap: true, metresPerPx: m.metresPerPx, ...(fixed ? { fixed } : {}) } : { snap: false });
      return { point: [cm(r.point[0]), cm(r.point[1])] as Vec2, angleDeg: r.angleDeg };
    };
  };
  const bgDown = (e: ReactPointerEvent) => {
    pressAt.current = { x: e.clientX, y: e.clientY };
    if (!addStepState || addStepState.b) return;
    const m = mapper();
    const snap = stepOpts(m, addStepState.a ?? undefined)(m.toRoom(e.clientX, e.clientY));
    addRef.current = { down: snap.point, pointerId: e.pointerId };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic */
    }
  };
  const bgMove = (e: ReactPointerEvent) => {
    if (!addStepState || addStepState.b) return;
    const a = addRef.current?.down ?? addStepState.a;
    if (!a) return;
    const m = mapper();
    const s = stepOpts(m, a)(m.toRoom(e.clientX, e.clientY));
    setRubber({ p: s.point, ...(s.angleDeg !== undefined ? { angleDeg: s.angleDeg } : {}) });
  };
  const bgUp = (e: ReactPointerEvent) => {
    if (!addStepState || addStepState.b) return;
    const down = addRef.current;
    addRef.current = null;
    if (!down) return;
    const m = mapper();
    const first = addStepState.a ?? down.down;
    const up = stepOpts(m, first)(m.toRoom(e.clientX, e.clientY)).point;
    const dragged = !addStepState.a && Math.hypot(up[0] - down.down[0], up[1] - down.down[1]) >= 0.1;
    setRubber(null);
    if (dragged) useAreaEdit.getState().setAddStep({ ...addStepState, a: down.down, b: up, error: null });
    else if (!addStepState.a) useAreaEdit.getState().setAddStep({ ...addStepState, a: down.down, error: null });
    else if (Math.hypot(up[0] - addStepState.a[0], up[1] - addStepState.a[1]) >= 0.1) useAreaEdit.getState().setAddStep({ ...addStepState, b: up, error: null });
  };
  const bgClick = (e: React.MouseEvent) => {
    if (addStepState) return;
    // A press-drag-release on the background also fires a click: that is not a tap.
    const p0 = pressAt.current;
    pressAt.current = null;
    if (p0 && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) > TAP_PX) return;
    const pick = pickZone(room, mapper().toRoom(e.clientX, e.clientY), selected?.id ?? null);
    selectArea(pick);
  };

  const announceTarget = pendingAnnounce ? specs.find((sp) => handleKey(sp.handle) === pendingAnnounce.key) : undefined;
  const announceText = announceTarget ? handleLabel(announceTarget) : null;
  const walls = room.floorPolygon.length > 12 ? [] : wallsOf(room.floorPolygon);
  const issueIds = new Set(issues.flatMap((i) => [i.areaId, i.otherAreaId].filter(Boolean) as string[]));
  const outlineOf = (a: EditableArea) => (a.polygon ? a.polygon : raisedAreaCorners(a));
  const lines: { line: 'split' | 'first' | 'second'; chord: [Vec2, Vec2] }[] = [];
  if (area && !grouped && (shape === 'split' || shape === 'band')) {
    const ends = chordEnds(room.floorPolygon, area);
    const ids = shape === 'split' ? (['split'] as const) : (['first', 'second'] as const);
    ends.forEach((c, i) => lines.push({ line: ids[i]!, chord: c }));
  }

  return (
    <g ref={gRef} data-testid="area-edit-layer" data-dragging={dragging ? 'true' : undefined}>
      <rect
        data-testid="area-edit-bg"
        x={-1000}
        y={-1000}
        width={2000}
        height={2000}
        fill="transparent"
        style={{ touchAction: addStepState ? 'none' : undefined }}
        onClick={bgClick}
        onPointerDown={bgDown}
        onPointerMove={bgMove}
        onPointerUp={bgUp}
      />
      {zoom >= 0.6 &&
        walls.map((w) => (
          <text
            key={w.index}
            data-testid="wall-badge"
            x={(w.start[0] + w.end[0]) / 2 + w.inwardNormal[0] * 0.2}
            y={(w.start[1] + w.end[1]) / 2 + w.inwardNormal[1] * 0.2}
            fontSize={11 * px}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="#6b7280"
            pointerEvents="none"
          >
            {t('editor.areaEdit.wallBadge', { n: w.index + 1 })}
          </text>
        ))}
      {lifted.map((id) => {
        const o = room.openings.find((x) => x.id === id);
        const w = o ? wallsOf(room.floorPolygon)[o.wallIndex] : undefined;
        if (!o || !w) return null;
        const ax = w.start[0] + w.dir[0] * o.offset;
        const az = w.start[1] + w.dir[1] * o.offset;
        return <line key={id} data-testid="lift-opening" x1={ax} y1={az} x2={ax + w.dir[0] * o.width} y2={az + w.dir[1] * o.width} stroke={AMBER} strokeWidth={0.14} pointerEvents="none" />;
      })}
      {area && selected && (
        <g data-testid="area-edit-selection" data-area-id={area.id} data-kind={selected.kind}>
          {issueIds.has(area.id) && <path d={ringPath(outlineOf(area))} fill="none" stroke={RED} strokeWidth={3 * px} strokeDasharray={`${8 * px} ${5 * px}`} pointerEvents="none" data-testid="area-edit-issue" />}
          {!grouped && shape !== 'split' && shape !== 'band' && (
            <path
              data-testid="area-edit-body"
              d={[outlineOf(area), ...(area.holes ?? [])].map(ringPath).join(' ')}
              fillRule="evenodd"
              fill="rgba(37,99,235,0.04)"
              stroke={BLUE}
              strokeWidth={2 * px}
              style={{ touchAction: 'none', cursor: 'move' }}
              onPointerDown={(e) => begin(e, { type: 'body', from: [0, 0] }, 'pick')}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={() => cancel()}
              onLostPointerCapture={() => cancel()}
            />
          )}
          {lines.map(({ line, chord }) => (
            <g key={line}>
              <line x1={chord[0][0]} y1={chord[0][1]} x2={chord[1][0]} y2={chord[1][1]} stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${9 * px} ${5 * px}`} pointerEvents="none" />
              <line
                data-testid="area-edit-line"
                data-line={line}
                x1={chord[0][0]}
                y1={chord[0][1]}
                x2={chord[1][0]}
                y2={chord[1][1]}
                stroke="transparent"
                strokeWidth={2 * hit}
                strokeLinecap="round"
                style={{ touchAction: 'none', cursor: 'move' }}
                onPointerDown={(e) => begin(e, { type: 'line', line, from: [0, 0] }, 'pick')}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={() => cancel()}
              onLostPointerCapture={() => cancel()}
              />
            </g>
          ))}
          {specs.map((spec) => {
            const key = handleKey(spec.handle);
            const isMid = spec.handle.type === 'edge' || spec.handle.type === 'newVertex';
            const isVertexSel = vertex !== null && spec.handle.type === 'vertex' && spec.handle.index === vertex.index && spec.handle.hole === vertex.hole;
            const lab = labelled.get(key);
            const showLabel = lab && lab.length > 0 && (showAllLabels || isVertexSel);
            const [x, z] = spec.point;
            return (
              <g
                key={key}
                data-testid="area-handle"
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
                onLostPointerCapture={() => cancel()}
                onKeyDown={(e) => onKey(e, spec)}
              >
                <circle cx={x} cy={z} r={hit} fill="transparent" />
                <circle data-testid="handle-focus-ring" cx={x} cy={z} r={dot * 2.2} fill="none" stroke="#111827" strokeWidth={2.5 * px} strokeDasharray={`${4 * px} ${3 * px}`} className="opacity-0 group-focus-visible:opacity-100" pointerEvents="none" />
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
                  lab.map((line, i) => (
                    <text key={i} data-testid="handle-label" x={x + 12 * px} y={z + (i * 14 + 14) * px} fontSize={12 * px} fill="#1e3a8a" stroke="#ffffff" strokeWidth={3.5 * px} paintOrder="stroke" strokeLinejoin="round" pointerEvents="none">
                      {line}
                    </text>
                  ))}
              </g>
            );
          })}
        </g>
      )}
      {stepGeom && 'P' in stepGeom && addStepState?.a && addStepState.b && (
        <g data-testid="area-edit-step-draft">
          <polygon data-testid="step-side-1" role="button" tabIndex={0} aria-label={t(`editor.areaEdit.${stepKind === 'raised' ? 'sideRaised' : 'sideCeiling'}`, { n: 1 })} points={stepGeom.one.map((p) => p.join(',')).join(' ')} fill="rgba(37,99,235,0.22)" stroke="none" style={{ cursor: 'pointer' }} onClick={() => applyAddStep(1)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && applyAddStep(1)} />
          {stepGeom.two && (
            <polygon data-testid="step-side--1" role="button" tabIndex={0} aria-label={t(`editor.areaEdit.${stepKind === 'raised' ? 'sideRaised' : 'sideCeiling'}`, { n: 2 })} points={stepGeom.two.map((p) => p.join(',')).join(' ')} fill="rgba(217,119,6,0.22)" stroke="none" style={{ cursor: 'pointer' }} onClick={() => applyAddStep(-1)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && applyAddStep(-1)} />
          )}
          <line data-testid="step-chord" x1={stepGeom.P[0]} y1={stepGeom.P[1]} x2={stepGeom.Q[0]} y2={stepGeom.Q[1]} stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${10 * px} ${6 * px}`} pointerEvents="none" />
          <line x1={addStepState.a[0]} y1={addStepState.a[1]} x2={addStepState.b[0]} y2={addStepState.b[1]} stroke={BLUE} strokeWidth={3 * px} pointerEvents="none" />
          {[stepGeom.P, stepGeom.Q].map((pt, i) => (
            <g key={i} pointerEvents="none">
              <circle cx={pt[0]} cy={pt[1]} r={dot} fill={BLUE} stroke="#fff" strokeWidth={2 * px} />
              {(i === 0 ? stepGeom.labelP : stepGeom.labelQ).map((line, k) => (
                <text key={k} data-testid="step-end-label" x={pt[0] + 12 * px} y={pt[1] + (k * 14 + 14) * px} fontSize={12 * px} fill="#1e3a8a" stroke="#fff" strokeWidth={3.5 * px} paintOrder="stroke">
                  {line}
                </text>
              ))}
            </g>
          ))}
          <text x={(stepGeom.P[0] + stepGeom.Q[0]) / 2} y={(stepGeom.P[1] + stepGeom.Q[1]) / 2 - 8 * px} fontSize={12 * px} textAnchor="middle" fill="#1e3a8a" stroke="#fff" strokeWidth={3.5 * px} paintOrder="stroke" pointerEvents="none">
            {t('editor.areaEdit.chordInfo', { deg: Math.round(stepGeom.info.angleDeg), len: stepGeom.info.lengthM.toFixed(2) })}
          </text>
        </g>
      )}
      {addStepState?.a && !addStepState.b && (
        <g pointerEvents="none" data-testid="area-edit-step-rubber">
          <circle cx={addStepState.a[0]} cy={addStepState.a[1]} r={dot} fill={BLUE} stroke="#fff" strokeWidth={2 * px} />
          {rubber && <line x1={addStepState.a[0]} y1={addStepState.a[1]} x2={rubber.p[0]} y2={rubber.p[1]} stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${8 * px} ${5 * px}`} />}
          {rubber?.angleDeg !== undefined && (
            <text data-testid="step-angle-guide" x={rubber.p[0] + 12 * px} y={rubber.p[1] - 8 * px} fontSize={12 * px} fill="#1e3a8a" stroke="#fff" strokeWidth={3.5 * px} paintOrder="stroke">
              {t('editor.areaEdit.angle', { deg: rubber.angleDeg })}
            </text>
          )}
        </g>
      )}
      {stepGeom && !('P' in stepGeom) && <title>{issueText(t, 'NO_SPLIT', stepKind, stepGeom.fail)}</title>}
      <AnnounceHandle pending={pendingAnnounce} text={announceText} />
      <AreaDragPreview metresPerPx={mpp} />
    </g>
  );
}

/** After a nudge or a commit the handle's NEW name (its distances changed) goes to the live region, once the plan shows it. */
function AnnounceHandle({ pending, text }: { pending: { key: string; before: string } | null; text: string | null }) {
  useEffect(() => {
    if (!pending || text === null || text === pending.before) return;
    useAreaEdit.getState().setAnnounce(text);
    useAreaEdit.getState().setPendingAnnounce(null);
  }, [pending, text]);
  return null;
}
