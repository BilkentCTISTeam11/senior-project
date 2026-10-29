import { deriveLevel, deriveLevelCandidate, levelArea, type LevelState } from '../capture/levels';
import { deriveRoomStructure } from '../capture/structures';
import { applyObjectCorrection, discardCapture, removeObject, reviewCapture, splitOpening, setObjectVisible, updateLevel, useCaptureStore } from '../capture/store';
import { normalizeCapture } from '../capture/normalizeCapture';
import { sampleScanV2 } from '../capture/sample';
import { captureProbe } from '../test-utils/captureProbe';
import type { CaptureRoomInput } from '../capture/types';

type ObjectInput = CaptureRoomInput['capturedObjects'][number];
const step = (patch: Partial<ObjectInput> = {}): ObjectInput => ({ category: 'structure.stairs', rawCategory: 'stairs',
  width: 2, depth: 1, height: 0.4, position: { x: 2, y: 0, z: 0.5 }, rotationY: 0, visible: true, userCorrected: false, ...patch });
const room = (objects: ObjectInput[] = [step()]): CaptureRoomInput => ({ floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]], ceilingHeight: 2.7, openings: [], capturedObjects: objects });
const level: LevelState = { enabled: true, wallIndex: 0, along: 1, length: 2, depth: 1, elevation: 0.4 };
beforeEach(discardCapture);

test.each([
  [0, 1, 0, 2, 1], [1, 5, 1, 1, 2], [2, 3, 3, 2, 1], [3, 0, 1, 1, 2],
])('wall %i maps along from its start vertex to the min corner', (wallIndex, x, z, width, depth) => {
  expect(levelArea(room(), { ...level, wallIndex })).toEqual({ id: 'r-0', x, z, width, depth, elevation: 0.4 });
});
test('largest low stairs footprint defaults ON; quarter-turn tolerance swaps dimensions', () => {
  const input = room([step({ width: 0.5, depth: 0.1 }), step({ width: 1, depth: 2, rotationY: 94.9 * Math.PI / 180 })]);
  const candidate = deriveLevelCandidate(input, null)!;
  expect(candidate.level).toMatchObject({ enabled: true, sourceIndex: 1, along: 1, length: 2, depth: 1 });
  expect(deriveLevel(input, null, candidate.level).savedArea).toEqual({ id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 0.4 });
  input.capturedObjects[1]!.rotationY = 95.1 * Math.PI / 180;
  expect(deriveLevelCandidate(input, null)).toMatchObject({ source: 'manual', reason: 'rotation', level: { enabled: false } });
});
test('narrow step uses the longest wall/manual default OFF and preserves the hint height', () => {
  const input = room([step({ width: 1, depth: 0.3, height: 0.17, position: { x: 2, y: 0, z: 0.15 } })]);
  const candidate = deriveLevelCandidate(input, null)!;
  expect(candidate.level).toEqual({ enabled: false, wallIndex: 0, along: 0, length: 2, depth: 1, elevation: 0.17 });
  expect(deriveLevel(input, null, { ...candidate.level, enabled: true }).convertedIds).toEqual([]);
  input.capturedObjects.push(step({ width: 0.2, depth: 0.1, height: 0.25, position: { x: 3, y: 0, z: 0.05 } }));
  expect(deriveLevelCandidate(input, null)?.level.elevation).toBe(0.25); // The original hint's maximum height.
});
test('no floating platform guess, hidden/tall/below-floor stairs excluded, and no diagonal wall', () => {
  expect(deriveLevelCandidate(room([step({ position: { x: 2, y: 0, z: 2 } })]), null)).toMatchObject({ reason: 'wall', level: { enabled: false } });
  for (const object of [step({ visible: false }), step({ height: 0.6 }), step({ position: { x: 2, y: -1, z: 0.5 } })]) {
    expect(deriveLevelCandidate(room([object]), null)).toBeNull();
  }
  expect(levelArea({ ...room(), floorPolygon: [[0, 0], [4, 1], [3, 5], [-1, 4]] }, level)).toBeNull();
});
test('snaps the nearest wall within the survey tolerance and clamps the along range', () => {
  const gap = deriveLevelCandidate(room([step({ position: { x: 2, y: 0, z: 0.53 } })]), null)!;
  expect(gap.level).toMatchObject({ enabled: true, wallIndex: 0, along: 1, length: 2, depth: 1.03 });
  const inset = deriveLevelCandidate(room([step({ position: { x: 2, y: 0, z: 0.49 } })]), null)!;
  expect(inset.level).toMatchObject({ enabled: true, depth: 0.99 });
  const clamped = deriveLevelCandidate(room([step({ position: { x: 0.5, y: 0, z: 0.53 } })]), null)!;
  expect(clamped.level).toMatchObject({ wallIndex: 0, along: 0, length: 1.5, depth: 1.03 });
  expect(deriveLevel(room(), null, clamped.level).savedArea).toBeDefined();
  const pastEnd = deriveLevelCandidate(room([step({ position: { x: 7.5, y: 0, z: 0.53 } })]), null)!;
  expect(pastEnd).toMatchObject({ source: 'manual', level: { enabled: false } });
  // Both walls qualify near a corner; choose the closer wall line, not array order.
  expect(deriveLevelCandidate(room([step({ position: { x: 1.01, y: 0, z: 0.53 } })]), null)?.level.wallIndex).toBe(3);
  for (const z of [0.39, 0.66]) {
    expect(deriveLevelCandidate(room([step({ position: { x: 2, y: 0, z } })]), null)?.source).toBe('manual');
  }
});
test('live edits fix outside size, height and headroom without polygon clipping', () => {
  const input = room();
  expect(deriveLevel(input, null, { ...level, along: -0.05 })).toMatchObject({ reason: 'outside', savedArea: undefined, convertedIds: [] });
  expect(deriveLevel(input, null, { ...level, along: 0 }).savedArea).toBeDefined();
  expect(deriveLevel(input, null, { ...level, elevation: 1.01 }).reason).toBe('height');
  expect(deriveLevel(input, null, { ...level, elevation: 0.8 }).reason).toBeUndefined();
  expect(deriveLevel({ ...input, ceilingHeight: 2.5 }, null, { ...level, elevation: 0.8 }).reason).toBe('headroom');
  expect(deriveLevel(input, null, { ...level, length: NaN }).reason).toBe('size');
  expect(deriveLevel(input, null, { ...level, depth: 0 }).reason).toBe('size');
});
test('cm rounding remains within the mm-rounded L polygon, never clips across the notch', () => {
  const input = { ...room(), floorPolygon: [[0.0014, 0.0014], [6.0004, 0.0014], [6.0004, 2.0094], [2.0094, 2.0094], [2.0094, 6.0004], [0.0014, 6.0004]] as [number, number][] };
  const result = deriveLevel(input, null, { ...level, along: 0, length: 2.008, depth: 4 });
  expect(result.savedArea).toEqual({ id: 'r-0', x: 0.01, z: 0.01, width: 1.99, depth: 3.99, elevation: 0.4 });
  expect(deriveLevel(input, null, { ...level, length: 3, depth: 3 }).reason).toBe('outside');
});
test('platform wins over a conflicting bulkhead, columns use the platform floor without shifting y', () => {
  const input = room([step(), step({ category: 'structure.column', rawCategory: undefined, width: 0.4, depth: 0.4, height: 2.3, position: { x: 2, y: 0.4, z: 0.5 } }),
    step({ category: 'structure.bulkhead', rawCategory: undefined, height: 0.7, position: { x: 2, y: 2, z: 0.5 } })]);
  const raised = deriveLevel(input, null, deriveLevelCandidate(input, null)!.level).savedArea!;
  const derived = deriveRoomStructure(input, null, [true, true, true], [], raised);
  expect(derived.structures).toHaveLength(1);
  expect(derived.candidates.find((c) => c.index === 2)?.reason).toBe('headroom');
  expect(derived.ceilingAreas).toEqual([]);
  expect(deriveRoomStructure(input, null, [true, true, true]).ceilingAreas).toHaveLength(1);
  expect(input.capturedObjects[1]!.position.y).toBe(0.4);
});
test('state resets on normalization; source remaps on deletion, stays aligned on opening split and clears on retype', () => {
  const input = room([step({ source: 'MANUAL' }), step()]);
  input.openings = [{ type: 'WINDOW', wallIndex: 1, offset: 0, width: 2, height: 2, sillHeight: 0, swing: 'NONE' }];
  useCaptureStore.setState({ input, level: { ...level, sourceIndex: 1 } });
  expect(removeObject(0)).toBe(true);
  expect(useCaptureStore.getState().level?.sourceIndex).toBe(0);
  expect(splitOpening(0, { doorSide: 'start', doorWidth: 1 })).toBe(true);
  expect(useCaptureStore.getState().level?.sourceIndex).toBe(0);
  applyObjectCorrection(0, { category: 'office.chair', visible: true });
  expect(useCaptureStore.getState().level).toMatchObject({ sourceIndex: undefined, enabled: false });
  useCaptureStore.setState({ level });
  reviewCapture(sampleScanV2(), true, 'New scan');
  expect(useCaptureStore.getState().level).toBeNull();
  discardCapture();
  useCaptureStore.setState({ input, level: { ...level, sourceIndex: 0 } });
  input.capturedObjects[0] = step({ source: 'MANUAL' });
  expect(removeObject(0)).toBe(true);
  expect(useCaptureStore.getState().level).toMatchObject({ sourceIndex: undefined, enabled: false });
});
test('level switches/edits lock while saving and after room creation', () => {
  useCaptureStore.setState({ input: room(), level, saving: true });
  expect(updateLevel({ enabled: false })).toBe(false);
  useCaptureStore.setState({ saving: false, roomId: 'saved' });
  expect(updateLevel({ elevation: 0.5 })).toBe(false);
});
test('DEBUG floor evidence is ignored by normalization and never adds floorCandidates', () => {
  const raw = sampleScanV2();
  raw.probe = captureProbe();
  raw.floors.push({ ...raw.floors[0]!, transform: [...raw.floors[0]!.transform] });
  raw.floors[1]!.transform[13] += 0.4;
  const result = normalizeCapture(raw);
  expect(result.warnings).toContainEqual({ code: 'MULTIPLE_FLOORS', params: { count: 2 } });
  expect(result.meta).not.toHaveProperty('floorCandidates');
  expect(result.input).not.toHaveProperty('probe');
  expect(result.input).not.toHaveProperty('raisedAreas');
});

test('only covered source centres convert, including a hidden source', () => {
  const input = room();
  const candidate = deriveLevelCandidate(input, null)!.level;
  expect(deriveLevel(input, null, candidate).convertedIds).toEqual([0]);
  expect(deriveLevel(input, null, { ...candidate, wallIndex: 2 }).convertedIds).toEqual([]);
  expect(deriveLevel(input, null, { ...candidate, length: 0.5 }).convertedIds).toEqual([]);
  input.capturedObjects[0]!.visible = false;
  expect(deriveLevel(input, null, candidate).convertedIds).toEqual([0]);
});
test('both visibility actions preserve the platform, while retyping still clears its source', () => {
  const input = room();
  const level = deriveLevelCandidate(input, null)!.level;
  useCaptureStore.setState({ input, level });
  setObjectVisible(0, false);
  expect(useCaptureStore.getState().level).toEqual(level);
  applyObjectCorrection(0, { category: 'structure.stairs', visible: true });
  applyObjectCorrection(0, { category: 'structure.stairs', visible: false });
  expect(useCaptureStore.getState().level).toEqual(level);
  applyObjectCorrection(0, { category: 'office.chair', visible: false });
  expect(useCaptureStore.getState().level).toMatchObject({ enabled: false, sourceIndex: undefined });
});
test('a candidate appearing after normalization starts OFF and field edits preserve opt-in', () => {
  reviewCapture(sampleScanV2(), true, 'Retyped');
  useCaptureStore.setState({ input: room([step({ category: 'office.chair', rawCategory: 'chair' })]) });
  expect(useCaptureStore.getState().level).toBeNull();
  expect(applyObjectCorrection(0, { category: 'structure.stairs', visible: true })).toBe('changed');
  const state = useCaptureStore.getState();
  expect(deriveLevel(state.input!, state.meta, state.level).level).toMatchObject({ enabled: false, sourceIndex: 0 });
  expect(updateLevel({ depth: 1.1 })).toBe(true);
  expect(useCaptureStore.getState().level?.enabled).toBe(false);
  updateLevel({ enabled: true });
  expect(useCaptureStore.getState().level?.enabled).toBe(true);
});
test.each([
  [0.12, 0.4, 0.52], [-0.345, 0.4, 0.06], [0.8, 0.4, 1],
])('uses the top face as elevation, clamped to 2–100 cm (%s + %s)', (bottom, height, elevation) => {
  expect(deriveLevelCandidate(room([step({ height, position: { x: 2, y: bottom, z: 0.5 } })]), null)?.level.elevation).toBe(elevation);
});
