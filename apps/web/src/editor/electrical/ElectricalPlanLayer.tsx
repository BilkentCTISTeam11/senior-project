import { electricalKind, electricalStepFinding, placeOnWall, pointOnFace, sameElectricalWall, storedLength, type ElectricalGroup } from '@keyif/scene-engine';
import type { ElectricalPoint, Vec2 } from '@keyif/scene-schema';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { planMapper } from '../areaEdit/planMapper';
import { useEditorStore } from '../editor.store';
import { isMultiTouchGesture, onSecondFinger } from '../three/touchGesture';
import { electricalBusy, electricalUi, useElectricalEdit } from './electrical.store';
import { addPoint, changePoint, deletePoint, nudgePoint, selectPoint } from './electricalActions';
import { useElectricalTexts, useElectricalView, wallKey, type NumberedFace } from './electricalView';

/** Radius of a 44 px target. */
const HIT_PX = 22;
const TAP_PX = 5;
const SYMBOL_PX = 8;
/** The middle of a symbol from the wall, and of the next one in front of it when two stand above each other. */
const OFF_WALL_PX = 15;
const ROW_PX = 20;
const INK = '#1f1b16';
const GREY = '#6b7280';
const BLUE = '#2563eb';
const RED = '#b3261e';
const AMBER = '#b45309';

/** What tells the kinds of one group apart on this small symbol. The sheet has the real symbols and a legend. */
const MARK: Record<string, string> = { SOCKET_DOUBLE: '2', SOCKET_WET: 'IP', SOCKET_WORKTOP: 'T', SWITCH_DOUBLE: '2', SWITCH_TWO_WAY: 'V', SWITCH_CROSS: 'A', SWITCH_DIMMER: 'D' };
const GLYPH: Record<ElectricalGroup, string> = { SOCKET: 'M-2.5,-3V3M2.5,-3V3', SWITCH: 'M-4,4L4,-4M4,-4L6.5,-1.5', DATA: 'M-4,-3H4V3H-4Z', LIGHT: 'M-5,-5L5,5M-5,5L5,-5' };

const ARROWS: Record<string, Vec2> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** How an arrow key moves a point along its wall: in the direction it points to on the screen, 0 across the wall. */
export function arrowAlong(dir: Vec2, key: string): -1 | 0 | 1 {
  const arrow = ARROWS[key];
  if (!arrow) return 0;
  const axis = Math.abs(dir[0]) >= Math.abs(dir[1]) ? 0 : 1;
  const way = arrow[axis] * dir[axis];
  return way > 0 ? 1 : way < 0 ? -1 : 0;
}

/** `ahead`: how far along its wall the point is from where it was taken. On another wall it is right at the pointer. */
interface Press { pointerId: number; start: Vec2; ahead: number; id: string | null; moved: boolean }

/** PRO-V2-12 §7: the points on the plan, while the "Elektrik" panel is open. */
export function ElectricalPlanLayer() {
  const shown = useEditorStore((s) => s.sheet === 'electrical' && s.electricalPlanEnabled && !s.readOnly && !s.presenting);
  return shown ? <Layer /> : null;
}

function Layer() {
  const view = useElectricalView(), texts = useElectricalTexts();
  const zoom = useEditorStore((s) => s.planZoom);
  const { selectedId, placing, gesture, place } = useElectricalEdit();
  const g = useRef<SVGGElement>(null);
  const press = useRef<Press | null>(null);
  const [px, setPx] = useState(0.01);
  const svgOf = () => g.current?.ownerSVGElement ?? null;

  const polygon = useEditorStore((s) => s.room?.floorPolygon);
  useLayoutEffect(() => {
    const measure = () => setPx((now) => { const next = planMapper(svgOf()).metresPerPx; return Math.abs(now - next) / next > 0.005 ? next : now; });
    measure();
    const svg = svgOf(), observer = typeof ResizeObserver === 'function' && svg ? new ResizeObserver(measure) : null;
    if (svg) observer?.observe(svg);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [zoom, polygon]);

  const cancel = useCallback(() => { press.current = null; electricalUi.cancel(); }, []);
  useEffect(() => {
    // A second finger zooms: it ends the drag, but the chosen kind stays.
    const lift = () => { press.current = null; electricalUi.lift(); };
    const off = onSecondFinger(lift);
    // Before the editor's own Escape, which would close the panel.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !electricalBusy() || document.querySelector('[role="menu"], [role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', lift);
    return () => { off(); window.removeEventListener('keydown', escape, true); window.removeEventListener('blur', lift); lift(); };
  }, [cancel]);

  // Undone, or its wall is gone, while it was dragged: the release will not come.
  const dragLost = gesture !== null && !view?.placed.some((p) => p.id === gesture.id);
  useEffect(() => { if (dragLost) { press.current = null; electricalUi.lift(); } }, [dragLost]);

  /** The middle of each symbol. Points above each other on one wall stand one in front of the other. */
  const drawn = useMemo(() => {
    const at: { point: ElectricalPoint; face: NumberedFace; row: number; middle: Vec2 }[] = [];
    for (const point of [...(view?.placed ?? [])].sort((a, b) => a.along - b.along || a.height - b.height)) {
      const face = view!.faces.find((f) => f.key === wallKey(point.on))!;
      const near = at.filter((o) => o.face === face && Math.abs(o.point.along - point.along) < 2 * SYMBOL_PX * px).map((o) => o.row);
      let row = 0;
      while (near.includes(row)) row++;
      at.push({ point, face, row, middle: inFront(face, point.along, (OFF_WALL_PX + row * ROW_PX) * px) });
    }
    return at;
  }, [view, px]);

  if (!view) return <g ref={g} />;

  const now = (event: ReactPointerEvent): Vec2 => planMapper(svgOf()).toRoom(event.clientX, event.clientY);
  /** The nearest place on a wall for the point that is placed or dragged. */
  const aim = (at: Vec2, id: string | null, ahead = 0) => {
    const { room, scene } = useEditorStore.getState(), kind = useElectricalEdit.getState().placing;
    const spot = room && scene && placeOnWall(room, scene, at);
    const before = scene?.electrical?.points.find((p) => p.id === id) ?? null;
    if (spot && before && ahead !== 0 && sameElectricalWall(spot.on, before.on)) {
      const length = view.faces.find((f) => f.key === wallKey(spot.on))?.segment.length ?? spot.along;
      spot.along = Math.min(length, Math.max(0, storedLength(spot.along + ahead)));
    }
    if (!room || !scene || !spot || (id !== null ? !before : !kind)) return null;
    const next = before ? { ...before, ...spot } : { id: '', kind: kind!, ...spot, height: electricalKind(kind!)!.height };
    const found = { ...spot, refusal: electricalStepFinding(room, scene, next, before) };
    useElectricalEdit.setState({ place: found, refused: null });
    return found;
  };

  const down = (event: ReactPointerEvent, id: string | null) => {
    if (press.current || event.button > 0 || !event.isPrimary || isMultiTouchGesture()) return;
    event.stopPropagation();
    const at = now(event);
    // Where symbols are close together, the chosen one is the one that is dragged.
    const under = id === null ? [] : idsUnder(at);
    const drags = selectedId !== null && under.includes(selectedId) ? selectedId : id;
    const target = drawn.find((d) => d.point.id === drags);
    press.current = { pointerId: event.pointerId, start: [event.clientX, event.clientY], ahead: target ? target.point.along - alongAt(target.face, at) : 0, id: drags, moved: false };
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* a pointer of a test cannot be captured */ }
    if (id === null) aim(at, null);
  };
  const move = (event: ReactPointerEvent) => {
    const p = press.current;
    if (p ? p.pointerId !== event.pointerId : !placing || event.pointerType !== 'mouse') return;
    if (p && !p.moved) {
      if (Math.hypot(event.clientX - p.start[0], event.clientY - p.start[1]) <= TAP_PX) return;
      p.moved = true;
      if (p.id !== null) {
        if (p.id !== selectedId) selectPoint(p.id);
        useElectricalEdit.setState({ gesture: { id: p.id }, choices: [], deleted: null });
      }
    }
    const at = now(event);
    aim(at, p?.id ?? null, p?.ahead);
  };
  const up = (event: ReactPointerEvent, id: string | null) => {
    const p = press.current;
    if (!p || p.pointerId !== event.pointerId) return;
    press.current = null;
    const at = now(event);
    if (p.id === null) {
      const spot = aim(at, null);
      const kind = useElectricalEdit.getState().placing;
      if (spot && kind && texts.tell('plan', spot.refusal ?? addPoint(kind, spot))) useEditorStore.getState().setSheetSnap('half');
      return;
    }
    if (!p.moved) {
      const under = idsUnder(at);
      if (under.length > 1) useElectricalEdit.setState({ choices: under, refused: null });
      else choose(id!);
      return;
    }
    const spot = aim(at, p.id, p.ahead);
    electricalUi.lift();
    if (spot) texts.tell('plan', spot.refusal ?? changePoint(p.id, { on: spot.on, along: spot.along }), p.id);
  };
  const lost = () => { press.current = null; electricalUi.lift(); };
  const idsUnder = (at: Vec2) => drawn.filter((d) => Math.hypot(d.middle[0] - at[0], d.middle[1] - at[1]) <= HIT_PX * px).map((d) => d.point.id);
  const choose = (id: string) => { selectPoint(id); texts.tell('plan', null, id); };

  const onKey = (event: ReactKeyboardEvent, point: ElectricalPoint, face: NumberedFace) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter' || event.key === ' ') choose(point.id);
    else if (event.key === 'Delete' || event.key === 'Backspace') { if (!event.repeat) removePoint(point); }
    else if (event.key in ARROWS) {
      const side = arrowAlong(face.segment.dir, event.key);
      // One press is one step, also when the key is held.
      if (side !== 0 && !event.repeat) {
        if (point.id !== selectedId) selectPoint(point.id);
        texts.tell('plan', nudgePoint(point.id, side * (event.shiftKey ? 0.1 : 0.01)), point.id);
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const removePoint = (point: ElectricalPoint) => {
    const name = texts.kind(point.kind), refusal = deletePoint(point.id, name, 'plan');
    if (refusal) texts.tell('plan', refusal);
    else electricalUi.say(texts.t('editor.electrical.deleted', { name }));
  };

  const spotFace = place && view.faces.find((f) => f.key === wallKey(place.on));
  const spotKind = gesture ? view.placed.find((p) => p.id === gesture.id)?.kind : placing;
  return (
    <g ref={g} data-testid="electrical-layer">
      {drawn.map(({ point, face, row, middle }) => {
        const chosen = point.id === selectedId, foot = row === 0 ? pointOnFace(face, point.along) : inFront(face, point.along, (OFF_WALL_PX + (row - 1) * ROW_PX + SYMBOL_PX) * px), warned = view.notes.get(point.id)!.length > 0;
        const color = chosen ? BLUE : point.existing ? GREY : INK;
        return (
          <g key={point.id} data-testid="electrical-point" data-electrical-id={point.id} data-selected={chosen || undefined} opacity={gesture?.id === point.id ? 0.35 : 1}>
            <Symbol kind={point.kind} foot={foot} middle={middle} px={px} color={color} />
            {warned && <circle cx={middle[0] + 8 * px} cy={middle[1] + 8 * px} r={4 * px} fill={AMBER} pointerEvents="none" data-testid="electrical-warned" />}
            <circle
              cx={middle[0]} cy={middle[1]} r={HIT_PX * px} strokeWidth={2 * px}
              role="button" tabIndex={0} aria-pressed={chosen} aria-label={[texts.point(point, view), ...view.notes.get(point.id)!.map(texts.note)].join('. ')}
              className="fill-transparent stroke-transparent outline-none focus-visible:stroke-emerald-600"
              style={{ cursor: 'pointer', touchAction: 'none' }}
              onPointerDown={(e) => down(e, point.id)} onPointerMove={move} onPointerUp={(e) => up(e, point.id)} onPointerCancel={lost}
              // A click without a pointer is that of a screen reader.
              onClick={(e) => { e.stopPropagation(); if (e.detail === 0) choose(point.id); }}
              onKeyDown={(e) => onKey(e, point, face)}
            />
          </g>
        );
      })}
      {placing && (
        <rect
          data-testid="electrical-place-area" x={-1000} y={-1000} width={2000} height={2000} fill="transparent" style={{ cursor: 'crosshair', touchAction: 'none' }}
          onPointerDown={(e) => down(e, null)} onPointerMove={move} onPointerUp={(e) => up(e, null)} onPointerCancel={lost}
          onPointerLeave={() => { if (!press.current) useElectricalEdit.setState({ place: null }); }} onClick={(e) => e.stopPropagation()}
        />
      )}
      {place && spotFace && spotKind && (
        <g data-testid="electrical-ghost" data-refused={place.refusal ?? undefined} pointerEvents="none">
          <Symbol kind={spotKind} foot={pointOnFace(spotFace, place.along)} middle={inFront(spotFace, place.along, OFF_WALL_PX * px)} px={px} color={place.refusal ? RED : BLUE} />
        </g>
      )}
    </g>
  );
}

/** How far along its wall a place in the plan is. */
const alongAt = ({ segment: { start, dir } }: NumberedFace, [x, z]: Vec2): number => (x - start[0]) * dir[0] + (z - start[1]) * dir[1];
const inFront = (face: NumberedFace, along: number, by: number): Vec2 => {
  const [x, z] = pointOnFace(face, along), [nx, nz] = face.segment.inwardNormal;
  return [x + nx * by, z + nz * by];
};

function Symbol({ kind, foot, middle, px, color }: { kind: string; foot: Vec2; middle: Vec2; px: number; color: string }) {
  const { group } = electricalKind(kind)!;
  return (
    <g pointerEvents="none" stroke={color} strokeWidth={1.5 * px} data-kind={kind}>
      <line x1={foot[0]} y1={foot[1]} x2={middle[0]} y2={middle[1]} />
      <g transform={`translate(${middle[0]} ${middle[1]}) scale(${px})`} strokeWidth={1.5}>
        <circle r={SYMBOL_PX} fill="#fff" />
        <path d={GLYPH[group]} fill="none" />
        {MARK[kind] && <text x={9} y={-6} fontSize={10} fontWeight={700} fill={color} stroke="#fff" strokeWidth={3} paintOrder="stroke">{MARK[kind]}</text>}
      </g>
    </g>
  );
}
