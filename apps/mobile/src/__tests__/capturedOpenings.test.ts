import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { capturedWalls, rectangle, validateCapturedOpenings, validateOpenings } from '../rooms/configurator';
import { applyObjectCorrection, applyOpeningCorrection, discardCapture, removeOpening, reviewCapture, setObjectVisible, splitOpening, updateOpening, useCaptureStore } from '../capture/store';
import { sampleScanV2 } from '../capture/sample';
import type { CapturedOpening } from '../capture/openingEdits';

const polygon = rectangle(4, 3);
const window: CapturedOpening = { type: 'WINDOW', width: 2, height: 1.2, sillHeight: 0.8, wallIndex: 0, offset: 1, swing: 'NONE' };
const door: CapturedOpening = { ...window, type: 'DOOR', height: 2, sillHeight: 0 };
const issues = (opening: CapturedOpening) => validateCapturedOpenings(polygon, [opening], 2.7);

beforeEach(() => {
  discardCapture();
  reviewCapture(sampleScanV2(), true, 'Review');
  const state = useCaptureStore.getState();
  useCaptureStore.setState({ input: { ...state.input!, floorPolygon: polygon, openings: [door, window, { ...door, offset: 0 }] },
    meta: { objects: state.meta!.objects, openings: [{ confidence: 'high' }, { confidence: 'low' }, { confidence: 'medium' }] },
    openingEdited: [false, false, false] });
});

test('capture accepts unknown door swing and passages while configurator keeps its strict rule', () => {
  expect(issues(door)).toEqual([]);
  expect(issues({ ...door, type: 'OPENING' })).toEqual([]);
  expect(validateOpenings(polygon, [{ ...door, id: 'door' } as RoomOpening])).toEqual(['door']);
});
test.each([
  [{ wallIndex: 99 }, 'WALL'], [{ wallIndex: 0.5 }, 'WALL'], [{ width: NaN }, 'RANGE'],
  [{ width: 0.29 }, 'RANGE'], [{ height: 6.01 }, 'RANGE'], [{ offset: -1 }, 'RANGE'],
  [{ offset: 3 }, 'FIT'], [{ sillHeight: -0.1 }, 'RANGE'],
  [{ swing: 'INWARD_LEFT' }, 'SWING'],
] as const)('reports blocking %s / %s', (patch, reason) => {
  expect(issues({ ...window, ...patch })).toContainEqual({ index: 0, reason, blocking: true });
});
test('an elevated passage keeps its measured bottom (E22g) and vertically stacked openings do not overlap', () => {
  expect(issues({ ...window, type: 'OPENING', sillHeight: 1 })).toEqual([]);
  expect(validateCapturedOpenings(polygon, [{ ...door, sillHeight: 0, height: 2.1 }, { ...door, type: 'OPENING', sillHeight: 2.2, height: 0.4 }], 3)).toEqual([]);
  expect(validateCapturedOpenings(polygon, [{ ...door, sillHeight: 0, height: 2.1 }, { ...door, sillHeight: 1.5, height: 1 }], 3).filter((issue) => issue.reason === 'OVERLAP')).toHaveLength(2);
});
test('all four door directions are valid and unknown directions fail', () => {
  for (const swing of ['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'] as const) expect(issues({ ...door, swing })).toEqual([]);
  expect(issues({ ...door, swing: 'INVALID' as CapturedOpening['swing'] })).toContainEqual({ index: 0, reason: 'SWING', blocking: true });
});
test('count and overlaps block (P3-2f0), while ceiling excess only warns', () => {
  expect(validateCapturedOpenings(polygon, Array.from({ length: 21 }, () => window)).filter((issue) => issue.reason === 'COUNT')).toHaveLength(21);
  const warnings = validateCapturedOpenings(polygon, [window, { ...window, height: 3, offset: 1.1 }], 2.7);
  expect(warnings).toEqual(expect.arrayContaining([
    { index: 0, reason: 'OVERLAP', blocking: true }, { index: 1, reason: 'OVERLAP', blocking: true },
    { index: 1, reason: 'HEIGHT', blocking: false },
  ]));
  // The shared server tolerance: touching (or within 1e-6 m) passes; 2e-6 m of overlap blocks.
  for (const offset of [2, 2 - 0.5e-6]) expect(validateCapturedOpenings(polygon, [
    { ...window, width: 1, offset: 1 }, { ...window, width: 1, offset },
  ]).filter((issue) => issue.reason === 'OVERLAP')).toEqual([]);
  expect(validateCapturedOpenings(polygon, [{ ...window, width: 1, offset: 1 }, { ...window, width: 1, offset: 2 - 2e-6 }]))
    .toEqual([{ index: 1, reason: 'OVERLAP', blocking: true }, { index: 0, reason: 'OVERLAP', blocking: true }]);
  expect(validateCapturedOpenings(polygon, [window, { ...window, wallIndex: 2 }])).toEqual([]);
});
test('a correction that overlaps another opening is refused; the parts\' own issues decide, not unrelated ones', () => {
  // Opening 0: a door at 1..3 m on wall 0; opening 2: a door at 0..2 m on wall 2.
  const state = useCaptureStore.getState();
  useCaptureStore.setState({ input: { ...state.input!, openings: [door, { ...window, wallIndex: 1, offset: 0.5 }, { ...door, wallIndex: 2, offset: 0 }] } });
  const before = useCaptureStore.getState();
  expect(applyOpeningCorrection(1, { ...window, wallIndex: 2, offset: 1, width: 1 })).toBe(false);
  expect(applyOpeningCorrection(1, { ...window, wallIndex: 0, offset: 2.5, width: 1 })).toBe(false);
  expect(applyOpeningCorrection(1, { ...window, wallIndex: 1, offset: 0.4, width: 1.6 }, { doorWidth: 0.9, doorSide: 'end' })).toBe(true);
  expect(useCaptureStore.getState()).not.toBe(before);
  // Touching the door's end is fine.
  expect(applyOpeningCorrection(0, { ...window, wallIndex: 2, offset: 2, width: 1 })).toBe(true);
  // An unrelated overlap elsewhere does not block correcting another opening.
  const current = useCaptureStore.getState();
  useCaptureStore.setState({ input: { ...current.input!, openings: [{ ...door, wallIndex: 3, offset: 0 }, { ...door, wallIndex: 3, offset: 0.5 }, window] } });
  expect(applyOpeningCorrection(2, { ...window, width: 1.5 })).toBe(true);
  expect(applyOpeningCorrection(1, { ...door, wallIndex: 3, offset: 0.2, width: 1 })).toBe(false);
});
test('fit uses rounded polygon coordinates and the server 1e-6 tolerance', () => {
  const rounded: Vec2[] = [[0, 0], [4.00049, 0], [4.00049, 3], [0, 3]];
  expect(capturedWalls(rounded)[0]!.length).toBe(4);
  expect(validateCapturedOpenings(rounded, [{ ...window, offset: 2 + 0.0000009 }])).toEqual([]);
  expect(validateCapturedOpenings(rounded, [{ ...window, offset: 2 + 0.0000011 }])).toContainEqual({ index: 0, reason: 'FIT', blocking: true });
  const diagonal: Vec2[] = [[0.0004, 0.0004], [3.0004, 4.0004], [0.0004, 4.0004]];
  expect(capturedWalls(diagonal)[0]!.length).toBe(5);
});
test('update normalizes types and adjusts offsets for width/wall changes without moving the array', () => {
  updateOpening(1, { type: 'DOOR' });
  expect(useCaptureStore.getState().input!.openings[1]).toMatchObject({ type: 'DOOR', sillHeight: 0, swing: 'NONE' });
  updateOpening(1, { swing: 'OUTWARD_RIGHT' });
  updateOpening(1, { type: 'WINDOW', sillHeight: 1 });
  expect(useCaptureStore.getState().input!.openings[1]).toMatchObject({ type: 'WINDOW', sillHeight: 1, swing: 'NONE' });
  updateOpening(1, { type: 'OPENING' });
  expect(useCaptureStore.getState().input!.openings[1]).toMatchObject({ sillHeight: 0, swing: 'NONE' });
  updateOpening(1, { width: 3.5 });
  expect(useCaptureStore.getState().input!.openings[1]!.offset).toBe(0.5);
  updateOpening(1, { width: 1, wallIndex: 1 });
  expect(useCaptureStore.getState().input!.openings[1]!.offset).toBe(1);
  expect(useCaptureStore.getState().openingEdited).toEqual([false, true, false]);
  expect(useCaptureStore.getState().meta!.openings).toEqual([{ confidence: 'high' }, { confidence: 'low' }, { confidence: 'medium' }]);
});
test.each([
  ['WINDOW', 'start'], ['WINDOW', 'end'], ['OPENING', 'start'], ['OPENING', 'end'],
] as const)('split %s is contiguous on %s, preserves total width and existing doors/meta order', (type, doorSide) => {
  updateOpening(1, { type, offset: 2, width: 2, height: 3 });
  expect(splitOpening(1, { doorWidth: 0.9, doorSide })).toBe(true);
  const state = useCaptureStore.getState();
  const [first, pane, newDoor, last] = state.input!.openings;
  expect(first).toEqual(door);
  expect(last).toEqual({ ...door, offset: 0 });
  expect(pane!.type).toBe(type); expect(newDoor!.type).toBe('DOOR');
  expect(pane).toMatchObject({ sillHeight: type === 'OPENING' ? 0 : window.sillHeight, swing: 'NONE' });
  expect(pane!.width + newDoor!.width).toBeCloseTo(2);
  expect(newDoor!.height).toBeCloseTo(state.input!.ceilingHeight - 0.05);
  expect(newDoor).toMatchObject({ sillHeight: 0, swing: 'NONE', wallIndex: pane!.wallIndex });
  const sorted = [pane!, newDoor!].sort((a, b) => a.offset - b.offset);
  expect(sorted[0]!.offset).toBe(2);
  expect(sorted[0]!.offset + sorted[0]!.width).toBeCloseTo(sorted[1]!.offset);
  expect(sorted[1]!.offset + sorted[1]!.width).toBeCloseTo(4);
  expect(validateCapturedOpenings(polygon, [pane!, newDoor!], state.input!.ceilingHeight).filter((issue) => issue.reason === 'OVERLAP' || issue.blocking)).toEqual([]);
  expect(state.meta!.openings).toEqual([{ confidence: 'high' }, { confidence: 'low' }, { confidence: 'low' }, { confidence: 'medium' }]);
  expect(state.openingEdited).toEqual([false, true, true, false]);
  removeOpening(1);
  expect(useCaptureStore.getState().meta!.openings).toEqual([{ confidence: 'high' }, { confidence: 'low' }, { confidence: 'medium' }]);
  expect(useCaptureStore.getState().openingEdited).toEqual([false, true, false]);
});
test('split supports OPENING, minimum parts and decimal boundaries, and rejects under-minimum/count/invalid fits', () => {
  updateOpening(1, { type: 'OPENING', width: 0.6 });
  expect(splitOpening(1, { doorWidth: 0.3, doorSide: 'start' })).toBe(true);
  updateOpening(1, { width: 1.2 });
  expect(splitOpening(1, { doorWidth: 0.9, doorSide: 'end' })).toBe(true);
  const state = useCaptureStore.getState();
  for (const doorWidth of [0.2, 1, NaN]) expect(splitOpening(1, { doorWidth, doorSide: 'end' })).toBe(false);
  expect(useCaptureStore.getState()).toBe(state);
  updateOpening(1, { offset: 20 });
  expect(splitOpening(1, { doorWidth: 0.3, doorSide: 'end' })).toBe(false);
  useCaptureStore.setState({ input: { ...state.input!, openings: Array.from({ length: 20 }, () => window) } });
  expect(splitOpening(0, { doorWidth: 0.9, doorSide: 'end' })).toBe(false);
});
test.each([{ saving: true }, { roomId: 'saved' }])('guards all mutations with %s', (guard) => {
  useCaptureStore.setState(guard);
  const state = useCaptureStore.getState();
  expect(updateOpening(1, { width: 1 })).toBe(false);
  expect(removeOpening(1)).toBe(false);
  expect(splitOpening(1, { doorWidth: 0.9, doorSide: 'end' })).toBe(false);
  expect(applyOpeningCorrection(1, window)).toBe(false);
  expect(applyObjectCorrection(0, { category: 'structure.bulkhead', visible: false })).toBe(false);
  setObjectVisible(0, false);
  expect(useCaptureStore.getState()).toBe(state);
});
test('draft commit preserves a user-specified offset on a newly selected wall and failed split is atomic', () => {
  expect(applyOpeningCorrection(1, { ...window, wallIndex: 1, width: 1, offset: 0.2 })).toBe(true);
  expect(useCaptureStore.getState().input!.openings[1]!.offset).toBe(0.2);
  const state = useCaptureStore.getState();
  expect(applyOpeningCorrection(1, { ...window, width: 0.5 }, { doorWidth: 0.3, doorSide: 'end' })).toBe(false);
  expect(useCaptureStore.getState()).toBe(state);
  discardCapture();
  expect(useCaptureStore.getState().openingEdited).toEqual([]);
});
