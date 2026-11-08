import { captureTransform, sampleScanV2 } from '../capture/sample';
import { normalizeCapture } from '../capture/normalizeCapture';
import { deriveRoomStructure as derive } from '../capture/structures';
import type { CaptureMeta, CaptureRoomInput } from '../capture/types';
import { applyObjectCorrection, discardCapture, removeObject, setObjectVisible, setSaveAsStructure, splitOpening, useCaptureStore } from '../capture/store';
import { validateStructures, validateScene } from '@keyif/scene-engine';
import { SceneDocumentSchema, type RoomDocument } from '@keyif/scene-schema';

type ObjectInput = CaptureRoomInput['capturedObjects'][number];
const column = (patch: Partial<ObjectInput> = {}): ObjectInput => ({ category: 'structure.column', width: 0.4, depth: 0.4, height: 2.7,
  position: { x: 2, y: 0, z: 2 }, rotationY: 0, visible: true, userCorrected: true, ...patch });
const bulkhead = (patch: Partial<ObjectInput> = {}) => column({ category: 'structure.bulkhead', width: 2, depth: 0.5, height: 0.3, position: { x: 2, y: 2.4, z: 2 }, ...patch });
const room = (objects: ObjectInput[] = []): CaptureRoomInput => ({ floorPolygon: [[0, 0], [8, 0], [8, 8], [0, 8]], ceilingHeight: 2.7, openings: [], capturedObjects: objects });
const meta: CaptureMeta = { objects: [{ classification: { key: 'structure.column', ruleId: 'S3', confidence: 'low' } }], openings: [] };

// Geometry fixtures historically marked trusted types with userCorrected. Supply explicit memory-only
// type confirmations now; store tests below use the real typeConfirmed state instead.
const deriveRoomStructure = (input: CaptureRoomInput, meta: CaptureMeta | null, confirmed = input.capturedObjects.map((object) => !!object.userCorrected), optOut: boolean[] = []) => derive(input, meta, confirmed, optOut);
beforeEach(discardCapture);
test('only confirmed/retyped/manual columns and walls convert; low S3 defaults off until Correct', () => {
  const input = room([column({ userCorrected: false })]);
  expect(deriveRoomStructure(input, meta).candidates[0]).toMatchObject({ enabled: false, reason: 'confirm' });
  useCaptureStore.setState({ input, meta, objectEdited: [false], structureOptOut: [false] });
  applyObjectCorrection(0, { category: 'structure.column', visible: true, confirm: true });
  const state = useCaptureStore.getState();
  expect(deriveRoomStructure(state.input!, state.meta, state.typeConfirmed, state.structureOptOut).convertedIds).toEqual([0]);
  expect(deriveRoomStructure(room([column({ source: 'MANUAL', height: 0.01, userCorrected: false })]), null).convertedIds).toEqual([0]);
  expect(deriveRoomStructure(room([column({ category: 'structure.wall', width: 2, depth: 0.1, source: 'MANUAL', height: 1 })]), null).structures[0]?.kind).toBe('WALL');
  expect(deriveRoomStructure(room([column({ category: 'structure.half_wall' }), column({ visible: false })]), null).convertedIds).toEqual([]);
});
test.each([
  { height: 2.59 }, { position: { x: 2, y: 0.11, z: 2 } },
])('full-height fallback %j', (patch) => {
  expect(deriveRoomStructure(room([column(patch)]), null).candidates[0]?.reason).toBe('height');
});
test('size limits, door/window collisions and opt-outs keep objects', () => {
  const input = room([column({ width: 3.01 }), column({ category: 'structure.wall', width: 0.6, depth: 0.51 })]);
  expect(deriveRoomStructure(input, null).candidates.map((c) => c.reason)).toEqual(['size', 'size']);
  input.capturedObjects = [column({ position: { x: 1, y: 0, z: 0.2 } })];
  input.openings = [{ type: 'WINDOW', wallIndex: 0, offset: 0.5, width: 1, height: 1, sillHeight: 1, swing: 'NONE' }];
  expect(deriveRoomStructure(input, null).candidates[0]?.reason).toBe('opening');
  expect(deriveRoomStructure(room([column()]), null, [], [true]).convertedIds).toEqual([]);
});
test('one largest qualifying bulkhead, axis modulo quarter turns and width/depth swap', () => {
  expect(deriveRoomStructure(room(), null).ceilingAreas).toEqual([]);
  const input = room([bulkhead({ width: 3, rotationY: Math.PI / 6 }), bulkhead({ rotationY: Math.PI / 2 }), bulkhead({ width: 1 })]);
  const result = deriveRoomStructure(input, null);
  expect(result.convertedIds).toEqual([1]);
  expect(result.ceilingAreas[0]).toEqual({ id: 'c-0', x: 1.75, z: 1, width: 0.5, depth: 2, elevation: expect.closeTo(0.3) });
  expect(result.candidates.map((c) => c.reason)).toEqual(['rotation', undefined, 'bulkhead']);
  expect(deriveRoomStructure(input, null, [true, true, true], [false, true]).convertedIds).toEqual([2]);
  expect(deriveRoomStructure(room([bulkhead({ userCorrected: false })]), { objects: [{ classification: { key: 'structure.bulkhead', ruleId: 'S2', confidence: 'high' } }], openings: [] }).convertedIds).toEqual([0]);
});
test('ceiling edits re-evaluate full height and bulkhead drop/headroom', () => {
  const input = room([column({ height: 2.6 }), bulkhead()]);
  expect(deriveRoomStructure(input, null).convertedIds.sort()).toEqual([0, 1]);
  expect(deriveRoomStructure({ ...input, ceilingHeight: 2.8 }, null).convertedIds).toEqual([1]);
  const atLimit = room([bulkhead({ position: { x: 2, y: 1.8, z: 2 } })]);
  expect(deriveRoomStructure(atLimit, null).convertedIds).toEqual([0]);
  expect(deriveRoomStructure({ ...atLimit, ceilingHeight: 2.9 }, null).candidates[0]?.reason).toBe('drop');
  expect(deriveRoomStructure(room([bulkhead({ position: { x: 2, y: 1.7, z: 2 } })]), null).candidates[0]?.reason).toBe('headroom');
});
test('near-boundary columns nudge at most 3 cm plus 2 mm inset; larger errors and concave crossings fall back', () => {
  const result = deriveRoomStructure(room([column({ position: { x: 0.18, y: 0, z: 2 } })]), null);
  expect(result.structures[0]?.x).toBeCloseTo(0.202);
  expect(deriveRoomStructure(room([column({ position: { x: 0.169, y: 0, z: 2 } })]), null).candidates[0]?.reason).toBe('outside');
  const input = room([column({ position: { x: 1.8, y: 0, z: 3 } })]);
  input.floorPolygon = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]];
  expect(deriveRoomStructure(input, null).convertedIds).toEqual([0]);
  input.capturedObjects = [column({ position: { x: 3, y: 0, z: 3 } })];
  expect(deriveRoomStructure(input, null).convertedIds).toEqual([]);
});
test('20 cap prioritizes manual/confirmed, then area, and drops failures individually', () => {
  const objects = Array.from({ length: 22 }, (_, i) => column({ width: 0.2 + i / 100, userCorrected: false, source: 'MANUAL' }));
  objects.unshift(column({ width: 3.1 }));
  const result = deriveRoomStructure(room(objects), null);
  expect(result.structures).toHaveLength(20);
  expect(result.convertedIds).not.toContain(0);
  expect(result.convertedIds).not.toContain(1);
  expect(result.convertedIds).not.toContain(2);
  expect(result.candidates[0]?.reason).toBe('size');
});
test('manual removal remaps opt-outs and switches lock after save or during save', () => {
  useCaptureStore.setState({ input: room([column({ source: 'MANUAL' }), column(), bulkhead()]), meta: { objects: [{}, {}, {}], openings: [] }, objectEdited: [true, false, true], typeConfirmed: [true, false, true], structureOptOut: [false, true, false] });
  expect(removeObject(0)).toBe(true);
  expect(useCaptureStore.getState().structureOptOut).toEqual([true, false]);
  expect(useCaptureStore.getState().typeConfirmed).toEqual([false, true]);
  expect(useCaptureStore.getState().meta?.objects).toHaveLength(2);
  useCaptureStore.setState({ roomId: 'saved' });
  expect(setSaveAsStructure(0, true)).toBe(false);
  useCaptureStore.setState({ roomId: null, saving: true });
  expect(setSaveAsStructure(0, true)).toBe(false);
});
test('opening split recomputes the wall fallback live', () => {
  const input = room([column({ category: 'structure.wall', width: 1, depth: 0.1, position: { x: 1, y: 0, z: 0.5 } })]);
  input.openings = [{ type: 'WINDOW', wallIndex: 0, offset: 0.5, width: 2, height: 1, sillHeight: 1, swing: 'NONE' }];
  expect(deriveRoomStructure(input, null).convertedIds).toEqual([0]);
  useCaptureStore.setState({ input });
  expect(splitOpening(0, { doorSide: 'start', doorWidth: 1 })).toBe(true);
  // NONE swing has no arc; opening is on the boundary. An inward swing blocks the wall.
  const next = useCaptureStore.getState().input!;
  next.openings = next.openings.map((o) => o.type === 'DOOR' ? { ...o, swing: 'INWARD_LEFT' } : o);
  expect(deriveRoomStructure(next, null).candidates[0]?.reason).toBe('opening');
});
test('a converted column blocks placement using the same scene validator as a configurator column', () => {
  const input = room([column()]);
  const derived = deriveRoomStructure(input, null);
  const document: RoomDocument = { ...input, schemaVersion: 1, source: 'CAPTURE', originClass: 'A', openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: derived.structures, structureOpenings: [] };
  const scene = SceneDocumentSchema.parse({ schemaVersion: 1, roomId: 'r', items: [{ id: 'placed', productId: 'sofa', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }], floor: { key: 'oak' }, defaultWall: { key: 'white' }, walls: [], lighting: { mode: 'DAY', fixtureItemId: null } });
  const result = validateScene(document, scene, new Map([['sofa', { productId: 'sofa', width: 1, depth: 1, height: 1, anchorType: 'FLOOR' as const }]]), { skipWalkway: true });
  expect(result.issues.some((issue) => issue.code === 'STRUCTURE_COLLISION' && issue.itemIds.includes('placed'))).toBe(true);
});

test('a room scanned at 30 degrees normalizes bulkheads into the room axes and copies column yaw', () => {
  const raw = sampleScanV2();
  raw.objects = [
    { identifier: 'bulkhead', category: 'storage', confidence: 'high', story: 0, transform: captureTransform(2.5, 2.55, 2), dimensions: { x: 2, y: 0.3, z: 0.5 } },
    { identifier: 'column', category: 'storage', confidence: 'high', story: 0, transform: captureTransform(3, 1.35, 2, 0.2), dimensions: { x: 0.4, y: 2.7, z: 0.4 } },
  ];
  const angle = Math.PI / 6;
  for (const element of [...raw.walls, ...raw.doors, ...raw.windows, ...raw.openings, ...raw.objects, ...raw.floors]) {
    const m = element.transform;
    const x = m[12], z = m[14], yaw = Math.atan2(-m[2], m[0]);
    element.transform = captureTransform(x * Math.cos(angle) + z * Math.sin(angle), m[13], -x * Math.sin(angle) + z * Math.cos(angle), yaw + angle);
  }
  const { input, meta: normalizedMeta } = normalizeCapture(raw);
  input.capturedObjects[0] = { ...input.capturedObjects[0]!, category: 'structure.bulkhead' };
  input.capturedObjects[1] = { ...input.capturedObjects[1]!, category: 'structure.column', userCorrected: true };
  const result = deriveRoomStructure(input, normalizedMeta, [true, true]);
  expect(result.ceilingAreas).toHaveLength(1);
  expect(result.structures[0]?.rotationY).toBe(input.capturedObjects[1]!.rotationY);
  expect(result.structures[0]?.x).toBe(input.capturedObjects[1]!.position.x);
});

test('captured walls with the long side in depth keep their footprint while swapping dimensions', () => {
  const input = room([column({ category: 'structure.wall', width: 0.1, depth: 2, rotationY: 0.3 })]);
  const result = derive(input, null, [true]);
  expect(result.convertedIds).toEqual([0]);
  expect(result.structures[0]).toMatchObject({ kind: 'WALL', width: 2, depth: 0.1, rotationY: 0.3 + Math.PI / 2 });
});
test('hide/show and visibility-only Done do not confirm low-confidence column types', () => {
  useCaptureStore.setState({ input: room([column({ userCorrected: false })]), meta, typeConfirmed: [false] });
  setObjectVisible(0, false); setObjectVisible(0, true);
  let state = useCaptureStore.getState();
  expect(state.input!.capturedObjects[0]!.userCorrected).toBe(true);
  expect(derive(state.input!, state.meta, state.typeConfirmed).candidates[0]).toMatchObject({ enabled: false, reason: 'confirm' });
  applyObjectCorrection(0, { category: 'structure.column', visible: false });
  applyObjectCorrection(0, { category: 'structure.column', visible: true });
  state = useCaptureStore.getState();
  expect(derive(state.input!, state.meta, state.typeConfirmed).candidates[0]?.reason).toBe('confirm');
  expect(setSaveAsStructure(0, true)).toBe(true);
  state = useCaptureStore.getState();
  expect(state.typeConfirmed).toEqual([true]);
  expect(derive(state.input!, state.meta, state.typeConfirmed).convertedIds).toEqual([0]);
});
test('trusted manual parts can switch back on after the ceiling drops below the entered mark height', () => {
  const input = room([column({ source: 'MANUAL', height: 2.7 })]);
  useCaptureStore.setState({ input, structureOptOut: [true] });
  useCaptureStore.setState({ input: { ...input, ceilingHeight: 2.6 } });
  expect(setSaveAsStructure(0, true)).toBe(true);
  const state = useCaptureStore.getState();
  expect(state.structureOptOut).toEqual([false]);
  expect(state.typeConfirmed).toEqual([]); // No unnecessary object correction.
  expect(derive(state.input!, null, state.typeConfirmed, state.structureOptOut).convertedIds).toEqual([0]);
});
test('a corner column 3 cm out on both axes receives a 2 mm inset on each axis', () => {
  const result = derive(room([column({ position: { x: 0.17, y: 0, z: 0.17 } })]), null, [true]);
  expect(result.convertedIds).toEqual([0]);
  expect(result.structures[0]?.x).toBeCloseTo(0.202);
  expect(result.structures[0]?.z).toBeCloseTo(0.202);
});
test('rounded room geometry and 2 mm door-swing/opening clearance reject near-tangent parts', () => {
  const offset = Math.SQRT1_2 + 0.001 / Math.SQRT2;
  const input = room([column({ position: { x: 0.5 + offset + 0.2, y: 0, z: offset + 0.2 } })]);
  input.floorPolygon = [[-0.0004, -0.0004], [8.0004, -0.0004], [8.0004, 8.0004], [-0.0004, 8.0004]];
  input.openings = [{ type: 'DOOR', wallIndex: 0, offset: 0.5, width: 1, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' }];
  const s = { id: 's', kind: 'COLUMN' as const, shape: 'RECT' as const, x: input.capturedObjects[0]!.position.x, z: input.capturedObjects[0]!.position.z, width: 0.4, depth: 0.4, rotationY: 0 };
  expect(validateStructures({ ...input, raisedAreas: [], ceilingAreas: [], openings: [{ ...input.openings[0]!, id: 'o' }], structures: [s] })).toEqual([]);
  expect(derive(input, null, [true]).candidates[0]?.reason).toBe('opening');
  input.capturedObjects[0]!.position.x += 0.004;
  input.capturedObjects[0]!.position.z += 0.004;
  expect(derive(input, null, [true]).convertedIds).toEqual([0]);
  // The same clearance applies to the solid frame volume even with no swing arc.
  input.openings[0]!.swing = 'NONE';
  input.capturedObjects[0]!.position = { x: 1, y: 0, z: 0.261 };
  expect(derive(input, null, [true]).candidates[0]?.reason).toBe('opening');
});
test('the 20 cap keeps confirmed small parts ahead of larger unconfirmed S3 candidates', () => {
  const objects = Array.from({ length: 21 }, (_, i) => column({ width: i === 20 ? 2 : 0.2, depth: i === 20 ? 2 : 0.2, userCorrected: false }));
  const confirmed = objects.map((_, i) => i < 20);
  const result = derive(room(objects), null, confirmed);
  expect(result.convertedIds.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  expect(result.candidates[20]).toMatchObject({ enabled: false, reason: 'confirm' });
});

describe('P3-2g §6.1: scanned interior walls (hosts) in deriveRoomStructure', () => {
  // A host along z = 4 from the west wall (x 0–4), with a door at x 1.5–2.4.
  const host = { id: 'w-0', kind: 'WALL' as const, shape: 'RECT' as const, x: 2.001, z: 4, width: 3.998, depth: 0.1, rotationY: 0 };
  const door = { id: 'so-0', structureId: 'w-0', type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'NONE' as const };
  const withHost = (objects: ObjectInput[]): CaptureRoomInput => ({ ...room(objects), structures: [host], structureOpenings: [door] });
  test('a wall object covering a host is a duplicate', () => {
    const derived = deriveRoomStructure(withHost([column({ category: 'structure.wall', width: 3, depth: 0.12, position: { x: 2, y: 0, z: 4 } })]), null);
    expect(derived.candidates[0]).toMatchObject({ converted: false, reason: 'duplicate' });
    expect(derived.structures).toEqual([]);
  });
  test('a column in a host door is an opening conflict; one clear of it converts', () => {
    expect(deriveRoomStructure(withHost([column({ position: { x: 2, y: 0, z: 4 } })]), null).candidates[0]?.reason).toBe('opening');
    expect(deriveRoomStructure(withHost([column({ position: { x: 3.5, y: 0, z: 4 } })]), null).convertedIds).toEqual([0]);
  });
  test('the cap counts the hosts first and never returns them', () => {
    const hosts = Array.from({ length: 20 }, (_, k) => ({ ...host, id: `w-${k}`, x: 4, z: 0.3 + k * 0.35 }));
    const derived = derive({ ...room([column({ position: { x: 7, y: 0, z: 7 } })]), structures: hosts }, null, [true]);
    expect(derived.candidates[0]).toMatchObject({ converted: false, reason: 'limit' });
    expect(deriveRoomStructure(withHost([column({ position: { x: 6, y: 0, z: 6 } })]), null).structures.map((s) => s.id)).toEqual(['s-0']);
  });
  test('issues are filtered by id: an invalid host does not block a valid object', () => {
    const outside = { ...host, x: 9 };
    const derived = deriveRoomStructure({ ...room([column({ position: { x: 6, y: 0, z: 6 } })]), structures: [outside] }, null);
    expect(validateStructures({ floorPolygon: room().floorPolygon, ceilingHeight: 2.5, raisedAreas: [], ceilingAreas: [], openings: [], structures: [outside] })).not.toEqual([]);
    expect(derived.convertedIds).toEqual([0]);
  });
});
