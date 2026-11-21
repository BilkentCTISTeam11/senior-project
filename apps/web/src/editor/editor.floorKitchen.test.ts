// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_FLOOR_KEY, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, FLOORQ_KITCHEN_ZONE_ID, floorAnswerMember, kitchenAnswerState, storedKitchenZone, wallsOf } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type CapturedObject, type DesignZone, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { useFloorMemory } from './floorQuestion/floorMemory';
import { answerKitchen, deriveKitchenModel, kitchenSameAsSalon, setKitchenRef, stepKitchen, writeKitchenZone } from './floorQuestion/floorQuestion';
import { product, room as baseRoom, sceneOf, state } from './recessTestKit';

/**
 * M9-9 9d (spec §3, §8): the kitchen zone in the editor store: one commit per answer, steps that amend the answer's history entry (one undo),
 * the stepper after a reload, "Salonla aynı", a layer BLOCK, the zone-finish repair of a refused save and the kitchen memory.
 */
const surface = (id: string): EditorProduct => ({ ...product(id, { anchorType: 'SURFACE' }), kind: 'SURFACE', surface: { targets: ['FLOOR'], priceUnit: 'M2' } }) as never;
const CERAMIC = floorAnswerMember('CERAMIC');
const ceramic = surface(CERAMIC.productId);
const laminate = surface(DEFAULT_FLOOR_SURFACE_PRODUCT_ID);
const DEFAULT = { key: BUILTIN_FLOOR_KEY, productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID };

const RECT = rectangularRoomPolygon(8, 5);
function onWall(wall: number, id: string, category: string, along: number, width: number): CapturedObject {
  const w = wallsOf(RECT)[wall]!;
  const c = along + width / 2;
  return {
    id, category, source: 'ROOMPLAN', width, depth: 0.6, height: 0.9, visible: true, userCorrected: false,
    position: { x: w.start[0] + w.dir[0] * c + w.inwardNormal[0] * 0.3, y: 0, z: w.start[1] + w.dir[1] * c + w.inwardNormal[1] * 0.3 },
    rotationY: Math.atan2(w.inwardNormal[0], w.inwardNormal[1]),
  };
}
/** A RoomPlan-only salon (no detector boxes): generic cabinets next to an oven, a dishwasher on the side wall. */
const SALON: RoomDocument = {
  ...baseRoom,
  source: 'CAPTURE',
  floorPolygon: RECT,
  ceilingHeight: 2.7,
  capturedObjects: [onWall(2, 'cab1', 'storage.cabinet', 5.2, 0.8), onWall(2, 'oven', 'appliances.oven', 6.0, 0.6), onWall(2, 'cab2', 'storage.cabinet', 6.6, 1.4), onWall(3, 'dw', 'appliances.dishwasher', 0.2, 0.6)],
};

function load(scene: SceneDocument = { ...sceneOf([]), floor: DEFAULT }, zonesEnabled = true, roomDoc: RoomDocument = SALON) {
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, readOnly: false });
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: roomDoc, scene, products: [ceramic, laminate], designZonesEnabled: zonesEnabled });
}
const model = () => deriveKitchenModel(state().room!, state().scene!, state().designZonesEnabled);
const two = () => {
  const m = model();
  if (m.kind !== 'two') throw new Error(`expected two areas, got ${m.kind}`);
  return m;
};
const zone = () => storedKitchenZone(state().scene!);

beforeEach(() => {
  window.localStorage.clear();
  useFloorMemory.getState().reset();
  load();
});

describe('the kitchen model (§3.1, §3.4)', () => {
  it('two areas for a RoomPlan-only salon with zones on; the hint with zones off; none with the user\'s own floor zone', () => {
    expect(two().source).toBe('STRIP');
    expect(two().zone).toBeUndefined();
    load(undefined, false);
    expect(model()).toEqual({ kind: 'hint' });
    const own: DesignZone = { id: 'z1', kind: 'FLOOR_ZONE', polygon: [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]], finish: { key: 'floor/walnut' } } as DesignZone;
    load({ ...sceneOf([]), floor: DEFAULT, designZones: [own] });
    expect(model()).toEqual({ kind: 'none', kitchenRoom: false });
  });

  it('a stored zone wins (no evidence needed), and is read-only with zones off', async () => {
    await answerKitchenSync();
    const saved = state().scene!;
    load(saved, true, { ...SALON, capturedObjects: [] });
    expect(two().zone?.id).toBe(FLOORQ_KITCHEN_ZONE_ID);
    expect(two().stepIndex).toBeNull(); // nothing to recompute the steps from
    load(saved, false);
    expect(two().readOnly).toBe(true);
  });
});

/** The CERAMIC answer with the product already in the editor (no fetch). */
function answerKitchenSync() {
  const piece = two().piece;
  return answerKitchen('CERAMIC', piece);
}

describe('answers (§3.2)', () => {
  it('the kitchen answer is ONE commit writing the zone; the salon floor is untouched; one undo removes it', async () => {
    const steps = state().past.length;
    const r = await answerKitchenSync();
    expect(r.status).toBe('applied');
    expect(state().past.length).toBe(steps + 1);
    expect(zone()?.finish).toEqual({ key: CERAMIC.key, productId: CERAMIC.productId });
    expect(zone()).not.toHaveProperty('elevation');
    expect(zone()).not.toHaveProperty('name'); // the name comes from the caller's locale (the row passes it)
    expect(state().scene!.floor).toEqual(DEFAULT);
    expect(useFloorMemory.getState().get('d', 'kitchen')).toEqual({ kind: 'answered', type: 'CERAMIC' });
    state().undo();
    expect(zone()).toBeUndefined();
    expect(state().scene!.designZones).toBeUndefined();
    // The memory still says CERAMIC, but without a zone the kitchen is open again.
    expect(kitchenAnswerState(undefined, false, useFloorMemory.getState().get('d', 'kitchen'))).toEqual({ kind: 'open' });
  });

  it('answering the salon never closes the kitchen', () => {
    state().applyFloorAnswer({ type: 'CERAMIC', product: ceramic });
    expect(kitchenAnswerState(zone()?.finish, !!zone(), useFloorMemory.getState().get('d', 'kitchen'))).toEqual({ kind: 'open' });
  });

  it('the salon\'s own product for the kitchen writes no zone and reads `same`; with a zone stored it is removed in one commit', async () => {
    const steps = state().past.length;
    expect((await answerKitchen('PARQUET', two().piece)).status).toBe('same');
    expect(state().past.length).toBe(steps);
    expect(zone()).toBeUndefined();
    expect(useFloorMemory.getState().get('d', 'kitchen')).toEqual({ kind: 'same' });
    await answerKitchenSync();
    const before = state().past.length;
    expect((await answerKitchen('PARQUET', two().piece)).status).toBe('same');
    expect(zone()).toBeUndefined();
    expect(state().past.length).toBe(before + 1);
  });

  it('"Salonla aynı" / "Tek zemin yap" removes the zone (one commit) and leaves `same`', async () => {
    await answerKitchenSync();
    const before = state().past.length;
    expect(kitchenSameAsSalon().status).toBe('applied');
    expect(zone()).toBeUndefined();
    expect(state().past.length).toBe(before + 1);
    expect(useFloorMemory.getState().get('d', 'kitchen')).toEqual({ kind: 'same' });
    // Without a zone it only records the answer.
    expect(kitchenSameAsSalon().status).toBe('unchanged');
  });

  it('a layer BLOCK writes nothing (a zone over a scanned podium spans two levels)', () => {
    load({ ...sceneOf([]), floor: DEFAULT }, true, { ...SALON, raisedAreas: [{ id: 'pod', x: 1, z: 1, width: 2, depth: 2, elevation: 0.2 }] as never });
    const steps = state().past.length;
    const across = { id: FLOORQ_KITCHEN_ZONE_ID, kind: 'FLOOR_ZONE', polygon: [[0.5, 0.5], [2.5, 0.5], [2.5, 2.5], [0.5, 2.5]] as Vec2[], finish: { key: 'floor/white-tile' } } as never;
    const r = writeKitchenZone(across);
    expect(r).toEqual({ status: 'blocked', code: 'DESIGN_ZONE_SPANS_LEVELS' });
    expect(state().past.length).toBe(steps);
    expect(zone()).toBeUndefined();
  });

  it('a picker pick for the kitchen ("Diğer") writes the zone with that finish; it reads as the user\'s own', () => {
    expect(setKitchenRef({ key: 'floor/walnut' }, two().piece).status).toBe('applied');
    expect(zone()?.finish).toEqual({ key: 'floor/walnut' });
    expect(kitchenAnswerState(zone()?.finish, true, useFloorMemory.getState().get('d', 'kitchen'))).toEqual({ kind: 'own' });
    // Picking the salon's own floor for the kitchen removes the zone and reads `same`.
    expect(setKitchenRef(DEFAULT, two().piece).status).toBe('same');
    expect(zone()).toBeUndefined();
  });

  it('read-only writes nothing', async () => {
    useEditorStore.setState({ readOnly: true });
    expect(writeKitchenZone(null)).toEqual({ status: 'none' });
    useEditorStore.setState({ readOnly: false });
  });
});

describe('the stepper (§3.3)', () => {
  it('steps amend the answer\'s history entry: one undo reverts the answer and every step', async () => {
    const steps = state().past.length;
    await answerKitchenSync();
    const m = two();
    expect(m.stepIndex).toBe(2); // aisle 1.20 m
    expect(stepKitchen(m.steps[3]!, true).status).toBe('applied');
    expect(two().stepIndex).toBe(3);
    expect(stepKitchen(two().steps[4]!, true).status).toBe('applied');
    expect(two().stepIndex).toBe(4);
    expect(state().past.length).toBe(steps + 1);
    expect(state().future).toEqual([]);
    state().undo();
    expect(zone()).toBeUndefined();
    expect(state().scene!.floor).toEqual(DEFAULT);
  });

  it('a step after the result line is gone is its own commit', async () => {
    await answerKitchenSync();
    const after = state().past.length;
    expect(stepKitchen(two().steps[1]!, false).status).toBe('applied');
    expect(state().past.length).toBe(after + 1);
    state().undo();
    expect(two().stepIndex).toBe(2);
  });

  it('the step is inferred again after a reload, and hidden for a hand-edited zone', async () => {
    await answerKitchenSync();
    stepKitchen(two().steps[5]!, true);
    const saved = JSON.parse(JSON.stringify(state().scene)) as SceneDocument;
    load(saved);
    expect(two().stepIndex).toBe(5);
    const z = storedKitchenZone(saved)!;
    const edited = { ...saved, designZones: [{ ...z, polygon: z.polygon.map(([x, zz], i) => (i === 0 ? [x, zz - 0.2] : [x, zz])) }] } as SceneDocument;
    load(edited);
    expect(two().stepIndex).toBeNull();
  });

  it('commit(amendLast) keeps `past` and clears `future`; redo after the amended undo restores the amended scene', () => {
    state().setFloor({ key: 'floor/walnut' });
    state().undo();
    expect(state().future.length).toBe(1);
    state().setFloor({ key: 'floor/walnut' });
    const past = state().past.length;
    // A stale redo entry from before must not survive an amendment.
    state().undo();
    state().redo();
    expect(state().future).toEqual([]);
    state().commit((s) => ({ ...s, floor: { key: 'floor/oak-dark' } }), { amendLast: true });
    expect(state().past.length).toBe(past);
    expect(state().future).toEqual([]);
    state().undo();
    expect(state().scene!.floor).toEqual(DEFAULT);
    state().redo();
    expect(state().scene!.floor).toEqual({ key: 'floor/oak-dark' });
  });

  it('commit(amendLast) clears a pending redo', () => {
    state().setFloor({ key: 'floor/walnut' });
    state().setFloor({ key: 'floor/oak-dark' });
    state().undo();
    expect(state().future.length).toBe(1);
    state().commit((s) => ({ ...s, floor: { key: 'floor/concrete' } }), { amendLast: true });
    expect(state().future).toEqual([]);
  });
});

describe('refused save repair of the zone finish (R7, details.zoneId)', () => {
  it('repairs only the named zone\'s member finish, outside history; the base floor keeps its product', async () => {
    await answerKitchenSync();
    const steps = state().past.length;
    expect(state().restoreBuiltinSurfaces('FLOOR', FLOORQ_KITCHEN_ZONE_ID)).toBe(true);
    expect(zone()?.finish).toEqual({ key: CERAMIC.key });
    expect(state().scene!.floor).toEqual(DEFAULT);
    expect(state().past.length).toBe(steps);
    expect(state().dirty).toBe(true);
    // Nothing left to repair, and an unknown zone is not repaired.
    expect(state().restoreBuiltinSurfaces('FLOOR', FLOORQ_KITCHEN_ZONE_ID)).toBe(false);
    expect(state().restoreBuiltinSurfaces('FLOOR', 'nope')).toBe(false);
    // The repaired fallback key still reads as the kitchen's answer (the memory explains it).
    expect(kitchenAnswerState(zone()?.finish, true, useFloorMemory.getState().get('d', 'kitchen'))).toEqual({ kind: 'answered', type: 'CERAMIC' });
  });
});

describe('kitchen memory', () => {
  it('`same` survives a reload; the floor area never reads `same`', () => {
    useFloorMemory.getState().set('d1', 'kitchen', { kind: 'same' });
    useFloorMemory.getState().reset();
    expect(useFloorMemory.getState().get('d1', 'kitchen')).toEqual({ kind: 'same' });
    window.localStorage.setItem('m9.floorq.d1.floor', 'same');
    expect(useFloorMemory.getState().get('d1', 'floor')).toBeNull();
  });
});
