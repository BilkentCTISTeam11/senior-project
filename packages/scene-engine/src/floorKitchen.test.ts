import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type CapturedObject, type DesignZone, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { addZone } from './designZoneEdit';
import { ringInsideRoom, snapDesignZones } from './designZones';
import {
  dedupeKitchenBoxes,
  deriveKitchenArea,
  FLOORQ_KITCHEN_ZONE_ID,
  hasUserFloorZones,
  KITCHEN_AISLE_STEPS,
  kitchenEvidence,
  kitchenFloorZone,
  kitchenHall,
  kitchenStepOf,
  ringsMatch,
  storedKitchenZone,
  visibleCapturedObjects,
} from './floorKitchen';
import { kitchenAnswerState, parseKitchenMemory, sameFloorProduct, serializeKitchenMemory } from './floorQuestion';
import { ensureCounterClockwise, pointInPolygon, wallsOf } from './polygon';

/**
 * M9-9 9d (spec §3, §8): the kitchen evidence, the area derivation order, the piece rules and the stepper's inference. Synthetic rooms only
 * (the owner's two salons were run offline; their numbers are in the 9d report, not in the repo).
 */
type Room = RoomDocument;
const room = (polygon: Vec2[], objects: CapturedObject[] = [], extra: Partial<Room> = {}): Room =>
  ({ floorPolygon: polygon, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], structures: [], openings: [], capturedObjects: objects, ...extra }) as unknown as Room;

/** A RoomPlan box standing against wall `wall`, `along` metres from the wall start to its near edge. */
function onWall(polygon: Vec2[], wall: number, id: string, category: string, along: number, width: number, depth = 0.6, height = 0.9, y = 0, gap = 0): CapturedObject {
  const w = wallsOf(polygon)[wall]!;
  const c = along + width / 2;
  const back = depth / 2 + gap;
  return {
    id, category, source: 'ROOMPLAN', width, depth, height, visible: true, userCorrected: false,
    position: { x: w.start[0] + w.dir[0] * c + w.inwardNormal[0] * back, y, z: w.start[1] + w.dir[1] * c + w.inwardNormal[1] * back },
    rotationY: Math.atan2(w.inwardNormal[0], w.inwardNormal[1]),
  };
}
const free = (id: string, category: string, x: number, z: number, width = 0.8, depth = 0.8, source: CapturedObject['source'] = 'ROOMPLAN'): CapturedObject =>
  ({ id, category, source, width, depth, height: 0.8, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false });

// An 8 × 5 m salon; wall 2 runs from (8,5) to (0,5) (the back wall), wall 3 from (0,5) to (0,0).
const RECT = rectangularRoomPolygon(8, 5);
/** RoomPlan-only kitchen run in the back-left corner: generic cabinets next to an oven, a dishwasher, a sofa in the salon. */
const roomPlanSalon = () =>
  room(RECT, [
    onWall(RECT, 2, 'cab1', 'storage.cabinet', 5.2, 0.8),
    onWall(RECT, 2, 'oven', 'appliances.oven', 6.0, 0.6),
    onWall(RECT, 2, 'cab2', 'storage.cabinet', 6.6, 1.4),
    onWall(RECT, 3, 'dw', 'appliances.dishwasher', 0.2, 0.6),
    free('sofa', 'seating.sofa', 5, 1.5, 2.2, 0.9),
  ]);

describe('kitchen evidence (§3.1 R2)', () => {
  it('a RoomPlan-only salon: storage cabinets join the oven, two areas come out (a strip)', () => {
    const r = roomPlanSalon();
    const ev = kitchenEvidence(r, visibleCapturedObjects(r, null));
    expect(ev.ok).toBe(true);
    expect(ev.spans.filter((s) => s.joined).map((s) => s.boxId).sort()).toEqual(['cab1', 'cab2']);
    expect(ev.count).toBe(4);
    const area = deriveKitchenArea(r, ev);
    expect(area.ok && area.source).toBe('STRIP');
    if (!area.ok) return;
    expect(area.piece.area).toBeGreaterThan(2);
    expect(area.share).toBeLessThan(0.7);
    // The run's boxes are in it, the sofa is not; every vertex is on the 1 cm grid and the ring is inside the room.
    for (const id of ['oven', 'cab1', 'cab2', 'dw']) {
      const b = r.capturedObjects.find((o) => o.id === id)!;
      expect(pointInPolygon([b.position.x, b.position.z], area.piece.polygon)).toBe(true);
    }
    expect(pointInPolygon([5, 1.5], area.piece.polygon)).toBe(false);
    for (const [x, z] of area.piece.polygon) {
      expect(Math.round(x * 100) / 100).toBe(x);
      expect(Math.round(z * 100) / 100).toBe(z);
    }
    expect(ringInsideRoom(area.piece.polygon, RECT)).toBe(true);
    // The layer accepts it as a finish-only zone, with no BLOCK.
    const add = addZone(r, [], kitchenFloorZone(area.piece, { key: 'floor/white-tile' }));
    expect(add.ok).toBe(true);
    expect(add.issues).toEqual([]);
  });

  it('the storage joiner needs the same wall and ≤ 0.15 m along it', () => {
    const r = room(RECT, [
      onWall(RECT, 2, 'oven', 'appliances.oven', 6.0, 0.6),
      onWall(RECT, 2, 'near', 'storage.cabinet', 5.06, 0.8), // 0.14 m gap
      onWall(RECT, 2, 'far', 'storage.cabinet', 6.8, 0.8), // 0.20 m gap
      onWall(RECT, 3, 'other', 'storage.cabinet', 0, 0.8), // the next wall, touching the corner
    ]);
    const ev = kitchenEvidence(r, r.capturedObjects);
    expect(ev.spans.filter((s) => s.joined).map((s) => s.boxId)).toEqual(['near']);
    // One appliance and one joined cabinet: two kitchen boxes, the oven among them.
    expect(ev.ok).toBe(true);
  });

  it('a hob on the wall gets a span through the base box test; one in the middle of the room does not', () => {
    const onIt = room(RECT, [onWall(RECT, 2, 'hob', 'appliances.hob', 6, 0.6, 0.6, 0.1, 0.9), onWall(RECT, 2, 'base', 'kitchen.base_cabinet', 6.6, 0.6)]);
    const ev = kitchenEvidence(onIt, onIt.capturedObjects);
    expect(ev.spans.map((s) => s.category).sort()).toEqual(['appliances.hob', 'kitchen.base_cabinet']);
    expect(ev.ok).toBe(true);
    const loose = room(RECT, [free('hob', 'appliances.hob', 4, 2.5, 0.6, 0.6), onWall(RECT, 2, 'base', 'kitchen.base_cabinet', 6.6, 0.6)]);
    const ev2 = kitchenEvidence(loose, loose.capturedObjects);
    expect(ev2.spans.map((s) => s.category)).toEqual(['kitchen.base_cabinet']);
    // One box left, no cooking or wet box: no evidence.
    expect(ev2.ok).toBe(false);
  });

  it('RoomPlan and detector boxes of one kind overlapping ≥ 50 % count once (before the ≥ 2 test)', () => {
    const oven = onWall(RECT, 2, 'oven', 'appliances.oven', 6.0, 0.6);
    const twin: CapturedObject = { ...oven, id: 'oven-det', source: 'DETECTOR', position: { ...oven.position, x: oven.position.x + 0.2 } };
    expect(dedupeKitchenBoxes([oven, twin]).map((o) => o.id)).toEqual(['oven']);
    const r = room(RECT, [oven, twin]);
    const ev = kitchenEvidence(r, r.capturedObjects);
    expect(ev.deduped).toBe(1);
    expect(ev.count).toBe(1);
    expect(ev.ok).toBe(false);
    // A detector box of another kind, or one barely overlapping, stays.
    const dw: CapturedObject = { ...twin, id: 'dw-det', category: 'appliances.dishwasher' };
    const far: CapturedObject = { ...twin, id: 'far', position: { ...oven.position, x: oven.position.x + 0.45 } };
    expect(dedupeKitchenBoxes([oven, dw, far]).map((o) => o.id)).toEqual(['oven', 'dw-det', 'far']);
  });

  it('hidden boxes (scan flag or a captured edit) are never evidence; replaced ones still are', () => {
    const r = roomPlanSalon();
    const scene = { capturedEdits: [{ capturedId: 'oven', hidden: true }, { capturedId: 'dw', replacedByItemId: 'i1' }] } as never;
    const visible = visibleCapturedObjects(r, scene).map((o) => o.id);
    expect(visible).not.toContain('oven');
    expect(visible).toContain('dw');
    const flagged = room(RECT, r.capturedObjects.map((o) => (o.id === 'dw' ? { ...o, visible: false } : o)));
    expect(visibleCapturedObjects(flagged, null).map((o) => o.id)).not.toContain('dw');
  });

  it('no kitchen boxes: one area', () => {
    const r = room(RECT, [free('sofa', 'seating.sofa', 4, 2)]);
    expect(deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects))).toEqual({ ok: false, reason: 'NO_EVIDENCE' });
  });
});

// An L-shaped room: a 10 × 6 m rectangle without its 3 × 2.5 m front-left corner (like the owner's salons).
const L: Vec2[] = [[0, 6], [0, 2.5], [3, 2.5], [3, 0], [10, 0], [10, 6]].reverse() as Vec2[];
const LROOM = L.slice().reverse() as Vec2[]; // counter-clockwise
const lKitchen = () => {
  const walls = wallsOf(LROOM);
  // The back wall (z = 6) and the left wall (x = 0) of the arm.
  const back = walls.findIndex((w) => w.start[1] === 6 && w.end[1] === 6);
  const left = walls.findIndex((w) => w.start[0] === 0 && w.end[0] === 0);
  return room(LROOM, [
    onWall(LROOM, back, 'oven', 'appliances.oven', walls[back]!.length - 2, 0.6),
    onWall(LROOM, back, 'cab', 'storage.cabinet', walls[back]!.length - 1.4, 1.4),
    onWall(LROOM, left, 'fridge', 'appliances.refrigerator', 0.3, 0.7, 0.7, 2),
    free('sofa', 'seating.sofa', 7, 3, 2.2, 0.9),
  ]);
};

describe('area order (§3.1)', () => {
  it('an L-shaped room: the reflex cut whose side holds every kitchen box (≤ 60 %), adjustable', () => {
    const r = lKitchen();
    const a = deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects));
    expect(a.ok && a.source).toBe('REFLEX');
    if (!a.ok) return;
    // The arm x < 3: 3 × 3.5 m.
    expect(a.piece.area).toBeCloseTo(10.5, 1);
    expect(a.steps.length).toBe(7);
    expect(a.stepIndex).toBe(3);
    // Widening moves the cut to x = 3.3, 3.6, ...
    expect(a.steps[4]!.piece!.area).toBeGreaterThan(a.piece.area);
    expect(a.steps[2]!.piece!.area).toBeLessThan(a.piece.area);
  });

  it('a confirmed P3-4 KITCHEN room zone wins over the reflex cut and is not adjustable', () => {
    const r = { ...lKitchen(), zones: [{ id: 'k', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[0, 4], [2.5, 4], [2.5, 6], [0, 6]], source: 'USER' }] } as unknown as Room;
    const a = deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects));
    expect(a.ok && a.source).toBe('ROOM_ZONE');
    if (!a.ok) return;
    expect(a.piece.area).toBeCloseTo(5, 3);
    expect(a.steps).toEqual([]);
    expect(a.stepIndex).toBeNull();
  });

  it('a kitchen of ≥ 70 % of the floor is a kitchen room (one area); a tiny remainder too', () => {
    // 3 × 2.4 m with a run along the whole back wall: the strip covers 75 % of it.
    const small = rectangularRoomPolygon(3, 2.4);
    const r = room(small, [onWall(small, 2, 'oven', 'appliances.oven', 0.2, 0.6), onWall(small, 2, 'cab', 'kitchen.base_cabinet', 0.8, 2.2)]);
    const a = deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects));
    expect(a.ok).toBe(false);
    expect(!a.ok && a.reason).toBe('KITCHEN_ROOM');
    // A 3.6 × 2.4 m room with the same run: the kitchen is under 70 % but the salon left is under 4 m².
    const short = rectangularRoomPolygon(3.6, 2.4);
    const r2 = room(short, [onWall(short, 2, 'oven', 'appliances.oven', 0.2, 0.6), onWall(short, 2, 'cab', 'kitchen.base_cabinet', 0.8, 2.2)]);
    const b = deriveKitchenArea(r2, kitchenEvidence(r2, r2.capturedObjects));
    expect(!b.ok && b.reason).toBe('REMAINDER_TOO_SMALL');
  });

  it('raised areas are clipped out before the level check; a column inside the piece becomes a hole', () => {
    const base = roomPlanSalon();
    const r = {
      ...base,
      raisedAreas: [{ id: 'pod', x: 1.0, z: 3.3, width: 0.6, depth: 0.6, elevation: 0.2 }],
      structures: [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2.2, z: 4.0, width: 0.2, depth: 0.2, rotationY: 0 }],
    } as unknown as Room;
    const a = deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects));
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    // The podium stands inside the piece: it is cut out as a hole, like the column.
    const inHole = (p: Vec2) => a.piece.holes.some((h) => pointInPolygon(p, h));
    expect(inHole([1.3, 3.6])).toBe(true);
    expect(inHole([2.2, 4.0])).toBe(true);
    expect(inHole([1.3, 4.5])).toBe(false);
    expect(a.piece.holes.length).toBe(2);
    const add = addZone(r, [], kitchenFloorZone(a.piece, { key: 'floor/white-tile' }));
    expect(add.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });
});

describe('the stored zone and the stepper (§3.1 R3, §3.3)', () => {
  it('the stepper finds its step from the stored polygon (1 cm), and none for a hand-edited zone', () => {
    const r = roomPlanSalon();
    const a = deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects));
    if (!a.ok) throw new Error('expected an area');
    expect(a.steps.map((s) => s.value)).toEqual([...KITCHEN_AISLE_STEPS]);
    const wide = a.steps[5]!.piece!;
    const zone = kitchenFloorZone(wide, { key: 'floor/white-tile' });
    // Reload: the zone comes back from the server (rotated start vertex, reversed winding) and still matches its step.
    const reloaded = { ...zone, polygon: [...zone.polygon.slice(2), ...zone.polygon.slice(0, 2)].reverse() };
    expect(kitchenStepOf(reloaded, a.steps)).toBe(5);
    const nudged = { ...zone, polygon: zone.polygon.map(([x, z], i) => (i === 0 ? ([x + 0.05, z] as Vec2) : ([x, z] as Vec2))) };
    expect(kitchenStepOf(nudged, a.steps)).toBeNull();
    expect(ringsMatch([[0, 0], [1, 0], [1, 1]], [[1, 1], [0, 0], [1, 0.005]])).toBe(true);
  });

  it('steps that saturate against the room give no candidate (a tap always changes the area)', () => {
    // A narrow room: the strip reaches the opposite wall before the widest aisle.
    const narrow = rectangularRoomPolygon(9, 2.6);
    const r = room(narrow, [onWall(narrow, 2, 'oven', 'appliances.oven', 0.2, 0.6), onWall(narrow, 2, 'cab', 'kitchen.base_cabinet', 0.8, 1.2)]);
    const a = deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects));
    if (!a.ok) throw new Error('expected an area');
    const pieces = a.steps.filter((s) => s.piece).map((s) => s.piece!);
    for (let i = 1; i < pieces.length; i++) expect(ringsMatch(pieces[i]!.polygon, pieces[i - 1]!.polygon, 1e-9)).toBe(false);
    expect(a.steps.slice(a.stepIndex! + 1).some((s) => s.piece === null)).toBe(true);
  });

  it('stored zone helpers: the reserved id, and the user\'s own floor zones', () => {
    const zone = kitchenFloorZone({ polygon: [[0, 0], [2, 0], [2, 2]], holes: [] }, { key: 'floor/white-tile' });
    expect(zone.id).toBe(FLOORQ_KITCHEN_ZONE_ID);
    expect(zone).not.toHaveProperty('elevation');
    expect(storedKitchenZone({ designZones: [zone] })).toBe(zone);
    expect(hasUserFloorZones({ designZones: [zone] })).toBe(false);
    const own = { ...zone, id: 'z1' } as DesignZone;
    expect(hasUserFloorZones({ designZones: [zone, own] })).toBe(true);
  });
});

describe('kitchen answer state (§3.2 R1)', () => {
  const CERAMIC = 'acb41f5d-7e67-5b18-bced-9a8b4a04ad12';
  it('memory round trip with `same`', () => {
    expect(parseKitchenMemory('same')).toEqual({ kind: 'same' });
    expect(parseKitchenMemory('answered:CERAMIC')).toEqual({ kind: 'answered', type: 'CERAMIC' });
    expect(parseKitchenMemory('nonsense')).toBeNull();
    expect(serializeKitchenMemory({ kind: 'same' })).toBe('same');
    expect(serializeKitchenMemory({ kind: 'kept' })).toBe('kept');
  });

  it('a zone answers by its finish; without one only `same` / `kept` close the kitchen', () => {
    expect(kitchenAnswerState({ key: 'floor/white-tile', productId: CERAMIC }, true, null)).toEqual({ kind: 'answered', type: 'CERAMIC', productId: CERAMIC });
    expect(kitchenAnswerState({ key: 'floor/white-tile' }, true, { kind: 'answered', type: 'CERAMIC' })).toEqual({ kind: 'answered', type: 'CERAMIC' });
    expect(kitchenAnswerState({ key: 'floor/walnut' }, true, null)).toEqual({ kind: 'own' });
    expect(kitchenAnswerState(undefined, true, null)).toEqual({ kind: 'own' });
    // An answer whose zone was undone, or the salon's answer: still open.
    expect(kitchenAnswerState(undefined, false, { kind: 'answered', type: 'CERAMIC' })).toEqual({ kind: 'open' });
    expect(kitchenAnswerState(undefined, false, null)).toEqual({ kind: 'open' });
    expect(kitchenAnswerState(undefined, false, { kind: 'same' })).toEqual({ kind: 'same' });
    expect(kitchenAnswerState(undefined, false, { kind: 'kept' })).toEqual({ kind: 'kept' });
  });

  it('same product of both areas', () => {
    expect(sameFloorProduct({ key: 'a', productId: 'p' }, { key: 'b', productId: 'p' })).toBe(true);
    expect(sameFloorProduct({ key: 'a' }, { key: 'a' })).toBe(true);
    expect(sameFloorProduct({ key: 'a' }, { key: 'a', productId: 'p' })).toBe(false);
    expect(sameFloorProduct({ key: 'a', colorHex: '#ffffff' }, { key: 'a' })).toBe(false);
  });
});

/**
 * The hallway rule (9d review H1): a synthetic L-shaped open-plan room shaped like the owner's salons (not their data): the kitchen in the arm
 * (x < 3.1), an interior wall across the arm at z ≈ 2.6 that stops 4 cm short of the cut, and an entry behind it holding a cabinet.
 */
const SALONISH = ensureCounterClockwise([[0, 5.7], [0, 2.6], [1.2, 2.6], [1.2, 1.1], [3.1, 1.1], [3.1, 0], [9.7, 0], [9.7, 5.7]]);
const wallAt = (pred: (w: ReturnType<typeof wallsOf>[number]) => boolean) => wallsOf(SALONISH).findIndex(pred);
const TOP = wallAt((w) => w.start[1] === 5.7 && w.end[1] === 5.7);
const LEFT = wallAt((w) => w.start[0] === 0 && w.end[0] === 0);
const salonish = (wall: { x: number; width: number } | null) => {
  const top = wallsOf(SALONISH)[TOP]!;
  // Along the top wall from its start (x = 9.7): x = 9.7 − along.
  const along = (x0: number, width: number) => top.start[0] - x0 - width;
  const left = wallsOf(SALONISH)[LEFT]!;
  const alongLeft = (z0: number, width: number) => (left.start[1] > left.end[1] ? left.start[1] - z0 - width : z0 - left.start[1]);
  return room(SALONISH, [
    onWall(SALONISH, TOP, 'cabA', 'storage.cabinet', along(0, 1.4), 1.4),
    onWall(SALONISH, TOP, 'oven', 'appliances.oven', along(1.4, 0.6), 0.6),
    onWall(SALONISH, TOP, 'cabB', 'storage.cabinet', along(2.0, 1.0), 1.0),
    onWall(SALONISH, LEFT, 'dw', 'appliances.dishwasher', alongLeft(3.8, 0.6), 0.6),
    onWall(SALONISH, LEFT, 'fridge', 'appliances.refrigerator', alongLeft(2.75, 0.7), 0.7, 0.7, 2),
    free('hallCab', 'storage.cabinet', 2.0, 1.6, 0.8, 0.4),
    free('sofa', 'seating.sofa', 6, 2, 2.2, 0.9),
  ], wall ? { structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: wall.x + wall.width / 2, z: 2.6, width: wall.width, depth: 0.15, rotationY: 0 }] as never } : {});
};
const areaOf = (r: Room) => {
  const a = deriveKitchenArea(r, kitchenEvidence(r, r.capturedObjects));
  if (!a.ok) throw new Error(`refused: ${a.reason}`);
  return a;
};

describe('the hallway rule (9d review H1)', () => {
  it('(a) an interior wall 4 cm short of the cut closes off the entry: its cabinet is outside the kitchen', () => {
    const r = salonish({ x: 1.2, width: 1.86 });
    const a = areaOf(r);
    expect(a.source).toBe('REFLEX');
    expect(pointInPolygon([2.0, 1.6], a.piece.polygon)).toBe(false);
    expect(pointInPolygon([1.7, 4.5], a.piece.polygon)).toBe(true);
    expect(kitchenHall(r, null, kitchenEvidence(r, r.capturedObjects), [[a.piece.polygon]])).toBeNull(); // nothing left to cut
  });

  it('(b) the same room without the wall is unchanged (the entry stays in the L-cut)', () => {
    const r = salonish(null);
    const a = areaOf(r);
    expect(a.source).toBe('REFLEX');
    expect(a.piece.area).toBeCloseTo(3.1 * 5.7 - 1.2 * 2.6 - 1.9 * 1.1, 1);
    expect(pointInPolygon([2.0, 1.6], a.piece.polygon)).toBe(true);
  });

  it('(c) a 0.8 m doorway connects the entry, so it is kept (documented limit: only gaps under 2 × 0.25 m close a part off)', () => {
    const withDoor = areaOf(salonish({ x: 1.2, width: 1.1 }));
    const without = areaOf(salonish(null));
    // Only the wall's own footprint (1.10 × 0.15 m, a hole of the piece) differs.
    expect(Math.abs(withDoor.piece.area - without.piece.area)).toBeLessThan(0.2);
    expect(pointInPolygon([2.0, 1.6], withDoor.piece.polygon)).toBe(true);
  });

  it('(d) a run strip crossing an interior wall stops at the wall', () => {
    // The RoomPlan-only salon's back-wall run, with a wall across its strip (z = 3.6, from the left wall to x = 4).
    const base = roomPlanSalon();
    const r = { ...base, structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2, z: 3.6, width: 4, depth: 0.1, rotationY: 0 }] } as unknown as Room;
    const plain = areaOf(base);
    const cut = areaOf(r);
    expect(cut.source).toBe('STRIP');
    expect(cut.piece.area).toBeLessThan(plain.piece.area - 0.5);
    expect(pointInPolygon([1.5, 3.4], cut.piece.polygon)).toBe(false);
    expect(pointInPolygon([1.5, 4.5], cut.piece.polygon)).toBe(true);
  });

  it('(e) the hall is fixed from the default step: every step is strictly larger outward, and none brings the entry back', () => {
    const a = areaOf(salonish({ x: 1.2, width: 1.86 }));
    const kept = a.steps.map((s, i) => ({ i, piece: s.piece })).filter((s) => s.piece);
    expect(kept.length).toBeGreaterThanOrEqual(3);
    for (let k = 1; k < kept.length; k++) expect(kept[k]!.piece!.area).toBeGreaterThan(kept[k - 1]!.piece!.area);
    for (const s of kept) expect(pointInPolygon([2.0, 1.6], s.piece!.polygon)).toBe(false);
  });

  it('(f) a salon-shaped room: the default kitchen is 9.2–9.5 m²; every step is accepted by the layer and found again after the save\'s snap', () => {
    const r = salonish({ x: 1.2, width: 1.86 });
    const a = areaOf(r);
    expect(a.piece.area).toBeGreaterThanOrEqual(9.2);
    expect(a.piece.area).toBeLessThanOrEqual(9.5);
    a.steps.forEach((s, i) => {
      if (!s.piece) return;
      const zone = kitchenFloorZone(s.piece, { key: 'floor/white-tile' }, 'Mutfak');
      const add = addZone(r, [], zone);
      expect(add.ok).toBe(true);
      expect(add.issues.filter((x) => x.severity === 'BLOCK')).toEqual([]);
      const snapped = snapDesignZones([zone], r.floorPolygon)![0] as typeof zone;
      expect(kitchenStepOf(snapped, a.steps)).toBe(i);
    });
  });

  it('a designed rise does not count as the user\'s own floor zone', () => {
    const rise = { id: 'r1', kind: 'FLOOR_ZONE', polygon: [[0, 0], [1, 0], [1, 1], [0, 1]], elevation: 0.2 } as DesignZone;
    expect(hasUserFloorZones({ designZones: [rise] })).toBe(false);
  });
});
