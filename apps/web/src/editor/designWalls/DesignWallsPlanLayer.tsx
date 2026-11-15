import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { designOf, effectiveRoom, structureCorners, wallsOf, type DesignRoom } from '@keyif/scene-engine';
import { type NewWall, type Vec2 } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useProfiledRoom } from '../wallProfile.store';
import { planMapper, type PlanMapper } from '../areaEdit/planMapper';
import { finishColor } from '../designZones/zoneColors';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import { createNewWall, newWallsOf, wallIdOf, wallIdsReady } from './designWallActions';
import { useDesignWallEdit } from './designWalls.store';
import { r2 } from './wallFrame';

const HIT_PX = 22; // radius of a 44 px target
const TAP_PX = 5;
const SNAP_PX = 12;
const BLUE = '#2563eb';
const GREY = '#6b7280';
const ringPath = (pts: readonly (readonly number[])[]) => `M${pts.map((q) => q.join(',')).join('L')}Z`;

/**
 * Snaps a point of the new-wall tool: a room corner, else the nearest point of a room wall (within 12 px), else 1 cm. With the snap toggle off only
 * the 1 cm rounding applies. Pure (the plan layer passes its mapper's `metresPerPx`).
 */
export function snapNewWallPoint(p: Vec2, polygon: readonly Vec2[], metresPerPx: number, snapOn: boolean): Vec2 {
  const round = (q: Vec2): Vec2 => [r2(q[0]), r2(q[1])];
  if (!snapOn) return round(p);
  const radius = SNAP_PX * metresPerPx;
  for (const v of polygon) if (Math.hypot(v[0] - p[0], v[1] - p[1]) <= radius) return round(v);
  let best: Vec2 | null = null;
  let bd = radius;
  for (const w of wallsOf(polygon as Vec2[])) {
    const u = Math.max(0, Math.min(w.length, (p[0] - w.start[0]) * w.dir[0] + (p[1] - w.start[1]) * w.dir[1]));
    const q: Vec2 = [w.start[0] + w.dir[0] * u, w.start[1] + w.dir[1] * u];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d <= bd) {
      best = q;
      bd = d;
    }
  }
  return round(best ?? p);
}

/**
 * LV-8f-2/3 (spec §3.2): the wall layer of the 2D plan, one child of `FloorPlanView`. While the "Duvar" panel is open it makes every room wall a 44 px
 * tap target (numbered badge), draws wall panels as coloured strokes along their wall (a tap selects the panel and its wall), joinery boxes as
 * filled rectangles with their type, and new walls as their rotated rectangle (a tap selects). With the "Yeni duvar" tool two taps (start, end)
 * add a new wall (snapped to room corners and walls). A new-wall background rect exists only while that tool runs, so it never eats the plan's own taps.
 * It renders nothing while the panel is closed.
 */
export function DesignWallsPlanLayer() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designWallsEnabled && !s.readOnly);
  const open = useDesignWallEdit((s) => s.open);
  const room = useEditorStore((s) => s.room);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const zoom = useEditorStore((s) => s.planZoom);
  const wallId = useDesignWallEdit((s) => s.wallId);
  const selectedId = useDesignWallEdit((s) => s.selectedId);
  const tool = useDesignWallEdit((s) => s.tool);
  const start = useDesignWallEdit((s) => s.start);
  const thickness = useDesignWallEdit((s) => s.thickness);
  const gRef = useRef<SVGGElement>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  const [mpp, setMpp] = useState(0.01);
  const [rubber, setRubber] = useState<Vec2 | null>(null);
  const active = enabled && open && room !== null;
  const svgOf = () => gRef.current?.ownerSVGElement ?? null;
  const mapper = (): PlanMapper => planMapper(svgOf());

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
  useEffect(() => {
    if (!active) return;
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const st = useDesignWallEdit.getState();
      if (st.start) st.setStart(null);
      else if (st.tool !== 'select') st.setTool('select');
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [active]);

  const profiled = useProfiledRoom(room); // LV-8k-2: the room under its wall profile
  const design = useMemo(() => (active && profiled ? designOf(effectiveRoom(profiled, { designZones: layer }) as DesignRoom) : null), [active, profiled, layer]);
  if (!active || !room || !design) return null;
  const px = mpp;
  const walls = wallsOf(room.floorPolygon);
  const ready = wallIdsReady(room);
  const newWalls = newWallsOf(layer ?? []);
  const ui = useDesignWallEdit.getState;
  const snapOn = () => useDesignZoneEdit.getState().snapOn;
  const point = (e: { clientX: number; clientY: number }) => {
    const m = mapper();
    return snapNewWallPoint(m.toRoom(e.clientX, e.clientY), room.floorPolygon, m.metresPerPx, snapOn());
  };
  const bgDown = (e: ReactPointerEvent) => {
    press.current = { x: e.clientX, y: e.clientY };
  };
  const bgMove = (e: ReactPointerEvent) => {
    if (start) setRubber(point(e));
  };
  const bgUp = (e: ReactPointerEvent) => {
    const p0 = press.current;
    press.current = null;
    if (p0 && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) > TAP_PX) return;
    const p = point(e);
    const st = ui();
    if (!st.start) {
      st.setStart(p);
      return;
    }
    const a = st.start;
    st.setStart(null);
    setRubber(null);
    if (createNewWall(a, p, st.thickness)) {
      useDesignWallEdit.getState().finishCreate();
      useDesignWallEdit.getState().setAnnounce(t('editor.design.wall.added'));
    }
  };
  const corners = (w: NewWall): Vec2[] => structureCorners({ id: w.id, kind: 'WALL', shape: 'RECT', x: w.x, z: w.z, width: w.width, depth: w.depth, rotationY: w.rotationY, ...(w.drop !== undefined ? { drop: w.drop } : {}) });
  const rubberCorners = start && rubber && Math.hypot(rubber[0] - start[0], rubber[1] - start[1]) >= 0.1 ? corners({ id: 'rubber', kind: 'NEW_WALL', x: (start[0] + rubber[0]) / 2, z: (start[1] + rubber[1]) / 2, width: Math.hypot(rubber[0] - start[0], rubber[1] - start[1]), depth: thickness, rotationY: Math.atan2(-(rubber[1] - start[1]), rubber[0] - start[0]) } as NewWall) : null;

  return (
    <g ref={gRef} data-testid="design-walls-layer" data-tool={tool}>
      {/* new walls: their rectangle; a tap selects */}
      {newWalls.map((w) => (
        <path key={w.id} data-testid="plan-newwall" data-zone-id={w.id} d={ringPath(corners(w))} fill={finishColor(w.finish)} fillOpacity={0.6} stroke={w.id === selectedId ? BLUE : GREY} strokeWidth={(w.id === selectedId ? 2.5 : 1.5) * px} strokeDasharray={w.drop !== undefined ? `${6 * px} ${4 * px}` : undefined} style={{ cursor: 'pointer' }} onClick={() => ui().select(w.id)} />
      ))}
      {/* joinery boxes: filled rectangle + type label */}
      {design.joinery.map((j) => (
        <g key={j.zoneId} data-testid="plan-joinery" data-zone-id={j.zoneId} onClick={() => ui().select(j.zoneId)} style={{ cursor: 'pointer' }}>
          <path d={ringPath(j.footprint)} fill={finishColor(j.finish, '#c9b79c')} fillOpacity={0.6} stroke={j.zoneId === selectedId ? BLUE : '#6b4f2a'} strokeWidth={(j.zoneId === selectedId ? 2.5 : 1.2) * px} strokeDasharray={`${6 * px} ${3 * px}`} />
          <text x={j.footprint.reduce((a, q) => a + q[0], 0) / j.footprint.length} y={j.footprint.reduce((a, q) => a + q[1], 0) / j.footprint.length} fontSize={10 * px} textAnchor="middle" dominantBaseline="middle" fill="#3b2a12" pointerEvents="none">
            {t(`editor.design.joinery.type.${j.type}`, { defaultValue: j.type })}
          </text>
        </g>
      ))}
      {/* wall panels: a coloured stroke just inside the wall line, from `from` to `to` */}
      {design.wallZones.map((z) => {
        const w = walls[z.wallIndex];
        if (!w) return null;
        const o = 0.04;
        const a: Vec2 = [w.start[0] + w.dir[0] * z.from + w.inwardNormal[0] * o, w.start[1] + w.dir[1] * z.from + w.inwardNormal[1] * o];
        const b: Vec2 = [w.start[0] + w.dir[0] * z.to + w.inwardNormal[0] * o, w.start[1] + w.dir[1] * z.to + w.inwardNormal[1] * o];
        return (
          <line key={z.zoneId} data-testid="plan-wall-zone" data-zone-id={z.zoneId} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={z.zoneId === selectedId ? BLUE : finishColor(z.finish)} strokeWidth={(z.zoneId === selectedId ? 7 : 5) * px} strokeLinecap="butt" style={{ cursor: 'pointer' }} onClick={() => {
            const id = wallIdOf(room, z.wallIndex);
            if (id) ui().selectWall(id);
            ui().select(z.zoneId);
          }} />
        );
      })}
      {/* the room's walls as tap targets (44 px) with a numbered badge */}
      {ready &&
        tool !== 'newWall' &&
        walls.map((w) => {
          const id = wallIdOf(room, w.index);
          const sel = id !== undefined && id === wallId;
          const mid: Vec2 = [(w.start[0] + w.end[0]) / 2, (w.start[1] + w.end[1]) / 2];
          return (
            <g key={w.index} data-testid="plan-wall-target" data-wall-index={w.index} data-selected={sel ? 'true' : undefined}>
              {sel && <line x1={w.start[0]} y1={w.start[1]} x2={w.end[0]} y2={w.end[1]} stroke={BLUE} strokeOpacity={0.55} strokeWidth={4 * px} pointerEvents="none" />}
              <line x1={w.start[0]} y1={w.start[1]} x2={w.end[0]} y2={w.end[1]} stroke="transparent" strokeWidth={2 * HIT_PX * px} strokeLinecap="butt" style={{ cursor: 'pointer' }} role="button" aria-label={t('editor.design.wall.planWall', { n: w.index + 1 })} tabIndex={0}
                onClick={() => id && ui().selectWall(id)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && id && ui().selectWall(id)} />
              {zoom >= 0.6 && (
                <text data-testid="plan-wall-badge" x={mid[0] + w.inwardNormal[0] * 0.2} y={mid[1] + w.inwardNormal[1] * 0.2} fontSize={11 * px} textAnchor="middle" dominantBaseline="middle" fill={sel ? BLUE : GREY} fontWeight={sel ? 700 : 400} pointerEvents="none">
                  {t('editor.areaEdit.wallBadge', { n: w.index + 1 })}
                </text>
              )}
            </g>
          );
        })}
      {tool === 'newWall' && (
        <>
          <rect data-testid="design-walls-bg" x={-1000} y={-1000} width={2000} height={2000} fill="transparent" style={{ touchAction: 'none', cursor: 'crosshair' }} onPointerDown={bgDown} onPointerMove={bgMove} onPointerUp={bgUp} />
          {start && <circle data-testid="newwall-start" cx={start[0]} cy={start[1]} r={5 * px} fill={BLUE} pointerEvents="none" />}
          {rubberCorners && <path data-testid="newwall-rubber" d={ringPath(rubberCorners)} fill={BLUE} fillOpacity={0.2} stroke={BLUE} strokeWidth={2 * px} strokeDasharray={`${6 * px} ${4 * px}`} pointerEvents="none" />}
        </>
      )}
    </g>
  );
}
