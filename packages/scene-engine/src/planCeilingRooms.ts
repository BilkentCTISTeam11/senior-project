import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { ceilingRegions, type CeilingRegion } from './ceilingRegions';
import { effectiveRoom, type DesignRoom } from './effectiveRoom';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { intersectMulti } from './offsetRing';
import { hasPlanPolygon } from './planCommon';
import { roomStairView } from './roomStairView';
import { isHangingWall, structureBottom, structureCorners } from './structures';

/**
 * PRO-V2-11 §2: the answer of `GET /homes/:id/plan-rooms` and `GET /home-designs/:id/plan-rooms`, and the home it makes: the placement, the
 * levels, the connections and the names come from the home, everything else about a placed room from the answer. Pure.
 */
export const CEILING_PLAN_FORMAT = 'home-plan-rooms@1';

/** An item on the ceiling, with its size in metres. */
export type CeilingPlanItem = PlacedItem & { w: number; d: number; h: number };
export interface CeilingPlanProduct {
  productId: string;
  fixtureType: string;
  /** null for an off-platform product. */
  categorySlug: string | null;
}
export interface CeilingPlanRoom {
  spaceId: string;
  roomId: string;
  designId: string | null;
  invalid: 'DOCUMENT' | 'SCENE' | null;
  document: RoomDocument | null;
  scene: (Pick<SceneDocument, 'designZones' | 'capturedEdits'> & { items: readonly CeilingPlanItem[]; itemIds: readonly string[] }) | null;
  skipped: { unknownProduct: number; child: number };
}
export interface CeilingPlanRooms {
  format: string;
  rooms: readonly CeilingPlanRoom[];
  products: readonly CeilingPlanProduct[];
}

/**
 * Why there is no sheet: the answer has another `FORMAT`; the home `CHANGED` in between: a placed room of the one is not in the other, or its
 * outline is not the same (`roomName` is null for a room that the home does not have); a placed `ROOM` could not be read; the borders of its
 * ceiling could not be computed (`DRAW`).
 */
export class CeilingPlanError extends Error {
  override readonly name = 'CeilingPlanError';
  constructor(readonly code: 'FORMAT' | 'CHANGED' | 'ROOM' | 'DRAW', readonly roomName: string | null, options?: ErrorOptions) {
    super(`ceiling plan: ${code}${roomName === null ? '' : ` (${roomName})`}`, options);
  }
}

export interface CeilingSpace {
  space: DollhouseSpace;
  answer: CeilingPlanRoom;
  room: DesignRoom;
}
export interface CeilingRoom extends CeilingSpace {
  /** The openings of stairs in this ceiling, room frame. */
  wells: Vec2[][];
  regions: CeilingRegion[];
}
export interface CeilingHomeModel {
  /** The home with the effective rooms, without the hanging walls that its ceilings hide. */
  input: DollhouseInput;
  /** The placed rooms of the level, in the order of the home. */
  rooms: CeilingRoom[];
  /** Its placed open spaces, which have no ceiling. */
  outdoor: CeilingSpace[];
}

/** Outlines this near are the same (m): both come from one stored document. */
const SAME_OUTLINE = 1e-4;
const sameOutline = (a: readonly Vec2[], b: readonly Vec2[]): boolean =>
  a.length === b.length && a.every((p, i) => Math.hypot(p[0] - b[i]![0], p[1] - b[i]![1]) <= SAME_OUTLINE);

/** Whether the ceiling is somewhere over the hanging wall's footprint higher than its underside. Smaller overlaps than this are rounding (m²). */
const SEEN_AREA = 1e-4;
function hangsBelowCeiling(structure: Parameters<typeof structureCorners>[0], ceilingHeight: number, regions: readonly CeilingRegion[]): boolean {
  const bottom = structureBottom(structure, ceilingHeight), footprint = structureCorners(structure);
  return regions.some((r) => r.yMax > bottom + 1e-6 && intersectMulti([r.polygon], [[footprint]]).some(([ring]) => {
    if (!ring!.some((p) => r.plane[0] * p[0] + r.plane[1] * p[1] + r.plane[2] > bottom + 1e-6)) return false;
    const xs = ring!.map((p) => p[0]), zs = ring!.map((p) => p[1]);
    return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs)) > SEEN_AREA;
  }));
}

export function ceilingHomeModel(home: DollhouseInput, answer: CeilingPlanRooms, levelId: string, isOutdoor: (s: DollhouseSpace) => boolean): CeilingHomeModel {
  if (answer.format !== CEILING_PLAN_FORMAT) throw new CeilingPlanError('FORMAT', null);
  const answers = new Map(answer.rooms.map((r) => [r.spaceId, r]));
  // Placed after the home was read: the sheet would go without it.
  const placed = new Set(home.spaces.filter((s) => s.placed).map((s) => s.id)), added = answer.rooms.find((r) => !placed.has(r.spaceId));
  if (added) throw new CeilingPlanError('CHANGED', home.spaces.find((s) => s.id === added.spaceId)?.room.name ?? null);
  const effective = new Map<string, DesignRoom>();
  const merged = home.spaces.map((s): DollhouseSpace => {
    if (!s.placed) return s;
    const found = answers.get(s.id);
    if (!found) throw new CeilingPlanError('CHANGED', s.room.name);
    if (found.invalid !== null || !found.document || !hasPlanPolygon(s)) throw new CeilingPlanError('ROOM', s.room.name);
    if (!sameOutline(found.document.floorPolygon, s.room.floorPolygon)) throw new CeilingPlanError('CHANGED', s.room.name);
    const room = effectiveRoom(found.document, found.scene ?? undefined);
    effective.set(s.id, room);
    const { zones: _zones, ceilingFrame: _frame, ...own } = s.room;
    return { ...s, room: {
      ...own, floorPolygon: room.floorPolygon, ceilingHeight: room.ceilingHeight, openings: room.openings, structures: room.structures ?? [],
      structureOpenings: room.structureOpenings ?? [], raisedAreas: room.raisedAreas, ceilingAreas: room.ceilingAreas, ...(room.ceilingFrame ? { ceilingFrame: room.ceilingFrame } : {}),
    } };
  });
  const whole: DollhouseInput = { ...home, spaces: merged };

  const rooms: CeilingRoom[] = [], outdoor: CeilingSpace[] = [];
  const spaces = merged.map((space): DollhouseSpace => {
    const room = effective.get(space.id);
    if (!room || space.levelId !== levelId) return space;
    if (isOutdoor(space)) { outdoor.push({ space, answer: answers.get(space.id)!, room }); return space; }
    try {
      const wells = roomStairView(whole, space.id).ceilingRings;
      const regions = ceilingRegions(room, wells);
      // What the 3D ceiling hides is not drawn. The ceiling's own height decides, not `structureWarnings`, which counts a frame that 3D leaves out.
      const uncut = wells.length > 0 ? ceilingRegions(room) : regions;
      const structures = space.room.structures.filter((s) => !isHangingWall(s) || hangsBelowCeiling(s, room.ceilingHeight, uncut));
      const visible = { ...space, room: { ...space.room, structures } };
      rooms.push({ space: visible, answer: answers.get(space.id)!, room, wells, regions });
      return visible;
    } catch (cause) {
      throw new CeilingPlanError('DRAW', space.room.name, { cause });
    }
  });
  return { input: { ...home, spaces }, rooms, outdoor };
}
