/**
 * CV3-09 §4.8 — `STORAGE_FRONT_BLOCKED` (WARNING): a hinged door leaf (a corner's leaves and a top box's included) or an
 * external drawer of a storage run member cannot open, because its swing rectangle (leaf width x leaf width in front of the
 * leaf; drawer width x 0.45 m) overlaps a wall, a structure, an opening frame or a FLOOR item taller than 0.15 m that is not a
 * member of the same run. Sliding panels never raise it.
 *
 * Computed from static geometry only: the member's derived pose and its motion groups (`storageMotion`, read from the Part
 * list). The editor's open state is view-only (§7.4 I1) and is never an input here, so a design validates the same open or closed.
 */
import { footprintCorners, footprintInsidePolygon, convexPolygonsOverlap, openingCollisionVolumes, placedItemRotationY } from '../geometry';
import { carcassLayout, type CarcassLayout } from '../carcass/parts';
import { moduleCarcassPlan } from '../carcass/plan';
import { PART_LENGTH_AXIS, PART_WIDTH_AXIS, type Part, type PartAxis } from '../carcass/partFormat';
import { itemDims } from '../itemDims';
import { ensureCounterClockwise, wallsOf } from '../polygon';
import type { RunMember, RunsLayout } from '../runs/types';
import { structureCorners } from '../structures';
import type { TemplateCatalog } from '../templateCatalog';
import type { PlacementIssue, ProductDims } from '../validation';
import type { RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { storageMotion, type MotionGroup } from './motion';

/** An external drawer needs this much room in front of its front (§4.8). */
export const DRAWER_CLEAR = 0.45;
/** A FLOOR item lower than this does not block a front (a rug, a mat). */
export const FRONT_BLOCK_MIN_HEIGHT = 0.15;
/** The swing rectangle is shrunk by this much on every side: touching a wall or a neighbour is not overlapping it. */
const SWING_SHRINK = 1e-3;

const U = 10_000;

export interface FrontSwing {
  memberId: string;
  /** The motion group (`door-b1-1`, `top-b2-1`, `drawer-b1z1-2`) and the zone it uncovers (the first one; `top` for the top box). */
  group: string;
  zone: string;
  kind: 'HINGE' | 'PULL';
  /** The world plan rectangle (convex) and the height band it matters over. */
  quad: Vec2[];
  y: [number, number];
}

type Room = Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'openings' | 'structures'>>;

const extentOf = (p: Part): [number, number][] => {
  const ext: Record<PartAxis, number> = { x: 0, y: 0, z: 0 };
  ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  ext[p.thicknessAxis] = p.sizeMm[2];
  return (['x', 'y', 'z'] as const).map((a, i) => [p.positionMm[i]! - ext[a] / 2, p.positionMm[i]! + ext[a] / 2]);
};

/** The module-local boxes (metres) of the swing rectangles of one module: hinged leaves and external drawers, from its Part list. */
export function frontBoxes(layout: Pick<CarcassLayout, 'parts'>, groups: readonly MotionGroup[]): { group: MotionGroup; kind: 'HINGE' | 'PULL'; x: [number, number]; z: [number, number]; y: [number, number] }[] {
  const out: ReturnType<typeof frontBoxes> = [];
  // A drawer behind a door (or a sliding panel) is reached through that front: the door's own rectangle covers it, a panel never raises it.
  const behindDoor = new Set(groups.filter((g) => g.kind !== 'PULL').flatMap((g) => g.zones));
  for (const group of groups) {
    if (group.kind === 'SLIDE') continue;
    if (group.kind === 'PULL' && group.zones.some((z) => behindDoor.has(z))) continue;
    // The visible, non-hardware parts of the group: the leaf (frame, panel, glass) or the drawer front; handles stand proud and the drawer box is hidden.
    const parts = layout.parts.filter((p) => group.partKeys.includes(p.key) && p.visible && p.role !== 'HANDLE');
    if (!parts.length) continue;
    const ext = parts.map(extentOf);
    const x: [number, number] = [Math.min(...ext.map((e) => e[0]![0])), Math.max(...ext.map((e) => e[0]![1]))];
    const y: [number, number] = [Math.min(...ext.map((e) => e[1]![0])), Math.max(...ext.map((e) => e[1]![1]))];
    const z: [number, number] = [Math.min(...ext.map((e) => e[2]![0])), Math.max(...ext.map((e) => e[2]![1]))];
    const xPlane = parts.find((p) => p.role === 'DOOR')?.thicknessAxis === 'x';
    // A leaf on an X plane (the second leg of a corner) faces +X; any other front faces +Z. The rectangle: leaf width x leaf width,
    // or drawer width x 0.45 m, in front of the face.
    const width = group.kind === 'PULL' ? DRAWER_CLEAR * U : xPlane ? z[1] - z[0] : x[1] - x[0];
    const swing = (xPlane ? { x: [x[1], x[1] + (group.kind === 'PULL' ? width : z[1] - z[0])] as [number, number], z } : { x, z: [z[1], z[1] + width] as [number, number] });
    out.push({
      group, kind: group.kind === 'PULL' ? 'PULL' : 'HINGE',
      x: [swing.x[0] / U, swing.x[1] / U], z: [swing.z[0] / U, swing.z[1] / U], y: [y[0] / U, y[1] / U],
    });
  }
  return out;
}

/** The swing rectangles of a placed member (its derived pose), or none for a member without a buildable storage config. */
export function storageFrontSwings(member: RunMember, templates: TemplateCatalog): FrontSwing[] {
  const pose = member.pose ?? undefined;
  const config = member.item.config;
  if (!member.derived || !pose || !config) return [];
  const plan = moduleCarcassPlan(templates.get(member.item.productId), member.item.productId, config);
  if (!plan) return [];
  const layout = carcassLayout({ ...plan.input, inRun: true });
  if (layout.issues.length) return [];
  const c = Math.cos(pose.rotationY);
  const s = Math.sin(pose.rotationY);
  const world = (x: number, z: number): Vec2 => [pose.position.x + x * c + z * s, pose.position.z - x * s + z * c];
  return frontBoxes(layout, storageMotion(layout, plan.input.interior)).map(({ group, kind, x, z, y }) => ({
    memberId: member.item.id,
    group: group.key,
    zone: group.zones[0] ?? 'top',
    kind,
    quad: [world(x[0] + SWING_SHRINK, z[0] + SWING_SHRINK), world(x[1] - SWING_SHRINK, z[0] + SWING_SHRINK), world(x[1] - SWING_SHRINK, z[1] - SWING_SHRINK), world(x[0] + SWING_SHRINK, z[1] - SWING_SHRINK)],
    y: [pose.position.y + y[0], pose.position.y + y[1]],
  }));
}

const bandsMeet = (a: [number, number], b0: number, b1: number) => Math.min(a[1], b1) - Math.max(a[0], b0) > 1e-6;

/**
 * §4.8: one WARNING per hinged leaf or external drawer of a storage run member whose swing rectangle meets a wall (it leaves the
 * room), a structure, an opening frame or a FLOOR item taller than 0.15 m outside the run. `details: { runId, zone }`.
 */
export function storageFrontIssues(
  room: Room,
  scene: Pick<SceneDocument, 'items'>,
  layout: RunsLayout,
  templates: TemplateCatalog | null | undefined,
  dims: ReadonlyMap<string, ProductDims> | null | undefined,
): PlacementIssue[] {
  if (!templates) return [];
  const storageRuns = [...layout.runs.values()].filter((l) => l.lineKind === 'STORAGE' && l.members.length);
  if (!storageRuns.length) return [];
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  const structures = (room.structures ?? []).map((x) => structureCorners(x));
  const frames: { poly: Vec2[]; y0: number; y1: number }[] = [];
  for (const o of room.openings ?? []) {
    const wall = walls[o.wallIndex];
    if (wall) for (const v of openingCollisionVolumes(wall, o)) frames.push({ poly: v.corners, y0: v.vMin, y1: v.vMax });
  }
  // The FLOOR items that can stand in front of a module: members of runs (their derived boxes) and free items (by their dims).
  const boxes: { runId?: string; id: string; poly: Vec2[]; top: number; bottom: number }[] = [];
  const memberIds = new Set<string>();
  for (const l of layout.runs.values())
    for (const m of l.members) {
      memberIds.add(m.item.id);
      const at = m.pose ?? { position: m.item.position, rotationY: m.item.rotationY };
      boxes.push({
        runId: l.run.id, id: m.item.id, top: at.position.y + m.height, bottom: at.position.y,
        poly: footprintCorners({ cx: at.position.x, cz: at.position.z, width: m.width, depth: m.depth, rotationY: at.rotationY }),
      });
    }
  if (dims)
    for (const item of scene.items) {
      if (memberIds.has(item.id) || item.runId !== undefined || item.slot !== undefined || item.anchor !== 'FLOOR') continue;
      const d = itemDims(item, dims);
      if (!d) continue;
      boxes.push({
        id: item.id, top: item.position.y + d.height, bottom: item.position.y,
        poly: footprintCorners({ cx: item.position.x, cz: item.position.z, width: d.width, depth: d.depth, rotationY: placedItemRotationY(item, polygon) }),
      });
    }

  const issues: PlacementIssue[] = [];
  for (const l of storageRuns)
    for (const m of l.members)
      for (const swing of storageFrontSwings(m, templates)) {
        const blocked =
          !footprintInsidePolygon(swing.quad, polygon) ||
          structures.some((poly) => convexPolygonsOverlap(swing.quad, poly, 1e-6)) ||
          frames.some((f) => bandsMeet(swing.y, f.y0, f.y1) && convexPolygonsOverlap(swing.quad, f.poly, 1e-6)) ||
          boxes.some(
            (b) => b.runId !== l.run.id && b.top - b.bottom > FRONT_BLOCK_MIN_HEIGHT && bandsMeet(swing.y, b.bottom, b.top) && convexPolygonsOverlap(swing.quad, b.poly, 1e-6),
          );
        if (blocked)
          issues.push({
            code: 'STORAGE_FRONT_BLOCKED', severity: 'WARNING', itemIds: [m.item.id], message: 'A door or drawer of this storage module cannot open here.',
            details: { runId: l.run.id, zone: swing.zone, group: swing.group },
          });
      }
  return issues;
}
