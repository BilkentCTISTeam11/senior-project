import { Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  homePlan, rotatePlanPoint, sharedBodySpans, viewBoundsOf,
  type HomePlan, type PlacementPose, type PlacementSnapLine, type PlanBounds, type PlanDoor, type PlanRoom, type PlanStair, type PlanZone, type SharedWalls, type SpaceVoid,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { cn } from '../lib/cn';
import type { HomeDetail } from './homes.api';
import { sharedWallsOf } from './overviewHome';
import { hitRoom, moveMatrix, moveRoomPose, ROOM_HIT_MARGIN_PX, useHomeSpaceVoids, type DoorChip } from './placementView';
import { roomTone, TONE_FILL, type RoomTone } from './roomTone';
import type { ZoneDrawOverlay } from './useZoneEditor';

/** P3-3b: the plan of one home level; read-only drawing, rooms are focusable buttons that report their space id. */
const W = 800;
const H = 520;
const PADDING = 0.1;
const FONT = 14;
const DASH = '8 5';
/** Plan stroke of every stair railing line (side rails and the wall handrail read the same; the wall handrail was a 0.7 px hairline). */
const STAIR_RAIL_WIDTH = 1;
const STAIR_RAIL_CLASS = 'stroke-ink-500';
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const STEP = 1.25;
const DRAG_THRESHOLD = 4;
/** Screen-pixel margin around a draggable stair footprint that still starts a stair drag. */
const STAIR_HIT_MARGIN = 4;
/** Screen pixels of pointer travel before a press on a room in layout mode becomes a drag (below it, a tap only selects). */
const MOVE_THRESHOLD = DRAG_THRESHOLD;

export interface Camera {
  scale: number;
  x: number;
  y: number;
}
export const HOME_CAMERA: Camera = { scale: 1, x: 0, y: 0 };
const clampScale = (s: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, s));
/** Keeps at least part of the plan in view: the pan may not exceed the half-extents of view and scaled plan together. */
const clampCamera = (c: Camera): Camera => {
  const limitX = ((W / 2) * (1 + c.scale)) * 0.9, limitY = ((H / 2) * (1 + c.scale)) * 0.9;
  return { scale: c.scale, x: Math.min(limitX, Math.max(-limitX, c.x)), y: Math.min(limitY, Math.max(-limitY, c.y)) };
};
/** Zooms by `factor` keeping the viewBox point `p` fixed on screen (`p` = centre for the buttons). */
const zoomAt = (c: Camera, factor: number, p: [number, number] = [W / 2, H / 2]): Camera => {
  const scale = clampScale(c.scale * factor);
  const k = scale / c.scale;
  return clampCamera({ scale, x: p[0] - W / 2 - k * (p[0] - c.x - W / 2), y: p[1] - H / 2 - k * (p[1] - c.y - H / 2) });
};
/** Scale about the viewBox centre, then translate (in viewBox units). */
const cameraTransform = (c: Camera) => `translate(${c.x} ${c.y}) translate(${W / 2} ${H / 2}) scale(${c.scale}) translate(${-W / 2} ${-H / 2})`;

/**
 * Metres → viewBox units so the extent (min 1 m each way) fits with 10 % padding each side, centred.
 *
 * P3-6h: `angle` (radians, see `homeViewAngle`) turns the drawing about the home origin before it is fitted, so the walls of a
 * home captured off axis are horizontal and vertical on screen. `extent` is then in the VIEW frame (the home turned by `angle`,
 * see `viewBoundsOf`); with no angle it is the plain home extent. `unproject` undoes both the fit and the turn.
 */
export function fit(extent: PlanBounds, angle = 0) {
  const w = Math.max(1, extent.maxX - extent.minX), h = Math.max(1, extent.maxZ - extent.minZ);
  const ppm = Math.min((W * (1 - 2 * PADDING)) / w, (H * (1 - 2 * PADDING)) / h);
  const cx = (extent.minX + extent.maxX) / 2, cz = (extent.minZ + extent.maxZ) / 2;
  return {
    ppm,
    project: (p: Vec2): Vec2 => {
      const [x, z] = rotatePlanPoint(p, angle);
      return [W / 2 + (x - cx) * ppm, H / 2 + (z - cz) * ppm];
    },
    unproject: ([x, y]: Vec2): Vec2 => rotatePlanPoint([cx + (x - W / 2) / ppm, cz + (y - H / 2) / ppm], -angle),
  };
}

const roomFill = (room: Pick<PlanRoom, 'kind' | 'roomType'>) => TONE_FILL[roomTone(room)];
/** P3-4: a zone is the room's tone (its own type when it has one) at about 12 %, a stronger shade of the same token than the room's fill so it shows on it. */
const ZONE_TINT: Record<RoomTone, string> = {
  outdoor: 'fill-emerald-600/12',
  corridor: 'fill-ink-500/12',
  other: 'fill-ink-500/12',
  wet: 'fill-copper-600/12',
  living: 'fill-emerald-600/12',
};
const zoneTint = (room: Pick<PlanRoom, 'kind' | 'roomType'>, zone: Pick<PlanZone, 'roomType'>) =>
  ZONE_TINT[zone.roomType ? roomTone({ kind: 'ROOM', roomType: zone.roomType }) : roomTone(room)];

const points = (polygon: readonly Vec2[], project: (p: Vec2) => Vec2) => polygon.map((p) => project(p).join(',')).join(' ');

function DoorMarks({ door, project }: { door: PlanDoor; project: (p: Vec2) => Vec2 }) {
  const a = project(door.a), b = project(door.b);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  const nx = -dy / length, ny = dx / length;
  if (door.type === 'WINDOW') {
    const o = 3;
    return (
      <g aria-hidden>
        <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="stroke-white" strokeWidth={6} />
        <line x1={a[0] + nx * o} y1={a[1] + ny * o} x2={b[0] + nx * o} y2={b[1] + ny * o} className="stroke-ink-700" strokeWidth={1.2} />
        <line x1={a[0] - nx * o} y1={a[1] - ny * o} x2={b[0] - nx * o} y2={b[1] - ny * o} className="stroke-ink-700" strokeWidth={1.2} />
      </g>
    );
  }
  const tick = 4;
  return (
    <g aria-hidden>
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="stroke-white" strokeWidth={7} />
      {[a, b].map((p, i) => (
        <line key={i} x1={p[0] + nx * tick} y1={p[1] + ny * tick} x2={p[0] - nx * tick} y2={p[1] - ny * tick} className="stroke-ink-700" strokeWidth={1.8} />
      ))}
    </g>
  );
}

function RoomLabel({ room, project, tag, area, notPlaced, manual }: { room: PlanRoom; project: (p: Vec2) => Vec2; tag: boolean; area: string; notPlaced: string; manual?: string | null }) {
  if (!room.labelPoint) return null;
  const xs = room.polygon.map((p) => project(p)[0]), ys = room.polygon.map((p) => project(p)[1]);
  const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
  const showName = width >= room.name.length * FONT * 0.6 + 6 && height >= FONT * 1.8;
  const showArea = showName && height >= FONT * 3.2 && width >= area.length * FONT * 0.6 + 6;
  const lines: { key: string; text: string; size: number; muted?: boolean }[] = [];
  if (showName) lines.push({ key: 'label', text: room.name, size: FONT });
  if (showArea) lines.push({ key: 'area', text: area, size: FONT - 1, muted: true });
  if (tag) lines.push({ key: 'tag', text: notPlaced, size: FONT - 2, muted: true });
  if (manual) lines.push({ key: 'manual', text: manual, size: FONT - 2, muted: true });
  if (lines.length === 0) return null;
  const [cx, cy] = project(room.labelPoint);
  const lineHeight = FONT * 1.3;
  const top = cy - ((lines.length - 1) * lineHeight) / 2;
  return (
    <>
      {lines.map((line, i) => (
        <text
          key={line.key}
          data-testid={`home-plan-${line.key}-${room.spaceId}`}
          x={cx}
          y={top + i * lineHeight}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={line.size}
          className={cn('pointer-events-none select-none', line.muted ? 'fill-ink-700' : 'fill-ink-950')}
        >
          {line.text}
        </text>
      ))}
    </>
  );
}

/** P3-4: the name and the area of a zone at its label point, in the room label's style but smaller; a line is left out where the zone is too small for it. */
function ZoneLabel({ zone, project, area }: { zone: PlanZone; project: (p: Vec2) => Vec2; area: string }) {
  const xs = zone.polygon.map((p) => project(p)[0]), ys = zone.polygon.map((p) => project(p)[1]);
  const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
  const size = FONT - 2;
  const showName = width >= zone.name.length * size * 0.6 + 6 && height >= size * 1.8;
  const showArea = showName && height >= size * 3.2 && width >= area.length * size * 0.6 + 6;
  const lines: { key: string; text: string; size: number; muted?: boolean }[] = [];
  if (showName) lines.push({ key: 'name', text: zone.name, size });
  if (showArea) lines.push({ key: 'area', text: area, size: size - 1, muted: true });
  if (lines.length === 0) return null;
  const [cx, cy] = project(zone.labelPoint);
  const lineHeight = size * 1.3;
  const top = cy - ((lines.length - 1) * lineHeight) / 2;
  return (
    <>
      {lines.map((line, i) => (
        <text
          key={line.key}
          data-testid={`home-plan-zone-${line.key}-${zone.id}`}
          x={cx}
          y={top + i * lineHeight}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={line.size}
          className={cn('pointer-events-none select-none', line.muted ? 'fill-ink-700' : 'fill-ink-950')}
        >
          {line.text}
        </text>
      ))}
    </>
  );
}

/** P3-4 S6: the zone being drawn: suggested cuts, the zones it would make, the clicked corners and a rubber band to the pointer. */
function ZoneDrawMarks({ draw, project }: { draw: ZoneDrawOverlay; project: (p: Vec2) => Vec2 }) {
  const pts = draw.points.map(project);
  const hover = draw.hover ? project(draw.hover.point) : null;
  const path = (list: readonly Vec2[]) => list.map((p) => p.join(',')).join(' ');
  const centre = (polygon: readonly Vec2[]): Vec2 => {
    const xs = polygon.map((p) => project(p)[0]), ys = polygon.map((p) => project(p)[1]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  };
  const rubber = hover && pts.length > 0 ? [...pts, hover] : pts;
  return (
    <g data-testid="home-plan-zone-draw" data-mode={draw.mode} className="pointer-events-none" aria-hidden>
      {draw.suggestions.map(([a, b], i) => {
        const pa = project(a), pb = project(b);
        return <line key={`sg${i}`} data-testid="home-plan-zone-suggestion" x1={pa[0]} y1={pa[1]} x2={pb[0]} y2={pb[1]} className="stroke-emerald-500/70" strokeWidth={2} strokeDasharray="3 5" />;
      })}
      {draw.preview.map((zone, i) => {
        const [cx, cy] = centre(zone.polygon);
        return (
          <g key={zone.id} data-testid={`home-plan-zone-preview-${i}`}>
            <polygon points={path(zone.polygon.map(project))} strokeLinejoin="round" strokeWidth={2} className={i % 2 === 0 ? 'fill-emerald-500/25 stroke-emerald-700' : 'fill-copper-600/25 stroke-copper-600'} />
            <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" fontSize={FONT} className="select-none fill-ink-950">{zone.name}</text>
          </g>
        );
      })}
      {rubber.length >= 2 && <polyline data-testid="home-plan-zone-line" points={path(rubber)} fill="none" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="stroke-emerald-700" />}
      {draw.mode === 'area' && hover && pts.length >= 3 && <line x1={hover[0]} y1={hover[1]} x2={pts[0]![0]} y2={pts[0]![1]} strokeWidth={1.5} strokeDasharray="4 4" className="stroke-emerald-700/60" />}
      {pts.map((p, i) => <circle key={`pt${i}`} data-testid="home-plan-zone-point" cx={p[0]} cy={p[1]} r={i === 0 && draw.mode === 'area' && pts.length >= 3 ? 8 : 5} className="fill-white stroke-emerald-700" strokeWidth={2.5} />)}
      {hover && <circle data-testid="home-plan-zone-hover" data-kind={draw.hover!.kind} cx={hover[0]} cy={hover[1]} r={draw.hover!.kind === 'free' ? 3 : 6} fill="none" strokeWidth={2} className={draw.hover!.kind === 'free' ? 'stroke-ink-500' : 'stroke-copper-600'} />}
    </g>
  );
}

/** P3-6b: one stair of the level; a design drawing from params, not focusable and not clickable. */
function StairMarks({ stair, project, text }: { stair: PlanStair; project: (p: Vec2) => Vec2; text: string }) {
  const up = stair.role === 'up';
  const arrow = stair.arrow.map(project);
  const last = arrow[arrow.length - 1], prev = arrow[arrow.length - 2];
  let head: string | null = null;
  if (last && prev) {
    const dx = last[0] - prev[0], dy = last[1] - prev[1];
    const len = Math.hypot(dx, dy);
    if (len > 0) {
      const ux = dx / len, uy = dy / len, s = 8, hw = 4;
      head = [last, [last[0] - ux * s - uy * hw, last[1] - uy * s + ux * hw], [last[0] - ux * s + uy * hw, last[1] - uy * s - ux * hw]].map((p) => p.join(',')).join(' ');
    }
  }
  const [lx, ly] = project(stair.labelPoint);
  const line = (a: Vec2, b: Vec2, key: string, dashed: boolean, width = 1.5) => {
    const pa = project(a), pb = project(b);
    return <line key={key} x1={pa[0]} y1={pa[1]} x2={pb[0]} y2={pb[1]} className="stroke-ink-700" strokeWidth={width} strokeDasharray={dashed ? '4 3' : undefined} />;
  };
  return (
    <g data-testid={`home-plan-stair-${stair.connectionId}`} data-role={stair.role} className="pointer-events-none" aria-hidden>
      <polygon points={points(stair.footprint, project)} strokeLinejoin="round" strokeWidth={2} strokeDasharray={up ? undefined : DASH} className="fill-white/60 stroke-ink-700" />
      {!up && stair.stairwell.map((ring, i) => <polygon key={`sw${i}`} data-testid={`home-plan-stairwell-${stair.connectionId}-${i}`} points={points(ring, project)} strokeLinejoin="round" strokeWidth={1.5} className="fill-white/80 stroke-ink-700" />)}
      {stair.well?.outline.map((ring, i) => <polygon key={`wl${i}`} data-testid={`home-plan-stair-well-${stair.connectionId}-${i}`} points={points(ring, project)} strokeLinejoin="round" strokeWidth={1.5} className="fill-white/80 stroke-ink-700" />)}
      {up && stair.treadLines.map((l, i) => line(l.a, l.b, `t${i}`, l.dashed))}
      {up && stair.breakLine && <polyline points={zigzag(project(stair.breakLine[0]), project(stair.breakLine[1]))} fill="none" className="stroke-ink-950" strokeWidth={1.5} />}
      {stair.railings.map((rl, i) => rl.length >= 2 && <polyline key={`rl${i}`} data-testid={`home-plan-stair-railing-${stair.connectionId}-${i}`} points={points(rl, project)} fill="none" strokeWidth={STAIR_RAIL_WIDTH} className={STAIR_RAIL_CLASS} />)}
      {(stair.wallRails ?? []).map((rl, i) => rl.length >= 2 && <polyline key={`wr${i}`} data-testid={`home-plan-stair-wall-rail-${stair.connectionId}-${i}`} points={points(rl, project)} fill="none" strokeWidth={STAIR_RAIL_WIDTH} strokeLinecap="round" className={STAIR_RAIL_CLASS} />)}
      {!up && stair.topEdge && line(stair.topEdge[0], stair.topEdge[1], 'top', false, 3)}
      {arrow.length >= 2 && <polyline points={arrow.map((p) => p.join(',')).join(' ')} fill="none" className="stroke-emerald-700" strokeWidth={2} />}
      {head && <polygon points={head} className="fill-emerald-700" />}
      <text data-testid={`home-plan-stair-label-${stair.connectionId}`} x={lx} y={ly - 8} textAnchor="middle" dominantBaseline="central" fontSize={FONT - 1} className="select-none fill-ink-950">{text}</text>
    </g>
  );
}

/** A zig-zag cut line between two projected points. */
function zigzag(a: Vec2, b: Vec2): string {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return `${a.join(',')} ${b.join(',')}`;
  const nx = -dy / len, ny = dx / len, amp = 4;
  const mid = (k: number, side: number): Vec2 => [a[0] + dx * k + nx * amp * side, a[1] + dy * k + ny * amp * side];
  return [a, mid(0.4, 0), mid(0.47, 1), mid(0.53, -1), mid(0.6, 0), b].map((p) => p.join(',')).join(' ');
}

/** True when `p` lies inside `polygon` (even-odd) or within `margin` of its outline; same units for all arguments. */
export function pointNearPolygon(p: Vec2, polygon: readonly Vec2[], margin = 0): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = polygon[i]!, [xj, yj] = polygon[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return true;
  if (!(margin > 0)) return false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [ax, ay] = polygon[j]!, [bx, by] = polygon[i]!;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const k = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
    if (Math.hypot(p[0] - (ax + k * dx), p[1] - (ay + k * dy)) <= margin) return true;
  }
  return false;
}

/** Client pixels -> viewBox units -> undo the camera -> home metres (x, z); null while the plan has nothing to map. */
export function planPointFromClient(
  rect: { left: number; top: number; width: number; height: number },
  client: [number, number],
  camera: Camera,
  unproject: ((p: Vec2) => Vec2) | null,
): Vec2 | null {
  if (!unproject || !(rect.width > 0) || !(rect.height > 0)) return null;
  const vx = ((client[0] - rect.left) * W) / rect.width, vy = ((client[1] - rect.top) * H) / rect.height;
  const qx = (vx - camera.x - W / 2) / camera.scale + W / 2, qy = (vy - camera.y - H / 2) / camera.scale + H / 2;
  return unproject([qx, qy]);
}

/** P3-3d: one pointer event of a room gesture in layout mode (`point` = the RAW pointer position in home metres). */
export interface PlacementGesture {
  /** 'cancel': the gesture was aborted (Escape, pointercancel); the room goes back to where it was at 'start'. */
  phase: 'start' | 'move' | 'end' | 'cancel';
  spaceId: string;
  point: Vec2;
  /** Alt held: snapping is suspended. */
  alt: boolean;
  /** Screen pixels per metre at this moment (for the snap radius). */
  pxPerMetre: number;
  /** 'end' only: the pointer travelled past the drag threshold (false = a plain tap, which selects). */
  moved: boolean;
}

/** P3-3d: a door chip with its text, drawn at the selected room's door. */
export type PlacementDoorChip = DoorChip & { text: string };

/**
 * P3-5 5c: the door tool of the block mode. While it is given, the doors of the shown level that `eligible` accepts are drawn as buttons
 * (testid `placement-door-pick-<spaceId>-<openingId>`) and rooms cannot be pressed or dragged: a click on a door reports it.
 */
export interface PlacementDoorPick {
  /** The door chosen first (a door of a block room), drawn highlighted. */
  picked: { spaceId: string; openingId: string } | null;
  eligible: (door: PlanDoor) => boolean;
  onPick: (spaceId: string, openingId: string) => void;
}

/**
 * P3-3d layout mode: everything the plan draws and reports while rooms are placed by hand. The caller owns the draft; the SVG draws
 * `plan` (the draft home's plan with the unplaced strip frozen) and moves ONE room by transform while it is dragged (P3-5 5b: or a
 * whole block of rooms, see `moving.spaceIds`).
 */
export interface PlacementLayer {
  plan: HomePlan;
  /** Shared walls of the drawn draft home (bodies of the moving room are hidden while it moves). */
  shared: SharedWalls | undefined;
  onGesture: (gesture: PlacementGesture) => void;
  /**
   * The room being dragged: drawn with pose `from` in `plan`, shown at `to`; its riding stairs (connection ids) move with it. P3-5 5b:
   * with `spaceIds` the rooms of a whole block move (`spaceId` is the one under the pointer): the motion is one rigid map of the home
   * frame, so the transform that carries `spaceId` from `from` to `to` carries every member (and their labels and zones) the same way.
   */
  moving: { spaceId: string; spaceIds?: ReadonlySet<string>; from: PlacementPose; to: PlacementPose; stairIds: readonly string[] } | null;
  /** Block mode: rooms drawn as selected (every member of the block). */
  highlightIds?: ReadonlySet<string>;
  /** Block mode: the door tool (see `PlacementDoorPick`). */
  doorPick?: PlacementDoorPick;
  snapLines: readonly PlacementSnapLine[];
  /** Wall segments (home frame) of crossing pairs, drawn red. */
  crossings: readonly (readonly [Vec2, Vec2])[];
  /** While a room is dragged: the red walls of THAT room, computed at pose `from`; they ride the drag transform like the room does. */
  movingCrossings?: { segments: readonly (readonly [Vec2, Vec2])[]; from: PlacementPose } | null;
  doorChips: readonly PlacementDoorChip[];
  /** Outlines of the neighbouring level, drawn faint. */
  ghost: readonly (readonly Vec2[])[];
  /** The shared body whose thickness chips are open: drawn highlighted. */
  activeBodyId: string | null;
  /** Rooms that carry the "elle yerleştirildi" line. */
  manualIds: ReadonlySet<string>;
  manualText: string;
  /** A short readout above the plan while dragging (the snap distance). */
  readout: string | null;
}

interface HomePlanSvgBase {
  home: HomeDetail;
  levelId: string;
  selectedSpaceId?: string | null;
  onSelect?: (spaceId: string) => void;
  /** P3-6c: a click (not a drag) on the plan reports the point in home metres [x, z]. */
  onPlanPoint?: (point: Vec2) => void;
  /**
   * P3-6h: when given, the camera fit uses these bounds (home metres) instead of the plan's own extent, so editing
   * (e.g. moving a stair) does not rescale the plan. Rooms outside the bounds simply draw outside the 10 % padding.
   */
  fitExtent?: PlanBounds;
  /**
   * P3-6h: the plan is drawn turned by this angle (radians, `homeViewAngle`) so the walls are horizontal and vertical on screen.
   * Everything drawn turns (rooms, walls, doors, stairs), text stays upright, taps, drag and hit tests are mapped back to the home
   * frame. With a turn, `fitExtent` is in the view frame (`viewBoundsOf(points, viewAngle)`). Default 0: no turn.
   */
  viewAngle?: number;
  /**
   * P3-6q: the gallery voids of the home (`useHomeSpaceVoids`, derived once per saved version by the caller); absent = derived here.
   * Layout mode draws the layer's plan and never derives them.
   */
  voids?: readonly SpaceVoid[];
  /** P3-4 S6: the pointer moving over the plan without a button pressed, in home metres; null when it leaves. Zone drawing only. */
  onPlanHover?: (point: Vec2 | null) => void;
  /** P3-4 S6: a zone being drawn (corners, rubber band, suggested cuts, the zones it would make). Drawn above everything, never hit-tested. */
  zoneDraw?: ZoneDrawOverlay;
}

/** The stair editor's gestures (P3-6h). Never together with layout mode. */
interface StairGestureProps {
  /** P3-6h: connection id of the stair whose footprint can be dragged; needs `onStairDrag` and a stair of this level. */
  dragStairId?: string;
  /**
   * P3-6h: stair drag. A pointer down inside the footprint of `dragStairId` (plus a 4 px screen margin) starts a stair
   * drag instead of the camera pan, with pointer capture. Reports 'start' on pointer down, 'move' (throttled with
   * requestAnimationFrame, the last pending one is flushed before 'end') and 'end' on pointer up, cancel or leave.
   * The point is the RAW pointer position in home metres [x, z]; the caller computes the grab offset (stair centre minus
   * the 'start' point) and applies it to later points. A click without movement on the footprint does not fire `onPlanPoint`.
   */
  onStairDrag?: (point: Vec2, phase: 'start' | 'move' | 'end') => void;
  /** P3-6h: with `dragStairId` set and the plan focused, the R key calls this with 1, Shift+R with -1. */
  onStairRotate?: (dir: 1 | -1) => void;
  placement?: undefined;
}

/** Layout mode (P3-3d): rooms are selected and dragged; the stair drag is off. */
interface LayoutGestureProps {
  placement: PlacementLayer;
  dragStairId?: undefined;
  onStairDrag?: undefined;
  onStairRotate?: undefined;
}

export type HomePlanSvgProps = HomePlanSvgBase & (StairGestureProps | LayoutGestureProps);

export function HomePlanSvg({ home, levelId, selectedSpaceId, onSelect, onPlanPoint, fitExtent, viewAngle = 0, voids: givenVoids, onPlanHover, zoneDraw, dragStairId, onStairDrag, onStairRotate, placement }: HomePlanSvgProps) {
  const { t, i18n } = useTranslation();
  const layout = placement !== undefined;
  const ownVoids = useHomeSpaceVoids(layout || givenVoids ? null : home);
  const voids = givenVoids ?? ownVoids;
  const ownPlan = useMemo(() => (layout ? null : homePlan(home, levelId, { voids })), [home, levelId, layout, voids]);
  const plan = placement ? placement.plan : ownPlan!;
  const level = home.levels.find((l) => l.id === levelId);
  const [camera, setCamera] = useState<Camera>(HOME_CAMERA);
  const hintId = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; camX: number; camY: number; moved: boolean; pointerId: number } | null>(null);
  const suppressClick = useRef(false);
  const stairDrag = useRef<{ pointerId: number; pending: Vec2 | null; raf: number | null } | null>(null);
  const [stairDragging, setStairDragging] = useState(false);
  const lastStairPoint = useRef<Vec2 | null>(null);
  // P3-3d: a room gesture in layout mode (press on a room; it becomes a drag past the threshold).
  const moveDrag = useRef<{ pointerId: number; spaceId: string; x: number; y: number; moved: boolean; pending: { point: Vec2; alt: boolean; ppm: number } | null; raf: number | null; last: { point: Vec2; alt: boolean; ppm: number } } | null>(null);
  const [moveDragging, setMoveDragging] = useState(false);
  const onGestureRef = useRef(placement?.onGesture);
  useEffect(() => { onGestureRef.current = placement?.onGesture; });
  const cancelRoomMoveRef = useRef<() => void>(() => {});
  const onStairDragRef = useRef(onStairDrag);
  useEffect(() => { onStairDragRef.current = onStairDrag; });
  useEffect(() => () => {
    const raf = stairDrag.current?.raf;
    if (raf != null) cancelAnimationFrame(raf);
    const mraf = moveDrag.current?.raf;
    if (mraf != null) cancelAnimationFrame(mraf);
  }, []);

  // React's onWheel is passive, so ctrl/⌘-wheel (and a trackpad pinch, which sends ctrl+wheel) is a native listener.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const p: [number, number] = rect.width > 0 && rect.height > 0
        ? [((event.clientX - rect.left) * W) / rect.width, ((event.clientY - rect.top) * H) / rect.height]
        : [W / 2, H / 2];
      setCamera((c) => zoomAt(c, Math.exp(-event.deltaY * 0.01), p));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (factor: number) => setCamera((c) => zoomAt(c, factor));
  const reset = () => setCamera(HOME_CAMERA);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (dragStairId && onStairRotate && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      onStairRotate(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === '+' || event.key === '=') zoomBy(STEP);
    else if (event.key === '-' || event.key === '_') zoomBy(1 / STEP);
    else if (event.key === '0') reset();
  };

  const dragStair = onStairDrag && dragStairId ? plan.stairs.find((s) => s.connectionId === dragStairId) : undefined;
  const stairPoint = (event: PointerEvent<SVGSVGElement>): Vec2 | null => {
    const rect = svgRef.current?.getBoundingClientRect();
    return rect ? planPointFromClient(rect, [event.clientX, event.clientY], camera, unproject) : null;
  };
  const flushStairMove = () => {
    const d = stairDrag.current;
    if (!d) return;
    if (d.raf !== null) { cancelAnimationFrame(d.raf); d.raf = null; }
    if (d.pending) {
      const p = d.pending;
      d.pending = null;
      onStairDragRef.current?.(p, 'move');
    }
  };
  const endStairDrag = (event?: PointerEvent<SVGSVGElement>) => {
    const d = stairDrag.current;
    if (!d) return;
    flushStairMove();
    stairDrag.current = null;
    setStairDragging(false);
    try { svgRef.current?.releasePointerCapture?.(d.pointerId); } catch { /* not captured */ }
    const p = event ? stairPoint(event) : null;
    if (p) onStairDragRef.current?.(p, 'end');
    else onStairDragRef.current?.(d.pending ?? lastStairPoint.current ?? [0, 0], 'end');
  };
  const hitsStair = (p: Vec2): boolean => {
    if (!dragStair) return false;
    const rect = svgRef.current?.getBoundingClientRect();
    // 4 screen px -> viewBox units -> metres (undo the camera scale and the fit scale).
    const margin = rect && rect.width > 0 ? (STAIR_HIT_MARGIN * W) / rect.width / (ppm * camera.scale) : 0;
    return pointNearPolygon(p, dragStair.footprint, margin);
  };

  const screenPxPerMetre = () => {
    const rect = svgRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 ? ppm * camera.scale * (rect.width / W) : ppm * camera.scale;
  };
  const sendMove = (md: NonNullable<typeof moveDrag.current>, phase: 'move' | 'end') => {
    const q = md.pending ?? md.last;
    onGestureRef.current?.({ phase, spaceId: md.spaceId, point: q.point, alt: q.alt, pxPerMetre: q.ppm, moved: md.moved });
  };
  const flushRoomMove = () => {
    const md = moveDrag.current;
    if (!md) return;
    if (md.raf !== null) { cancelAnimationFrame(md.raf); md.raf = null; }
    if (md.pending && md.moved) {
      sendMove(md, 'move');
      md.last = md.pending;
      md.pending = null;
    }
  };
  const endRoomMove = (event?: PointerEvent<SVGSVGElement>) => {
    const md = moveDrag.current;
    if (!md) return;
    flushRoomMove();
    moveDrag.current = null;
    setMoveDragging(false);
    try { svgRef.current?.releasePointerCapture?.(md.pointerId); } catch { /* not captured */ }
    const p = event ? stairPoint(event) : null;
    if (p && md.moved) md.last = { point: p, alt: event!.altKey, ppm: md.last.ppm };
    onGestureRef.current?.({ phase: 'end', spaceId: md.spaceId, point: md.last.point, alt: md.last.alt, pxPerMetre: md.last.ppm, moved: md.moved });
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    // A second finger or button while a room or stair is held does not start anything else.
    if (moveDrag.current || stairDrag.current) return;
    if (placement && !placement.doorPick) {
      const p = stairPoint(event);
      const rect = svgRef.current?.getBoundingClientRect();
      const margin = rect && rect.width > 0 ? (ROOM_HIT_MARGIN_PX * W) / rect.width / (ppm * camera.scale) : 0;
      const id = p ? hitRoom(placement.plan, p, selectedSpaceId, margin) : null;
      if (p && id) {
        const first = { point: p, alt: event.altKey, ppm: screenPxPerMetre() };
        moveDrag.current = { pointerId: event.pointerId, spaceId: id, x: event.clientX, y: event.clientY, moved: false, pending: null, raf: null, last: first };
        drag.current = null;
        // The click that follows this press must not select a second time or report a plan point.
        suppressClick.current = true;
        try { svgRef.current?.setPointerCapture?.(event.pointerId); } catch { /* not capturable */ }
        onGestureRef.current?.({ phase: 'start', spaceId: id, point: p, alt: event.altKey, pxPerMetre: first.ppm, moved: false });
        return;
      }
    }
    if (dragStair) {
      const p = stairPoint(event);
      if (p && hitsStair(p)) {
        stairDrag.current = { pointerId: event.pointerId, pending: null, raf: null };
        lastStairPoint.current = p;
        drag.current = null;
        // The click that follows this press must neither report a plan point nor select the room underneath.
        suppressClick.current = true;
        try { svgRef.current?.setPointerCapture?.(event.pointerId); } catch { /* not capturable */ }
        setStairDragging(true);
        onStairDrag!(p, 'start');
        return;
      }
    }
    drag.current = { x: event.clientX, y: event.clientY, camX: camera.x, camY: camera.y, moved: false, pointerId: event.pointerId };
    suppressClick.current = false;
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (onPlanHover && event.buttons === 0 && !drag.current) onPlanHover(stairPoint(event));
    const md = moveDrag.current;
    if (md) {
      if (event.pointerId !== md.pointerId) return;
      if (event.buttons === 0) {
        endRoomMove(event);
        return;
      }
      if (!md.moved) {
        if (Math.hypot(event.clientX - md.x, event.clientY - md.y) < MOVE_THRESHOLD) return;
        md.moved = true;
        setMoveDragging(true);
      }
      const p = stairPoint(event);
      if (!p) return;
      md.pending = { point: p, alt: event.altKey, ppm: screenPxPerMetre() };
      if (md.raf === null) {
        md.raf = requestAnimationFrame(() => {
          const cur = moveDrag.current;
          if (!cur) return;
          cur.raf = null;
          if (cur.pending) {
            const q = cur.pending;
            cur.pending = null;
            cur.last = q;
            onGestureRef.current?.({ phase: 'move', spaceId: cur.spaceId, point: q.point, alt: q.alt, pxPerMetre: q.ppm, moved: true });
          }
        });
      }
      return;
    }
    const sd = stairDrag.current;
    if (sd) {
      if (event.buttons === 0) {
        endStairDrag(event);
        return;
      }
      const p = stairPoint(event);
      if (!p) return;
      lastStairPoint.current = p;
      sd.pending = p;
      if (sd.raf === null) {
        sd.raf = requestAnimationFrame(() => {
          const cur = stairDrag.current;
          if (!cur) return;
          cur.raf = null;
          const q = cur.pending;
          cur.pending = null;
          if (q) onStairDragRef.current?.(q, 'move');
        });
      }
      return;
    }
    const d = drag.current;
    if (!d) return;
    // The button was released outside the plan (no pointerup reached us): the drag is over.
    if (event.buttons === 0) {
      endDrag();
      return;
    }
    const dx = event.clientX - d.x, dy = event.clientY - d.y;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      d.moved = true;
      // Capture only once it is a drag, so a plain click still reaches the room under the pointer.
      try { svgRef.current?.setPointerCapture?.(d.pointerId); } catch { /* not capturable */ }
    }
    const rect = svgRef.current?.getBoundingClientRect();
    const unit = rect && rect.width > 0 ? W / rect.width : 1;
    setCamera((c) => clampCamera({ ...c, x: d.camX + dx * unit, y: d.camY + dy * unit }));
  };
  /** Aborts a room gesture: nothing is committed, the caller puts the room back where it was at 'start'. */
  const cancelRoomMove = () => {
    const md = moveDrag.current;
    if (!md) return;
    if (md.raf !== null) cancelAnimationFrame(md.raf);
    moveDrag.current = null;
    setMoveDragging(false);
    try { svgRef.current?.releasePointerCapture?.(md.pointerId); } catch { /* not captured */ }
    onGestureRef.current?.({ phase: 'cancel', spaceId: md.spaceId, point: md.last.point, alt: md.last.alt, pxPerMetre: md.last.ppm, moved: md.moved });
  };
  useEffect(() => { cancelRoomMoveRef.current = cancelRoomMove; });
  // Escape aborts a room drag, wherever the focus is.
  useEffect(() => {
    if (!layout) return;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !moveDrag.current) return;
      event.preventDefault();
      cancelRoomMoveRef.current();
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [layout]);
  const onPointerCancel = (event: PointerEvent<SVGSVGElement>) => {
    const md = moveDrag.current;
    if (md) {
      if (event.pointerId === md.pointerId) cancelRoomMove();
      return;
    }
    endDrag(event);
  };
  const endDrag = (event?: PointerEvent<SVGSVGElement>) => {
    if (moveDrag.current) {
      if (event && event.pointerId !== moveDrag.current.pointerId) return;
      endRoomMove(event);
      return;
    }
    if (stairDrag.current) {
      endStairDrag(event);
      return;
    }
    if (drag.current?.moved) suppressClick.current = true;
    drag.current = null;
  };

  const rooms = plan.rooms.filter((r) => !r.invalid && r.polygon.length >= 3);
  // P3-3f: where two scanned rooms meet, the wall between them is one poche body on the measured inner lines (lighter when the
  // placement is doubtful), solid along the wall with the doors, openings and low windows (open at the plan's cut height) cut out;
  // a stair hall's inferred opening, on the plan of the stair's upper level, is dashed.
  const shared = placement ? placement.shared : sharedWallsOf(home);
  const moving = placement?.moving ?? null;
  const isMoving = (spaceId: string) => moving !== null && (moving.spaceIds ? moving.spaceIds.has(spaceId) : moving.spaceId === spaceId);
  // While a room is dragged the bodies and openings that touch it are hidden: they would stay behind.
  const sharedBodies = (shared?.bodies ?? []).filter((b) => b.levelId === levelId && !isMoving(b.a.spaceId) && !isMoving(b.b.spaceId));
  const inferredOpenings = (shared?.inferred ?? []).filter((o) => {
    if (isMoving(o.spaceId)) return false;
    const connection = home.connections.find((c) => c.id === o.connectionId);
    return !!connection?.spaceBId && home.spaces.find((s) => s.id === connection.spaceBId)?.levelId === levelId;
  });
  const placedCount = rooms.filter((r) => r.placed).length;
  const notPlacedCount = rooms.length - placedCount;
  const label = (placedCount === 1 ? t('homes.plan.labelOne', { level: level?.name ?? '' }) : t('homes.plan.label', { level: level?.name ?? '', count: placedCount }))
    + (notPlacedCount > 0 ? t('homes.plan.labelNotPlaced', { count: notPlacedCount }) : '')
    + (plan.stairs.length > 0 ? t('homes.plan.labelStairs', { count: plan.stairs.length }) : '');
  const angle = Number.isFinite(viewAngle) ? viewAngle : 0;
  const fitBounds = fitExtent ?? (angle === 0 ? plan.extent : viewBoundsOf([...plan.rooms.flatMap((r) => r.polygon), ...plan.stairs.flatMap((st) => st.footprint)], angle));
  const { ppm, project, unproject } = fitBounds ? fit(fitBounds, angle) : { ppm: 1, project: (p: Vec2): Vec2 => p, unproject: null };
  const moveTransform = moving ? moveMatrix(project, moving.from, moving.to) : null;
  /** Wraps the pieces of the moving room in the transform that carries them from where they were drawn to where the pointer is. */
  const carried = (on: boolean, node: ReactNode, key?: string) => (on && moveTransform ? <g key={key} data-testid="home-plan-moving" transform={moveTransform}>{node}</g> : node);
  const fmtArea = (n: number) => new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
  const typeOf = (room: PlanRoom) => (room.roomType ? t(`roomType.${room.roomType}`) : t(`homes.kind.${room.kind}`));
  const entranceOwner = (linkId: string) => {
    const connection = home.connections.find((c) => c.id === linkId);
    return plan.rooms.find((r) => r.spaceId === connection?.spaceAId);
  };
  const crossingLine = (seg: readonly [Vec2, Vec2], key: string) => {
    const a = project(seg[0]), b = project(seg[1]);
    return <line key={key} data-testid="home-plan-crossing" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="stroke-danger-600" strokeWidth={4} strokeLinecap="round" />;
  };
  const changed = camera.scale !== 1 || camera.x !== 0 || camera.y !== 0;
  const btn = 'inline-flex size-9 items-center justify-center rounded-lg border border-ink-200 bg-white text-ink-950 hover:bg-ink-100 aria-disabled:text-ink-300 focus-visible:outline-2 focus-visible:outline-emerald-600';

  return (
    <div className="relative overflow-hidden rounded-xl border border-ink-200 bg-white" onKeyDown={onKeyDown}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label={label}
        aria-describedby={hintId}
        data-testid="home-plan"
        data-plan-surface
        tabIndex={dragStair || placement ? 0 : undefined}
        style={stairDragging || moveDragging ? { cursor: 'grabbing' } : zoneDraw ? { cursor: 'crosshair' } : undefined}
        className="block h-auto w-full touch-none select-none outline-none focus-visible:outline-2 focus-visible:outline-emerald-600"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={onPointerCancel}
        onPointerLeave={(event) => { endDrag(event); onPlanHover?.(null); }}
        onClickCapture={(event) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            event.stopPropagation();
          }
        }}
        onClick={(event) => {
          if (!onPlanPoint || !svgRef.current) return;
          const point = planPointFromClient(svgRef.current.getBoundingClientRect(), [event.clientX, event.clientY], camera, unproject);
          if (point) onPlanPoint(point);
        }}
      >
        <g data-testid="home-plan-camera" transform={cameraTransform(camera)}>
          {placement?.ghost.map((polygon, i) => (
            <polygon key={`ghost${i}`} data-testid="home-plan-ghost" points={points(polygon, project)} strokeLinejoin="round" strokeWidth={1.5} strokeDasharray="3 4" className="pointer-events-none fill-none stroke-ink-500/40" aria-hidden />
          ))}
          {sharedBodies.flatMap((body) => sharedBodySpans(body).map((quad, i) => (
            <polygon
              key={`${body.id}#${i}`}
              data-testid="home-plan-shared-wall"
              data-low={body.confidence === 'low' || undefined}
              points={points(quad, project)}
              strokeWidth={0}
              data-active={body.id === placement?.activeBodyId || undefined}
              className={cn('pointer-events-none', body.id === placement?.activeBodyId ? 'fill-copper-600' : body.confidence === 'low' ? 'fill-ink-950/35' : 'fill-ink-950')}
              aria-hidden
            />
          )))}
          {rooms.map((room) => {
            const selected = room.spaceId === selectedSpaceId || (placement?.highlightIds?.has(room.spaceId) ?? false);
            const activate = () => onSelect?.(room.spaceId);
            const isMovingRoom = isMoving(room.spaceId) && moveTransform !== null;
            // The label of the moving room stays upright and follows the room: its polygon, label point and zones are moved by the same pose change.
            const shown: PlanRoom = isMovingRoom ? moveRoomPose(moving!.from, moving!.to, room) : room;
            return (
              <g
                key={room.spaceId}
                role="button"
                tabIndex={0}
                data-space-id={room.spaceId}
                data-testid={`home-plan-room-${room.spaceId}`}
                aria-label={t('homes.roomLabel', { name: room.name, type: typeOf(room), area: t('homes.area', { area: fmtArea(room.area) }) })}
                aria-pressed={selected}
                className="group cursor-pointer outline-none"
                onClick={activate}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    if (event.key === ' ') event.preventDefault();
                    activate();
                  }
                }}
              >
                {carried(isMovingRoom, (
                  <polygon
                    points={points(room.polygon, project)}
                    strokeLinejoin="round"
                    strokeWidth={selected || room.overlaps ? 3.5 : 2.5}
                    strokeDasharray={room.placed ? undefined : DASH}
                    className={cn(
                      selected ? 'fill-copper-100' : cn(roomFill(room), 'group-hover:fill-emerald-400/40'),
                      selected ? 'stroke-copper-600' : room.overlaps ? 'stroke-warning-600' : 'stroke-ink-700 group-hover:stroke-emerald-600',
                      'group-focus-visible:stroke-emerald-600 group-focus-visible:[stroke-width:4.5px]',
                    )}
                  />
                ))}
                {carried(isMovingRoom, (room.zones ?? []).map((zone) => (
                  <polygon
                    key={zone.id}
                    data-testid={`home-plan-zone-${zone.id}`}
                    points={points(zone.polygon, project)}
                    strokeLinejoin="round"
                    strokeWidth={1.5}
                    strokeDasharray="5 4"
                    className={cn('pointer-events-none stroke-ink-500', zoneTint(room, zone))}
                    aria-hidden
                  />
                )), `${room.spaceId}-zones`)}
                {(shown.zones ?? []).map((zone) => (
                  <ZoneLabel key={zone.id} zone={zone} project={project} area={t('homes.area', { area: fmtArea(zone.area) })} />
                ))}
                <RoomLabel room={shown} project={project} tag={!room.placed} area={t('homes.area', { area: fmtArea(room.area) })} notPlaced={t('homes.plan.notPlaced')} manual={placement && placement.manualIds.has(room.spaceId) ? placement.manualText : null} />
              </g>
            );
          })}
          {(plan.voids ?? []).map((v) => {
            const [vx, vy] = project(v.labelPoint);
            return (
              <g key={v.id} className="pointer-events-none" aria-hidden>
                <polygon data-testid={`home-plan-void-${v.id}`} points={points(v.polygon, project)} strokeLinejoin="round" strokeWidth={1.5} className="fill-white/80 stroke-ink-700" />
                <text data-testid={`home-plan-void-label-${v.id}`} x={vx} y={vy} textAnchor="middle" dominantBaseline="central" fontSize={FONT - 1} className="select-none fill-ink-950">{t('homes.plan.void')}</text>
              </g>
            );
          })}
          {plan.stairs.map((stair) => carried(
            !!moving && moving.stairIds.includes(stair.connectionId),
            <StairMarks key={stair.connectionId} stair={stair} project={project} text={t(stair.role === 'up' ? 'homes.plan.stairUp' : 'homes.plan.stairDown')} />,
            stair.connectionId,
          ))}
          {dragStair && (
            <polygon
              data-testid={`home-plan-stair-drag-${dragStair.connectionId}`}
              points={points(dragStair.footprint, project)}
              fill="transparent"
              stroke="transparent"
              strokeWidth={STAIR_HIT_MARGIN * 2}
              strokeLinejoin="round"
              pointerEvents="all"
              style={{ cursor: stairDragging ? 'grabbing' : 'grab' }}
              aria-hidden
            />
          )}
          {plan.walls.map((wall) => {
            const a = project(wall.a), b = project(wall.b);
            return carried(
              isMoving(wall.spaceId),
              <line
                key={`${wall.spaceId}-${wall.structureId}`}
                x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]}
                className="pointer-events-none stroke-ink-950"
                strokeOpacity={wall.hanging ? 0.5 : 1}
                strokeWidth={Math.max(3, wall.thickness * ppm)}
                strokeDasharray={wall.hanging ? DASH : undefined}
                aria-hidden
              />,
              `${wall.spaceId}-${wall.structureId}`,
            );
          })}
          <g className="pointer-events-none">
            {inferredOpenings.map((o) => {
              const a = project(o.line[0]), b = project(o.line[1]);
              return (
                <g key={o.connectionId} data-testid={`home-plan-inferred-opening-${o.connectionId}`} aria-hidden>
                  <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="stroke-white" strokeWidth={6} />
                  <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="stroke-ink-950" strokeWidth={2} strokeDasharray="5 4" />
                </g>
              );
            })}
            {plan.doors.map((door) => carried(isMoving(door.spaceId), <DoorMarks key={`${door.spaceId}-${door.openingId}`} door={door} project={project} />, `${door.spaceId}-${door.openingId}`))}
            {plan.links.map((link) => {
              if (moving) {
                const connection = home.connections.find((c) => c.id === link.id);
                if (connection && (isMoving(connection.spaceAId) || connection.spaceBId === moving.spaceId)) return null;
              }
              if (link.kind === 'link') {
                const a = project(link.a), b = project(link.b);
                return <circle key={link.id} cx={(a[0] + b[0]) / 2} cy={(a[1] + b[1]) / 2} r={4.5} className="fill-emerald-600 stroke-white" strokeWidth={1.2} aria-hidden />;
              }
              const tip = project(link.point);
              const owner = entranceOwner(link.id);
              const from = owner?.labelPoint ? project(owner.labelPoint) : ([tip[0], tip[1] + 1] as Vec2);
              const length = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1;
              const dir: Vec2 = [(tip[0] - from[0]) / length, (tip[1] - from[1]) / length];
              const base: Vec2 = [tip[0] + dir[0] * 18, tip[1] + dir[1] * 18];
              const head = [
                [tip[0] + dir[0] * 8, tip[1] + dir[1] * 8],
                [base[0] - dir[1] * 6, base[1] + dir[0] * 6],
                [base[0] + dir[1] * 6, base[1] - dir[0] * 6],
              ];
              return (
                <g key={link.id} data-testid={`home-plan-entrance-${link.id}`} aria-hidden>
                  <line x1={tip[0]} y1={tip[1]} x2={tip[0] + dir[0] * 8} y2={tip[1] + dir[1] * 8} className="stroke-emerald-600" strokeWidth={2.5} />
                  <polygon points={head.map((p) => p.join(',')).join(' ')} className="fill-emerald-600" />
                </g>
              );
            })}
          </g>
          {placement && (
            <g className="pointer-events-none" aria-hidden>
              {placement.crossings.map((seg, i) => crossingLine(seg, `x${i}`))}
              {placement.movingCrossings && placement.movingCrossings.segments.length > 0 && (
                <g data-testid="home-plan-moving-crossings" transform={moving ? moveMatrix(project, placement.movingCrossings.from, moving.to) : undefined}>
                  {placement.movingCrossings.segments.map((seg, i) => crossingLine(seg, `m${i}`))}
                </g>
              )}
              {placement.snapLines.map((line, i) => {
                const a = project(line.a), b = project(line.b);
                return <line key={`s${i}`} data-testid={`home-plan-snap-${line.kind}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="stroke-emerald-500" strokeWidth={2} strokeDasharray="6 4" />;
              })}
              {placement.doorChips.map((chip) => {
                const [cx, cy] = project(chip.at);
                const width = chip.text.length * 6.4 + 12;
                return (
                  <g key={chip.connectionId} data-testid={`home-plan-door-chip-${chip.connectionId}`} data-matched={chip.matched || undefined}>
                    <rect x={cx - width / 2} y={cy - 22} width={width} height={18} rx={9} className={chip.matched ? 'fill-emerald-600' : 'fill-warning-600'} />
                    <text x={cx} y={cy - 13} textAnchor="middle" dominantBaseline="central" fontSize={11} className="fill-white">{chip.text}</text>
                  </g>
                );
              })}
            </g>
          )}
          {placement?.doorPick && plan.doors.filter(placement.doorPick.eligible).map((d) => {
            const a = project(d.a), b = project(d.b);
            const picked = placement.doorPick!.picked?.spaceId === d.spaceId && placement.doorPick!.picked.openingId === d.openingId;
            const pick = () => placement.doorPick!.onPick(d.spaceId, d.openingId);
            return (
              <g
                key={`pick-${d.spaceId}-${d.openingId}`}
                role="button"
                tabIndex={0}
                data-testid={`placement-door-pick-${d.spaceId}-${d.openingId}`}
                aria-label={t('homes.placement.block.doorPickLabel', { room: plan.rooms.find((r) => r.spaceId === d.spaceId)?.name ?? '' })}
                aria-pressed={picked}
                className="group cursor-pointer outline-none"
                onClick={pick}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    pick();
                  }
                }}
              >
                <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="transparent" strokeWidth={18} strokeLinecap="round" pointerEvents="stroke" />
                <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} strokeWidth={picked ? 6 : 4} strokeLinecap="round" className={cn(picked ? 'stroke-copper-600' : 'stroke-emerald-500', 'group-focus-visible:stroke-copper-600 group-focus-visible:[stroke-width:8px]')} />
              </g>
            );
          })}
          {zoneDraw && <ZoneDrawMarks draw={zoneDraw} project={project} />}
        </g>
        {!plan.extent && (
          <text x={W / 2} y={H / 2} textAnchor="middle" className="fill-ink-500" fontSize={16}>{t('homes.plan.empty')}</text>
        )}
      </svg>
      {placement?.readout && (
        <p data-testid="home-plan-readout" className="pointer-events-none absolute left-2 top-2 rounded-lg bg-ink-950/80 px-2 py-1 text-xs font-medium text-white">{placement.readout}</p>
      )}
      <div className="absolute right-2 top-2 flex gap-1">
        <button type="button" className={btn} aria-label={t('homes.plan.zoomIn')} aria-disabled={camera.scale >= MAX_ZOOM || undefined} onClick={() => camera.scale < MAX_ZOOM && zoomBy(STEP)}><Plus className="size-4" aria-hidden /></button>
        <button type="button" className={btn} aria-label={t('homes.plan.zoomOut')} aria-disabled={camera.scale <= MIN_ZOOM || undefined} onClick={() => camera.scale > MIN_ZOOM && zoomBy(1 / STEP)}><Minus className="size-4" aria-hidden /></button>
        <button type="button" className={cn(btn, 'w-auto gap-1 px-2 text-xs font-semibold')} aria-disabled={!changed || undefined} onClick={() => changed && reset()}><RotateCcw className="size-3.5" aria-hidden />{t('homes.plan.reset')}</button>
      </div>
      <div className="px-2 py-1 text-xs text-ink-700" tabIndex={0}><p>{t('homes.plan.stairProjectionLegend')}</p><p>{t('homes.plan.stairWellLegend')}</p></div>
      <p id={hintId} className="sr-only">{t('homes.plan.hint')}</p>
    </div>
  );
}
