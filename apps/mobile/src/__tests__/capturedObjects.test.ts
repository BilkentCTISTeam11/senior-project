import { applyObjectCorrection, discardCapture, reviewCapture, setObjectVisible, useCaptureStore } from '../capture/store';
import { sampleScanV2 } from '../capture/sample';

jest.mock('@keyif/scene-schema', () => {
  const actual = jest.requireActual('@keyif/scene-schema');
  return { ...actual, getCaptureKeyDef: (key: string) => key === 'seating.retired_sofa'
    ? actual.getCaptureKeyDef('seating.sofa') : actual.getCaptureKeyDef(key) };
});

beforeEach(() => reviewCapture(sampleScanV2(), true, 'Objects'));
afterEach(discardCapture);

test('builds and clears an edited flag per retained object, with no grouping or reordering', () => {
  expect(useCaptureStore.getState().objectEdited).toEqual([false, false]);
  setObjectVisible(1, false);
  expect(useCaptureStore.getState().objectEdited).toEqual([false, true]);
  const state = useCaptureStore.getState();
  setObjectVisible(1, false);
  expect(useCaptureStore.getState()).toBe(state);
  discardCapture();
  expect(useCaptureStore.getState().objectEdited).toEqual([]);
});

test('Done applies type and visibility atomically, keeps rawCategory/geometry/meta/hints and marks only that object', () => {
  const before = useCaptureStore.getState();
  const object = before.input!.capturedObjects[0]!;
  const listener = jest.fn();
  const unsubscribe = useCaptureStore.subscribe(listener);
  expect(applyObjectCorrection(0, { category: ' STRUCTURE.BULKHEAD ', visible: false })).toBe('changed');
  unsubscribe();
  expect(listener).toHaveBeenCalledTimes(1);
  const state = useCaptureStore.getState();
  expect(state.input!.capturedObjects[0]).toEqual({ ...object, category: 'structure.bulkhead', visible: false, userCorrected: true });
  expect(state.input!.capturedObjects[1]).toBe(before.input!.capturedObjects[1]);
  expect(state.input!.capturedObjects).toHaveLength(before.input!.capturedObjects.length);
  expect(state.meta).toBe(before.meta);
  expect(state.hints).toBe(before.hints);
  expect(state.objectEdited).toEqual([true, false]);
});

test('Done with the current key and unchanged visibility preserves the entire state reference', () => {
  const state = useCaptureStore.getState();
  const object = state.input!.capturedObjects[0]!;
  expect(applyObjectCorrection(0, { category: object.category.toUpperCase(), visible: object.visible })).toBe('unchanged');
  expect(useCaptureStore.getState()).toBe(state);
  expect(object.userCorrected).toBe(false);
});

test('Confirm commits unchanged key and visibility, marks only that row, preserves geometry/meta/hints', () => {
  const before = useCaptureStore.getState();
  const original = before.input!.capturedObjects[0]!;
  expect(applyObjectCorrection(0, { category: original.category, visible: true, confirm: true })).toBe('changed');
  const state = useCaptureStore.getState();
  expect(state.input!.capturedObjects[0]).toEqual({ ...original, userCorrected: true });
  expect(state.objectEdited).toEqual([true, false]);
  expect(state.meta).toBe(before.meta);
  expect(state.hints).toBe(before.hints);
  expect(state.input!.capturedObjects[1]).toBe(before.input!.capturedObjects[1]);
});

test.each([{ saving: true }, { roomId: 'saved' }])('Confirm respects guard %p', (patch) => {
  useCaptureStore.setState(patch);
  const before = useCaptureStore.getState();
  expect(applyObjectCorrection(0, { category: before.input!.capturedObjects[0]!.category, visible: false, confirm: true })).toBe(false);
  expect(useCaptureStore.getState()).toBe(before);
});

test.each(['hob', 'seating.retired_sofa', 'a..b', 'foo.bar', 'openings', 'surfaces.floor.wood'])('rejects non-live/alias/opening/surface key %s without a partial hide', (category) => {
  const state = useCaptureStore.getState();
  expect(applyObjectCorrection(0, { category, visible: false })).toBe(false);
  expect(useCaptureStore.getState()).toBe(state);
});

test.each([-1, 100, 0.5, NaN])('rejects invalid object index %s', (index) => {
  const state = useCaptureStore.getState();
  expect(applyObjectCorrection(index, { category: 'storage', visible: false })).toBe(false);
  setObjectVisible(index, false);
  expect(useCaptureStore.getState()).toBe(state);
});

test.each(['FLOOR', 'WALL'] as const)('keeps only an allowed explicit %s anchor and defaults a missing source on retype', (anchor) => {
  const before = useCaptureStore.getState();
  const object = { ...before.input!.capturedObjects[0]!, source: undefined, anchor };
  useCaptureStore.setState({ input: { ...before.input!, capturedObjects: [object, before.input!.capturedObjects[1]!] } });
  expect(applyObjectCorrection(0, { category: 'office.chair', visible: true })).toBe('changed');
  const next = useCaptureStore.getState().input!.capturedObjects[0]!;
  expect(next).toMatchObject({ category: 'office.chair', rawCategory: object.rawCategory, source: 'ROOMPLAN', userCorrected: true });
  if (anchor === 'FLOOR') expect(next.anchor).toBe('FLOOR');
  else expect(next).not.toHaveProperty('anchor');
});

test('visibility-only correction keeps a valid explicit anchor and never derives one', () => {
  const before = useCaptureStore.getState();
  const object = { ...before.input!.capturedObjects[0]!, anchor: 'FLOOR' as const };
  useCaptureStore.setState({ input: { ...before.input!, capturedObjects: [object] }, objectEdited: [false] });
  expect(applyObjectCorrection(0, { category: object.category, visible: false })).toBe('changed');
  expect(useCaptureStore.getState().input!.capturedObjects[0]).toEqual({ ...object, visible: false, userCorrected: true });
  expect(useCaptureStore.getState().objectEdited).toEqual([true]);
  expect(applyObjectCorrection(0, { category: 'unknown', visible: true })).toBe('changed');
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.anchor).toBe('FLOOR');
});

test('legacy label Done without a type change preserves the state reference, with visibility edits still supported', () => {
  const before = useCaptureStore.getState();
  const object = { ...before.input!.capturedObjects[0]!, category: 'sofa' };
  delete object.rawCategory;
  useCaptureStore.setState({ input: { ...before.input!, capturedObjects: [object] }, objectEdited: [false] });
  const state = useCaptureStore.getState();
  expect(applyObjectCorrection(0, { category: 'sofa', visible: true })).toBe('unchanged');
  expect(useCaptureStore.getState()).toBe(state);
  expect(state.objectEdited).toEqual([false]);
  expect(object.userCorrected).toBe(false);
  expect(applyObjectCorrection(0, { category: 'sofa', visible: false })).toBe('changed');
  expect(useCaptureStore.getState().input!.capturedObjects[0]).toEqual({ ...object, visible: false, userCorrected: true });
});
