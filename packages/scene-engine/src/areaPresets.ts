import { type CeilingArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { validateAreaGroups } from './areaGroups';
import { validateCeilingAreas, type CeilingAreaIssue } from './ceilingAreas';
import { SLAB_MIN_WALL_GAP } from './frameProfile';
import { distancePointToSegment, footprintInsidePolygon } from './geometry';
import { offsetPolygonPerEdge } from './offset';
import { signedArea } from './polygon';

/**
 * LV-8d (8d-2, spec §5 + §10.15-10.16): area presets are GENERATORS. `generatePreset` turns a preset kind and its parameters into
 * ordinary dropped-ceiling areas that carry `groupId` and `preset { kind, params }` (display-only, the existing storage and caps).
 * Nothing is stored here: the caller (the web list editor) puts the areas into its draft, the server validates them like any other
 * area. Pure, never throws; a refusal is a typed reason and adds nothing.
 *
 * - `PELMET` (perde kovanı): `{ wallId, depth = 0.18, drop = 0.20, from?, to? }`, one polygon strip along the INNER face of the wall
 *   named by `wallId` (`room.walls[].id`), `depth` metres into the room; full wall length by default, else the part from `from` to `to`
 *   metres along the wall (wall start to wall end). A full-length strip follows the adjacent walls at the corners (whatever their angle);
 *   a part strip has square ends. Refused when the room has no wall ids or the id is unknown.
 * - `ISLAND` (ada): `{ anchor: [x, z], width, depth, drop = 0.15 }`, one rectangle centred on `anchor`.
 *
 * - `CLOUD` (LV-8d-3, asılı bulut panel): `{ anchor: [x, z], width, depth, drop = 0.30, thickness = 0.05, shape = 'RECT' | 'ROUND' }`, one thin
 *   slab area (an area with `thickness`: air above and around it) centred on `anchor`; `ROUND` is a 32-gon inscribed in the width x depth
 *   ellipse. It must keep `SLAB_MIN_WALL_GAP` (0.10 m) from every wall (`CLOUD_AT_WALL`: that is what makes it a cloud, not an island);
 *   the slab rules of the validator (`CEILING_SLAB_INVALID`: range, overlap with another area or the frame) refuse the rest.
 *
 * The preset params are stored as given (defaults filled in): `wallId` and the numbers carry no coordinates, `anchor` is the one point
 * a preset may hold and moves with the area when the room is re-anchored (`rooms.service` `shiftArea`); PELMET's `from`/`to` are
 * distances along the wall and never shift.
 */
export type PresetKind = 'PELMET' | 'ISLAND' | 'CLOUD';
/** The kinds the list editor offers (CLOUD joins with the web part, 8d-3b); `generatePreset` accepts `CLOUD` already. */
export const PRESET_KINDS: readonly PresetKind[] = ['PELMET', 'ISLAND'];
export const PELMET_DEFAULTS = Object.freeze({ depth: 0.18, drop: 0.2 });
export const ISLAND_DEFAULTS = Object.freeze({ drop: 0.15 });
export const CLOUD_DEFAULTS = Object.freeze({ drop: 0.3, thickness: 0.05, shape: 'RECT' as 'RECT' | 'ROUND' });
/** LV-8d-3: a ROUND cloud is this many corners (divisible by 4, so the bounding box is exactly width x depth). */
export const CLOUD_ROUND_SEGMENTS = 32;

export type PresetRefusalReason =
  | 'PRESET_KIND_UNKNOWN'
  | 'PRESET_PARAMS_INVALID'
  | 'PELMET_NO_WALL_IDS'
  | 'PELMET_WALL_UNKNOWN'
  | 'PELMET_RANGE'
  | 'CLOUD_AT_WALL'
  | 'PRESET_AREA_INVALID';

export type PresetResult =
  | { ok: true; areas: CeilingArea[]; groupId: string; preset: { kind: PresetKind; params: Record<string, unknown> } }
  | { ok: false; reason: PresetRefusalReason; message: string; issues?: CeilingAreaIssue[] };

export type PresetRoom = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'raisedAreas'> &
  Partial<Pick<RoomDocument, 'ceilingFrame' | 'walls'>>;

export interface PresetOptions {
  /** The group the areas join; default: `kind-n` (lower case), the first one no ceiling area uses. A regenerate passes the group's id. */
  groupId?: string;
  /** Regenerate: the existing members of `groupId` are replaced (left out of the room before validating). */
  replace?: boolean;
}

const refuse = (reason: PresetRefusalReason, message: string, issues?: CeilingAreaIssue[]): PresetResult => ({ ok: false, reason, message, ...(issues ? { issues } : {}) });
const mm = (n: number) => Math.round(n * 1000) / 1000;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
const isVec2 = (v: unknown): v is Vec2 => Array.isArray(v) && v.length === 2 && v.every(finite);

/**
 * The default group id: `pelmet-1`, `island-2`, ... the first one where neither the id nor a member id (`<id>-m<n>`) is used by any
 * area, as its own id or as its group (a detached member keeps its id, so `pelmet-1-m0` can outlive its group).
 */
function freeGroupId(kind: PresetKind, areas: readonly { id: string; groupId?: string }[]): string {
  for (let n = 1; ; n++) {
    const id = `${kind.toLowerCase()}-${n}`;
    const prefix = `${id}-m`;
    if (!areas.some((a) => a.groupId === id || a.id === id || a.id.startsWith(prefix))) return id;
  }
}

/** The strip of the wall `i` of `polygon`: ends follow the adjacent walls when the corners allow it, else square ends. */
function pelmetStrip(polygon: readonly Vec2[], i: number, depth: number, from: number | null, to: number | null): Vec2[] | null {
  const n = polygon.length;
  // Work on a counter-clockwise copy (the interior is then on the left of every edge); `k` is the same wall there.
  const ccw = signedArea(polygon) >= 0;
  const poly = ccw ? [...polygon] : [...polygon].reverse();
  const k = ccw ? i : (n - 2 - i + 2 * n) % n;
  const a = poly[k]!;
  const b = poly[(k + 1) % n]!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(length > 1e-9)) return null;
  const d: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const inward: Vec2 = [-d[1], d[0]];
  const along = (t: number): Vec2 => [a[0] + d[0] * t, a[1] + d[1] * t];
  const pushed = (p: Vec2, dist: number): Vec2 => [p[0] + inward[0] * dist, p[1] + inward[1] * dist];
  if (from === null && to === null) {
    const distances = poly.map((_, m) => (m === k ? depth : 0));
    const inset = offsetPolygonPerEdge(poly, distances);
    if (inset.ok) return [a, b, inset.polygon[(k + 1) % n]!, inset.polygon[k]!];
  }
  // `from` / `to` are measured along the wall as stored (start to end); on a clockwise outline the counter-clockwise copy runs the
  // other way, so the range is mirrored.
  let t0 = from ?? 0;
  let t1 = to ?? length;
  if (!ccw) [t0, t1] = [length - t1, length - t0];
  return [along(t0), along(t1), pushed(along(t1), depth), pushed(along(t0), depth)];
}

/** The smallest distance from an outline to the room's walls, measured both ways (the outline lies inside the room). */
function distanceToWalls(outline: readonly Vec2[], room: readonly Vec2[]): number {
  let best = Infinity;
  for (const [p, q] of [[outline, room], [room, outline]] as const)
    for (const pt of p) for (let i = 0; i < q.length; i++) best = Math.min(best, distancePointToSegment(pt, q[i]!, q[(i + 1) % q.length]!));
  return best;
}

function toArea(polygon: readonly Vec2[], id: string, elevation: number, groupId: string): CeilingArea {
  // Counter-clockwise, millimetres, with the bounding rectangle the schema wants.
  const outline = signedArea(polygon) >= 0 ? [...polygon] : [...polygon].reverse();
  const pts = outline.map(([x, z]) => [mm(x), mm(z)] as Vec2);
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return {
    id,
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: mm(Math.max(...xs) - Math.min(...xs)),
    depth: mm(Math.max(...zs) - Math.min(...zs)),
    elevation,
    polygon: pts,
    groupId,
  };
}

export function generatePreset(kind: string, params: Record<string, unknown>, room: PresetRoom, options: PresetOptions = {}): PresetResult {
  if (kind !== 'PELMET' && kind !== 'ISLAND' && kind !== 'CLOUD') return refuse('PRESET_KIND_UNKNOWN', `Unknown preset kind ${String(kind).slice(0, 24)}.`);
  const p = params && typeof params === 'object' ? params : {};
  const others = options.replace && options.groupId !== undefined ? room.ceilingAreas.filter((a) => a.groupId !== options.groupId) : room.ceilingAreas;
  const groupId = options.groupId ?? freeGroupId(kind, room.ceilingAreas);
  const id = `${groupId}-m0`;
  let area: CeilingArea;
  let stored: Record<string, unknown>;
  if (kind === 'PELMET') {
    const depth = p.depth === undefined ? PELMET_DEFAULTS.depth : p.depth;
    const drop = p.drop === undefined ? PELMET_DEFAULTS.drop : p.drop;
    // The room's own state first: without wall ids no parameter can be right.
    if (!room.walls?.length || room.walls.length !== room.floorPolygon.length) return refuse('PELMET_NO_WALL_IDS', 'This room has no wall ids yet, so a pelmet cannot name its wall.');
    if (typeof p.wallId !== 'string' || !p.wallId || !positive(depth) || !positive(drop)) return refuse('PRESET_PARAMS_INVALID', 'A pelmet needs a wall, a depth and a drop above zero.');
    for (const key of ['from', 'to'] as const) if (p[key] !== undefined && !finite(p[key])) return refuse('PRESET_PARAMS_INVALID', `The pelmet ${key} must be a distance in metres.`);
    const index = room.walls.findIndex((w) => w.id === p.wallId);
    if (index < 0) return refuse('PELMET_WALL_UNKNOWN', 'The wall of the pelmet is not part of this room.');
    const a = room.floorPolygon[index]!;
    const b = room.floorPolygon[(index + 1) % room.floorPolygon.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const from = p.from === undefined ? null : (p.from as number);
    const to = p.to === undefined ? null : (p.to as number);
    if ((from !== null && (from < 0 || from >= length)) || (to !== null && (to <= 0 || to > length + 1e-9)) || (from !== null && to !== null && to - from <= 0)) {
      return refuse('PELMET_RANGE', 'The pelmet must lie on the wall: 0 <= from < to <= the wall length.');
    }
    const strip = pelmetStrip(room.floorPolygon, index, depth, from, to);
    if (!strip) return refuse('PELMET_RANGE', 'The wall of the pelmet has no length.');
    stored = { wallId: p.wallId, depth, drop, ...(from !== null ? { from } : {}), ...(to !== null ? { to } : {}) };
    area = toArea(strip, id, drop, groupId);
  } else if (kind === 'CLOUD') {
    const drop = p.drop === undefined ? CLOUD_DEFAULTS.drop : p.drop;
    const thickness = p.thickness === undefined ? CLOUD_DEFAULTS.thickness : p.thickness;
    const shape = p.shape === undefined ? CLOUD_DEFAULTS.shape : p.shape;
    if (!isVec2(p.anchor) || !positive(p.width) || !positive(p.depth) || !positive(drop) || !positive(thickness) || (shape !== 'RECT' && shape !== 'ROUND')) {
      return refuse('PRESET_PARAMS_INVALID', 'A cloud needs a centre point, a width, a depth, a drop and a thickness above zero, and a shape of RECT or ROUND.');
    }
    const [ax, az] = p.anchor;
    stored = { anchor: [ax, az], width: p.width, depth: p.depth, drop, thickness, shape };
    if (shape === 'ROUND') {
      const [w, d] = [p.width as number, p.depth as number];
      const ring: Vec2[] = Array.from({ length: CLOUD_ROUND_SEGMENTS }, (_, i) => {
        const a = (2 * Math.PI * i) / CLOUD_ROUND_SEGMENTS;
        return [ax + (w / 2) * Math.cos(a), az + (d / 2) * Math.sin(a)] as Vec2;
      });
      area = { ...toArea(ring, id, drop, groupId), thickness };
    } else {
      area = { id, x: mm(ax - p.width / 2), z: mm(az - p.depth / 2), width: mm(p.width), depth: mm(p.depth), elevation: drop, thickness, groupId };
    }
    // The wall gap first, with its own reason (an outline that leaves the room is the validator's `CEILING_AREA_OUTSIDE`).
    const outline = area.polygon ?? ([[area.x, area.z], [area.x + area.width, area.z], [area.x + area.width, area.z + area.depth], [area.x, area.z + area.depth]] as Vec2[]);
    if (footprintInsidePolygon(outline, room.floorPolygon) && distanceToWalls(outline, room.floorPolygon) < SLAB_MIN_WALL_GAP - 1e-9) {
      return refuse('CLOUD_AT_WALL', 'A cloud must keep at least 10 cm from every wall; move it into the room.');
    }
  } else {
    const drop = p.drop === undefined ? ISLAND_DEFAULTS.drop : p.drop;
    if (!isVec2(p.anchor) || !positive(p.width) || !positive(p.depth) || !positive(drop)) return refuse('PRESET_PARAMS_INVALID', 'An island needs a centre point, a width, a depth and a drop above zero.');
    const [ax, az] = p.anchor;
    const x = mm(ax - p.width / 2);
    const z = mm(az - p.depth / 2);
    stored = { anchor: [ax, az], width: p.width, depth: p.depth, drop };
    area = { id, x, z, width: mm(p.width), depth: mm(p.depth), elevation: drop, groupId };
  }
  const preset = { kind, params: stored };
  area = { ...area, preset };
  const next = [...others, area];
  // Only what the new area brings counts, for the group rules as for the ceiling rules: a bad group elsewhere does not block a preset.
  const groupKey = (i: { code: string; areaId: string; message: string }) => `${i.code}|${i.areaId}|${i.message}`;
  const groupsBefore = new Set(validateAreaGroups(others).map(groupKey));
  const groupIssues = validateAreaGroups(next).filter((i) => !groupsBefore.has(groupKey(i)));
  if (groupIssues.length > 0) return refuse('PRESET_AREA_INVALID', groupIssues[0]!.message);
  // Only what the new area brings counts: an issue the room already had (without it) is not the preset's fault.
  const base = { floorPolygon: room.floorPolygon, ceilingHeight: room.ceilingHeight, raisedAreas: room.raisedAreas, ...(room.ceilingFrame ? { ceilingFrame: room.ceilingFrame } : {}) };
  const key = (i: CeilingAreaIssue) => `${i.code}|${i.areaId ?? ''}|${i.otherAreaId ?? ''}`;
  const before = new Set(validateCeilingAreas({ ...base, ceilingAreas: others }).map(key));
  const issues = validateCeilingAreas({ ...base, ceilingAreas: next }).filter((i) => !before.has(key(i)));
  if (issues.length > 0) return refuse('PRESET_AREA_INVALID', issues[0]!.message, issues);
  return { ok: true, areas: [area], groupId, preset: preset as { kind: PresetKind; params: Record<string, unknown> } };
}
