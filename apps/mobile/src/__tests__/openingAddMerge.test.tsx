import { fireEvent, render } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { entranceOpeningIndex as entranceIndex, isEntranceOpening as entranceCandidate, type Vec2 } from '@keyif/scene-schema';
import { addStateOnWall, OpeningEditor, OpeningList, OpeningWallPicker, type ReviewOpening } from '../capture/OpeningList';
import {
  breaksConnection, mergeReviewOpenings, newReviewOpening, placeOnWall, RESIZE_ANCHORS, resizeAnchored, type CapturedOpening, type ResizeAnchor,
} from '../capture/openingEdits';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { rectangle, roomDocument, wallAtPoint, wallHitAtPoint } from '../rooms/configurator';
import i18n from '../i18n';

const tapHandlers: { onEnd?: (event: { x: number; y: number }, success: boolean) => void } = {};
jest.mock('react-native-gesture-handler', () => {
  const gesture: object = new Proxy({}, {
    get: (_target, prop) => prop === 'onEnd'
      ? (callback: typeof tapHandlers.onEnd) => { tapHandlers.onEnd = callback; return gesture; }
      : () => gesture,
  });
  return { Gesture: { Tap: () => gesture, Pinch: () => gesture, Pan: () => gesture, Simultaneous: () => gesture },
    GestureDetector: jest.requireActual('react-native').View };
});
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { createAnimatedComponent: (component: unknown) => component },
  useAnimatedProps: (callback: () => unknown) => callback(),
  useSharedValue: (value: number | boolean) => ({ value, get() { return this.value; }, set(next: number | boolean) { this.value = next; } }),
}));

const polygon = rectangle(5, 4);
const input = { floorPolygon: polygon, ceilingHeight: 2.6 };
const window: CapturedOpening = { type: 'WINDOW', width: 1, height: 1.2, sillHeight: 1, wallIndex: 0, offset: 0.5, swing: 'NONE' };
const door: CapturedOpening = { type: 'DOOR', width: 1.4, height: 2.1, sillHeight: 0, wallIndex: 0, offset: 1.6, swing: 'INWARD_LEFT' };

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

type Screen = Awaited<ReturnType<typeof render>>;
const pick = async (screen: Screen, testID: string, value: string) => {
  await fireEvent.press(screen.getByTestId(testID));
  await fireEvent.press(screen.getByTestId(`${testID}-option-${value}`));
};
function renderEditor(props: Partial<Parameters<typeof OpeningEditor>[0]> & { openings: ReviewOpening[] }) {
  const onApply = jest.fn(() => true), onRemove = jest.fn(() => true), onMerge = jest.fn(() => true), onAdd = jest.fn(() => true);
  const onAnnounce = jest.fn(), onClose = jest.fn();
  return render(<OpeningEditor polygon={polygon} ceilingHeight={2.6} index={0} disabled={false} onApply={onApply} onRemove={onRemove}
    onMerge={onMerge} onAdd={onAdd} onAnnounce={onAnnounce} onClose={onClose} {...props} />)
    .then((screen) => ({ screen, onApply, onRemove, onMerge, onAdd, onAnnounce, onClose }));
}

describe('resizeAnchored (P3-2f §5.3)', () => {
  const base = { ...window, offset: 1, width: 1.67 };
  test.each([['start', 1], ['centre', 1 - 0.235], ['end', 1 - 0.47]] as const)('%s keeps its edge', (anchor, offset) => {
    const resized = resizeAnchored(base, 2.14, anchor, 5);
    expect(resized.width).toBe(2.14);
    expect(resized.offset).toBeCloseTo(offset, 9);
  });
  test('clamped at both wall ends; wider than the wall stays at 0', () => {
    expect(resizeAnchored({ ...window, offset: 0.1 }, 1.5, 'centre', 5).offset).toBe(0);
    expect(resizeAnchored({ ...window, offset: 3.9 }, 1.5, 'centre', 5).offset).toBe(3.5);
    expect(resizeAnchored({ ...window, offset: 3.9 }, 1.5, 'start', 5).offset).toBe(3.5);
    expect(resizeAnchored({ ...window, offset: 0.2 }, 1.5, 'end', 5).offset).toBe(0);
    expect(resizeAnchored({ ...window, offset: 2 }, 6, 'centre', 5)).toMatchObject({ offset: 0, width: 6 });
  });
  test('an empty or partial width keeps the base offset', () => {
    expect(resizeAnchored(base, Number.NaN, 'end', 5)).toMatchObject({ offset: 1 });
  });
  test('an unknown wall length (NaN) leaves the offset unclamped', () => {
    expect(resizeAnchored(base, 2.14, 'centre', Number.NaN).offset).toBeCloseTo(0.765, 9);
    expect(resizeAnchored({ ...window, offset: 0.1 }, 1.5, 'centre', Number.NaN).offset).toBeCloseTo(-0.15, 9);
  });

  const typeWidth = async (screen: Screen, ...texts: string[]) => {
    for (const text of texts) await fireEvent.changeText(screen.getByTestId('capture-opening-width'), text);
  };
  test.each(RESIZE_ANCHORS)('in the editor, "1,67" → "" → "2,14" with the %s anchor equals typing 2,14 at once', async (anchor) => {
    const opening = { ...window, offset: 1, width: 1.67 };
    const run = async (...texts: string[]) => {
      const { screen, onApply } = await renderEditor({ openings: [opening] });
      if (anchor !== 'centre') await pick(screen, 'capture-opening-anchor', anchor);
      await typeWidth(screen, ...texts);
      await fireEvent.press(screen.getByTestId('capture-opening-done'));
      return (onApply.mock.calls[0] as unknown as [number, CapturedOpening[]])[1][0]!;
    };
    const stepped = await run('1,67', '', '2,14');
    const direct = await run('2,14');
    expect(stepped).toEqual(direct);
    expect(stepped.offset).toBeCloseTo(resizeAnchored(opening, 2.14, anchor as ResizeAnchor, 5).offset, 9);
  });
  test('the anchor choice defaults to Centre and its options are radios', async () => {
    const { screen } = await renderEditor({ openings: [window] });
    expect(screen.getByTestId('capture-opening-anchor').props.accessibilityLabel).toBe('Centre, Keep fixed when resizing');
    await fireEvent.press(screen.getByTestId('capture-opening-anchor'));
    expect(screen.getAllByRole('radio').map((radio) => [radio.props.testID, radio.props.accessibilityState.selected])).toEqual([
      ['capture-opening-anchor-option-start', false], ['capture-opening-anchor-option-centre', true], ['capture-opening-anchor-option-end', false],
    ]);
  });
  test('change the wall, then the width: centred on the new wall, not from the old offset', async () => {
    const { screen, onApply } = await renderEditor({ openings: [window] });
    await pick(screen, 'capture-opening-wall', '1');
    await typeWidth(screen, '2');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    // Wall 2 is 4 m: centred at 1.5 for 1 m, then 2 m around the same centre.
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ wallIndex: 1, width: 2, offset: 1 })], undefined);
  });
  test('an offset edit re-bases the width', async () => {
    const { screen, onApply } = await renderEditor({ openings: [window] });
    await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '2');
    await typeWidth(screen, '1.5');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ width: 1.5, offset: 1.75 })], undefined);
  });
  test('an anchor change re-bases the width', async () => {
    const { screen, onApply } = await renderEditor({ openings: [{ ...window, offset: 1 }] });
    await typeWidth(screen, '2');
    await pick(screen, 'capture-opening-anchor', 'start');
    await typeWidth(screen, '1');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    // Centre: 2 m from offset 1 → 0.5; then the start edge 0.5 stays (not the original 1).
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ width: 1, offset: 0.5 })], undefined);
  });
});

describe('FloorPlanCanvas onWall(index, along) (P3-2f §5.3)', () => {
  test('wallHitAtPoint projects the tap onto the nearest wall and clamps it to the wall', () => {
    const rect = rectangle(4, 3);
    expect(wallHitAtPoint(rect, [1.3, 0.1], 0.2)).toEqual({ index: 0, along: 1.3 });
    expect(wallHitAtPoint(rect, [3.5, 3.05], 0.2)!.index).toBe(2);
    expect(wallHitAtPoint(rect, [3.5, 3.05], 0.2)!.along).toBeCloseTo(0.5, 9);
    // Past a corner the projection is clamped onto whichever wall is hit: the corner is 0 on wall 1, 3 m on wall 4.
    const corner = wallHitAtPoint(rect, [-0.1, -0.1], 0.2)!;
    expect(corner).toEqual(corner.index === 0 ? { index: 0, along: 0 } : { index: 3, along: 3 });
    const end = wallHitAtPoint(rect, [4.1, -0.05], 0.2)!;
    expect(end).toEqual(end.index === 0 ? { index: 0, along: 4 } : { index: 1, along: 0 });
    expect(wallHitAtPoint(rect, [2, 1.5], 0.2)).toBeUndefined();
    expect(wallAtPoint(rect, [1.3, 0.1], 0.2)).toBe(0);
  });
  test('a tap on a closed plan calls onWall with the wall and the projected distance', async () => {
    const onWall = jest.fn();
    await render(<FloorPlanCanvas document={roomDocument(rectangle(4, 3), 2.7, [])} onWall={onWall} />);
    // 360 pt wide canvas: plan (1, -0.05) and (3.5, 3) in screen points.
    tapHandlers.onEnd!({ x: 134.766, y: 73.887 }, true);
    tapHandlers.onEnd!({ x: 247.851, y: 211.851 }, true);
    tapHandlers.onEnd!({ x: 190, y: 140 }, true);
    expect(onWall).toHaveBeenCalledTimes(2);
    expect(onWall.mock.calls[0][0]).toBe(0);
    expect(onWall.mock.calls[0][1]).toBeCloseTo(1, 3);
    expect(onWall.mock.calls[1][0]).toBe(2);
    expect(onWall.mock.calls[1][1]).toBeCloseTo(0.5, 3);
  });
});

describe('add (P3-2f §5.3)', () => {
  const blocker: CapturedOpening = { ...window, offset: 1.5, width: 1.2 };
  test('a door centred on the tap, clamped to the wall', () => {
    expect(newReviewOpening(input, [], 0, 'opening', 2)).toEqual({
      wallIndex: 0, type: 'DOOR', kind: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.55, swing: 'NONE',
    });
    expect(newReviewOpening(input, [], 0, 'opening', 4.95)!.offset).toBeCloseTo(4.1, 9);
    expect(newReviewOpening(input, [], 0, 'opening', 0)!.offset).toBe(0);
    expect(newReviewOpening({ ...input, ceilingHeight: 2.1 }, [], 0, 'opening', 2)!.height).toBeCloseTo(2.05, 9);
  });
  test('nudged to the nearest free spot when the tap would overlap', () => {
    expect(newReviewOpening(input, [blocker], 0, 'opening', 2)!.offset).toBeCloseTo(0.6, 9);
    expect(newReviewOpening(input, [blocker], 0, 'opening', 2.5)!.offset).toBeCloseTo(2.7, 9);
    // Another wall's openings do not count.
    expect(newReviewOpening(input, [{ ...blocker, wallIndex: 1 }], 0, 'opening', 2)!.offset).toBeCloseTo(1.55, 9);
  });
  test('without a tap, centred in the largest free span', () => {
    expect(newReviewOpening(input, [blocker], 0, 'opening')!.offset).toBeCloseTo(3.4, 9);
    expect(newReviewOpening(input, [], 1, 'opening')!.offset).toBeCloseTo(1.55, 9);
  });
  test('no space: null, and the add step says so', () => {
    const full: CapturedOpening = { ...window, offset: 0, width: 4.5 };
    expect(placeOnWall(polygon, [full], 0, 0.9)).toBeNull();
    expect(newReviewOpening(input, [full], 0, 'opening', 1)).toBeNull();
    expect(addStateOnWall(input, [full], 'opening', 0, 1)).toEqual({ mode: 'opening', noRoomWall: 0 });
    // 0.5 m left at the end is too narrow for 0.9 m; the 0.9 m gap fits exactly (touching).
    expect(placeOnWall(polygon, [{ ...window, offset: 0, width: 4.1 }], 0, 0.9)).toBeCloseTo(4.1, 9);
  });
  test('a passage gets ceiling − 0.05', () => {
    expect(newReviewOpening(input, [], 2, 'passage', 2)).toMatchObject({ type: 'OPENING', kind: 'PASSAGE', height: 2.55, sillHeight: 0, swing: 'NONE' });
  });
  test('add is disabled at 20 openings with the COUNT text', async () => {
    const onAddStart = jest.fn();
    const twenty = Array.from({ length: 20 }, (_, i): ReviewOpening => ({ ...window, wallIndex: i % 4, offset: Math.floor(i / 4) * 0.8, width: 0.4, kind: 'WINDOW' }));
    const screen = await render(<OpeningList openings={twenty} issues={[]} disabled={false} onSelect={jest.fn()} onAddStart={onAddStart} />);
    expect(screen.getByTestId('capture-opening-add').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-opening-add-passage').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-opening-add-full').props.children).toBe(i18n.t('capture.openings.reasons.COUNT'));
    const fewer = await render(<OpeningList openings={twenty.slice(1)} issues={[]} disabled={false} onSelect={jest.fn()} onAddStart={onAddStart} />);
    await fireEvent.press(fewer.getByTestId('capture-opening-add-passage'));
    expect(onAddStart).toHaveBeenCalledWith('passage');
    expect(fewer.queryByTestId('capture-opening-add-full')).toBeNull();
  });
  test('the wall step lists every wall and shows "no room" as an alert', async () => {
    const onPick = jest.fn();
    const screen = await render(<OpeningWallPicker polygon={polygon} mode="opening" noRoomWall={0} disabled={false} onPick={onPick} onCancel={jest.fn()} />);
    expect(screen.getByRole('header', { name: 'Choose the wall' })).toBeTruthy();
    expect(screen.getByText('Tap a wall on the plan or choose one from the list.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wall 2 · 4.00 m' }).props.testID).toBe('capture-opening-add-wall-1');
    expect(screen.getByText('Wall 1 · 5.00 m')).toBeTruthy();
    expect(screen.getByTestId('capture-opening-add-error').props).toMatchObject({ accessibilityRole: 'alert', children: 'There is no room for a new opening on this wall.' });
    await fireEvent.press(screen.getByTestId('capture-opening-add-wall-3'));
    expect(onPick).toHaveBeenCalledWith(3);
  });
  test('"no room" is announced again for each wall without room', async () => {
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    try {
      const props = { polygon, mode: 'opening' as const, disabled: false, onPick: jest.fn(), onCancel: jest.fn() };
      const count = () => speak.mock.calls.filter(([text]) => text === i18n.t('capture.openings.noRoom')).length;
      const screen = await render(<OpeningWallPicker {...props} noRoomWall={0} />);
      const first = count();
      expect(first).toBeGreaterThanOrEqual(1);
      await screen.rerender(<OpeningWallPicker {...props} noRoomWall={0} />);
      expect(count()).toBe(first);
      await screen.rerender(<OpeningWallPicker {...props} noRoomWall={2} />);
      expect(count()).toBe(first + 1);
    } finally {
      speak.mockRestore();
    }
  });
  test('the add editor appends through onAdd, announces it and has no hide, split or merge', async () => {
    const adding = newReviewOpening(input, [window], 0, 'opening', 3)!;
    const { screen, onAdd, onApply, onAnnounce, onClose } = await renderEditor({ openings: [window], adding, index: 1 });
    expect(screen.getByRole('header', { name: 'Add opening' })).toBeTruthy();
    expect(screen.queryByTestId('capture-opening-hide')).toBeNull();
    expect(screen.queryByTestId('capture-opening-split')).toBeNull();
    expect(screen.queryByTestId(/^capture-opening-merge-/)).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ ...adding, kind: 'DOOR' }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onAnnounce).toHaveBeenCalledWith('Opening added: Door, Wall 1');
    expect(onClose).toHaveBeenCalled();
  });
  test('the add editor blocks an overlap with an existing opening', async () => {
    const adding = { ...newReviewOpening(input, [], 0, 'opening', 1)! };
    const { screen, onAdd } = await renderEditor({ openings: [window], adding, index: 1 });
    expect(screen.getByTestId('capture-opening-error').props.children).toContain(i18n.t('capture.openings.reasons.OVERLAP'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).not.toHaveBeenCalled();
  });
  test('a window kind before any measure is edited takes the window defaults, around the same centre', async () => {
    const adding = newReviewOpening(input, [], 0, 'opening', 2.5)!;
    const { screen, onAdd } = await renderEditor({ openings: [], adding, index: 0 });
    await pick(screen, 'capture-opening-kind', 'WINDOW');
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.20');
    expect(screen.getByTestId('capture-opening-sill').props.value).toBe('0.90');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ type: 'WINDOW', kind: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.9 }));
  });
  test('a measure edited by hand is kept on a kind change', async () => {
    const adding = newReviewOpening(input, [], 0, 'opening', 2.5)!;
    const { screen, onAdd } = await renderEditor({ openings: [], adding, index: 0 });
    await fireEvent.changeText(screen.getByTestId('capture-opening-height'), '2');
    await pick(screen, 'capture-opening-kind', 'SLIDING_DOOR');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ kind: 'SLIDING_DOOR', width: 0.9, height: 2 }));
  });
  test('a window kind whose default width does not fit keeps the width but takes the window height and sill', async () => {
    // Free spans of 1.0 m and 0.9 m: the 1.20 m window fits nowhere.
    const others: CapturedOpening[] = [{ ...window, offset: 1, width: 3.1 }];
    const adding = newReviewOpening(input, others, 0, 'opening', 0.5)!;
    const { screen, onAdd } = await renderEditor({ openings: others, adding, index: 1 });
    await pick(screen, 'capture-opening-kind', 'WINDOW');
    expect(screen.getByTestId('capture-opening-height').props.value).toBe('1.20');
    expect(screen.getByTestId('capture-opening-sill').props.value).toBe('0.90');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ type: 'WINDOW', width: 0.9, offset: adding.offset, height: 1.2, sillHeight: 0.9 }));
  });
});

describe('passage (P3-2f §5.3)', () => {
  test('the whole-wall toggle sets offset 0 and the wall length; off restores the span', async () => {
    const adding = newReviewOpening(input, [], 1, 'passage', 2)!;
    const { screen, onAdd } = await renderEditor({ openings: [window], adding, index: 1 });
    expect(screen.getByRole('header', { name: 'Turn part of a wall into a passage' })).toBeTruthy();
    expect(screen.getByText(i18n.t('capture.openings.passageHelp'))).toBeTruthy();
    expect(screen.getByTestId('capture-opening-height').props.value).toBe('2.55');
    const toggle = screen.getByTestId('capture-opening-whole-wall');
    expect(toggle.props.accessibilityState).toEqual({ checked: false, disabled: false });
    await fireEvent.press(toggle);
    expect(screen.getByTestId('capture-opening-whole-wall').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('4.00');
    await fireEvent.press(screen.getByTestId('capture-opening-whole-wall'));
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('0.90');
    await fireEvent.press(screen.getByTestId('capture-opening-whole-wall'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ wallIndex: 1, type: 'OPENING', kind: 'PASSAGE', offset: 0, width: 4, height: 2.55, sillHeight: 0 }));
  });
  test('the toggle is disabled with a message on a wall with other openings', async () => {
    const adding = newReviewOpening(input, [window], 0, 'passage')!;
    const { screen } = await renderEditor({ openings: [window], adding, index: 1 });
    expect(screen.getByTestId('capture-opening-whole-wall').props.accessibilityState).toEqual({ checked: false, disabled: true });
    expect(screen.getByTestId('capture-opening-whole-wall-blocked').props.children).toBe(i18n.t('capture.openings.wholeWallBlocked'));
    expect(screen.getByTestId('capture-opening-whole-wall').props.accessibilityHint).toBe(i18n.t('capture.openings.wholeWallBlocked'));
    await pick(screen, 'capture-opening-wall', '2');
    expect(screen.getByTestId('capture-opening-whole-wall').props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId('capture-opening-whole-wall').props.accessibilityHint).toBeUndefined();
    expect(screen.queryByTestId('capture-opening-whole-wall-blocked')).toBeNull();
  });
  test('a whole-wall passage over 6 m is a RANGE error', async () => {
    const long: Vec2[] = rectangle(7, 4);
    const adding = newReviewOpening({ floorPolygon: long, ceilingHeight: 2.6 }, [], 0, 'passage')!;
    const screen = await render(<OpeningEditor polygon={long} ceilingHeight={2.6} openings={[]} index={0} adding={adding} disabled={false}
      onApply={jest.fn()} onRemove={jest.fn()} onAdd={jest.fn()} onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('capture-opening-whole-wall'));
    expect(screen.getByTestId('capture-opening-error').props.children).toContain(i18n.t('capture.openings.reasons.RANGE'));
    expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(true);
  });
  test('editing an existing passage shows the toggle too; other kinds do not', async () => {
    const passage: ReviewOpening = { ...window, type: 'OPENING', sillHeight: 0, wallIndex: 2, offset: 1, kind: 'PASSAGE' };
    const { screen, onApply } = await renderEditor({ openings: [passage] });
    await fireEvent.press(screen.getByTestId('capture-opening-whole-wall'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ offset: 0, width: 5 })], undefined);
    const other = await renderEditor({ openings: [window] });
    expect(other.screen.queryByTestId('capture-opening-whole-wall')).toBeNull();
  });
});

describe('merge (P3-2f §5.3)', () => {
  const a: ReviewOpening = { ...window, id: 'a', captureConfidence: 'medium' };
  const b: ReviewOpening = { ...door, id: 'b', captureConfidence: 'low' };
  test('span, sill, height = max(top) − min(sill), kind and type of the wider one, swing NONE, no capture confidence', () => {
    const result = mergeReviewOpenings(input, [a, b], 0, 1);
    expect(result).toEqual({ ok: true, index: 0, removed: 1, opening: expect.anything(), openings: [expect.anything()] });
    if (!result.ok) return;
    expect(result.opening).toEqual({ id: 'a', wallIndex: 0, type: 'DOOR', kind: 'DOOR', offset: 0.5, width: 2.5, sillHeight: 0,
      height: 2.2, swing: 'NONE' });
    expect(result.openings[0]).toBe(result.opening);
  });
  test('width and height are rounded down to millimetres', () => {
    const result = mergeReviewOpenings(input, [{ ...a, offset: 0.5000004, width: 0.9999993 }, { ...b, height: 2.10049 }], 0, 1);
    expect(result.ok && [result.opening.width, result.opening.height]).toEqual([2.499, 2.2]);
    const tall = mergeReviewOpenings(input, [{ ...a, height: 1.1 }, { ...b, height: 2.1234567 }], 0, 1);
    expect(tall.ok && tall.opening.height).toBe(2.123);
  });
  test('the top is capped at the ceiling', () => {
    const result = mergeReviewOpenings(input, [{ ...a, height: 1.8 }, b], 1, 0);
    expect(result.ok && result.opening.height).toBe(2.6);
  });
  test('the lower list index and its id; ties take the earlier offset\'s kind; no confidence', () => {
    const other: ReviewOpening = { ...window, wallIndex: 2, id: 'x' };
    const result = mergeReviewOpenings(input, [other, { ...a, width: 1.4, kind: 'FIXED_GLAZING' }, { ...b, captureConfidence: undefined }], 2, 1);
    expect(result.ok && result.index).toBe(1);
    if (!result.ok) return;
    expect(result.openings.map((opening) => opening.id)).toEqual(['x', 'a']);
    expect(result.opening).toMatchObject({ type: 'WINDOW', kind: 'FIXED_GLAZING' });
    expect(result.opening).not.toHaveProperty('captureConfidence');
  });
  test('the connected id is kept; both connected → blocked', () => {
    const result = mergeReviewOpenings(input, [a, b], 0, 1, ['b']);
    expect(result.ok && result.opening.id).toBe('b');
    expect(mergeReviewOpenings(input, [a, b], 0, 1, ['a']).ok && mergeReviewOpenings(input, [a, b], 0, 1, ['a'])).toMatchObject({ opening: { id: 'a' } });
    expect(mergeReviewOpenings(input, [a, b], 0, 1, ['a', 'b'])).toEqual({ ok: false, reason: 'CONNECTED' });
  });
  test('an overlap with a third opening, a span over 6 m or non-neighbours → blocked', () => {
    const third: ReviewOpening = { ...window, offset: 1.5, width: 0.3, id: 'c' };
    expect(mergeReviewOpenings(input, [a, { ...b, offset: 1.8 }, third], 0, 1)).toEqual({ ok: false, reason: 'INVALID' });
    const long = { floorPolygon: rectangle(8, 4), ceilingHeight: 2.6 };
    expect(mergeReviewOpenings(long, [{ ...a, offset: 0, width: 3 }, { ...b, offset: 3.2, width: 3 }], 0, 1)).toEqual({ ok: false, reason: 'INVALID' });
    expect(mergeReviewOpenings(input, [a, { ...b, offset: 1.81 }], 0, 1)).toEqual({ ok: false, reason: 'NOT_ADJACENT' });
    expect(mergeReviewOpenings(input, [a, { ...b, wallIndex: 1 }], 0, 1)).toEqual({ ok: false, reason: 'NOT_ADJACENT' });
  });
  test('the editor offers one merge per neighbour, calls onMerge and announces the merged width', async () => {
    const { screen, onMerge, onAnnounce, onClose } = await renderEditor({ openings: [{ ...a, kind: 'WINDOW' }, b] });
    const button = screen.getByTestId('capture-opening-merge-1');
    expect(screen.getByText('Merge with the one next to it (Door, 1.40 m)')).toBeTruthy();
    await fireEvent.press(button);
    expect(onMerge).toHaveBeenCalledWith(0, 1);
    expect(onAnnounce).toHaveBeenCalledWith('Openings merged: 2.50 m');
    expect(onClose).toHaveBeenCalled();
  });
  test('merge waits for the draft\'s own changes and is hidden while splitting', async () => {
    const { screen, onMerge } = await renderEditor({ openings: [{ ...a, kind: 'WINDOW' }, b] });
    expect(screen.queryByTestId('capture-opening-merge-save-first')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('capture-opening-height'), '1.3');
    const button = screen.getByTestId('capture-opening-merge-1');
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(button.props.accessibilityHint).toBe(i18n.t('capture.openings.mergeSaveFirst'));
    expect(screen.getByTestId('capture-opening-merge-save-first').props.children).toBe('Save your changes first.');
    await fireEvent.press(button);
    expect(onMerge).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId('capture-opening-height'), '1.2');
    expect(screen.getByTestId('capture-opening-merge-1').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-opening-split'));
    expect(screen.queryByTestId('capture-opening-merge-1')).toBeNull();
    // A changed kind is a draft change too.
    const kindChanged = await renderEditor({ openings: [{ ...a, kind: 'WINDOW' }, b] });
    await pick(kindChanged.screen, 'capture-opening-kind', 'FIXED_GLAZING');
    expect(kindChanged.screen.getByTestId('capture-opening-merge-1').props.accessibilityState.disabled).toBe(true);
  });
  test('a merge is still offered at 20 openings', async () => {
    const rest = Array.from({ length: 18 }, (_, i): ReviewOpening => ({ ...window, wallIndex: 1 + (i % 3), offset: Math.floor(i / 3) * 0.6, width: 0.3, kind: 'WINDOW' }));
    const list = [{ ...a, kind: 'WINDOW' as const }, b, ...rest];
    expect(mergeReviewOpenings(input, list, 0, 1).ok).toBe(true);
    const { screen, onMerge } = await renderEditor({ openings: list });
    await fireEvent.press(screen.getByTestId('capture-opening-merge-1'));
    expect(onMerge).toHaveBeenCalledWith(0, 1);
  });
  test('a blocked merge is disabled with its reason as text and hint', async () => {
    const { screen, onMerge } = await renderEditor({ openings: [a, b], connectedIds: ['a', 'b'] });
    const button = screen.getByTestId('capture-opening-merge-1');
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(button.props.accessibilityHint).toBe(i18n.t('capture.openings.mergeConnected'));
    expect(screen.getByTestId('capture-opening-merge-1-blocked', { includeHiddenElements: true }).props.children)
      .toBe("Both openings are linked to other rooms; they can't be merged.");
    await fireEvent.press(button);
    expect(onMerge).not.toHaveBeenCalled();
    const overlap = await renderEditor({ openings: [a, { ...b, offset: 1.8 }, { ...window, offset: 1.5, width: 0.3 }] });
    expect(overlap.screen.getByTestId('capture-opening-merge-1').props.accessibilityHint).toBe(i18n.t('capture.openings.mergeInvalid'));
  });
  test('the list shows the merge or add result in a polite live region', async () => {
    const screen = await render(<OpeningList openings={[a]} issues={[]} disabled={false} onSelect={jest.fn()} status="Openings merged: 2.50 m" />);
    expect(screen.getByTestId('capture-openings-status').props).toMatchObject({ accessibilityLiveRegion: 'polite', children: 'Openings merged: 2.50 m' });
  });
});

test.each(['tr', 'en'] as const)('2f3 strings exist in %s', (language) => {
  const t = i18n.getFixedT(language);
  for (const key of ['anchor', 'anchors.start', 'anchors.centre', 'anchors.end', 'merge', 'mergeSaveFirst', 'mergeConnected', 'mergeInvalid', 'merged', 'add',
    'addPassage', 'chooseWall', 'chooseWallHelp', 'wallRow', 'noRoom', 'added', 'wholeWall', 'wholeWallBlocked', 'passageHelp']) {
    expect(i18n.exists(`capture.openings.${key}`, { lng: language })).toBe(true);
    expect(t(`capture.openings.${key}`)).not.toBe(`capture.openings.${key}`);
  }
});

describe('P3-2f4 contract: entrance, connected openings, onApply id', () => {
  const linked: ReviewOpening = { ...door, id: 'd1', kind: 'DOOR' };
  test('the shared entrance helper: folding glazing is no entrance; a sliding door is', () => {
    const folding: CapturedOpening = { ...door, kind: 'FOLDING_GLAZING', swing: 'NONE' };
    expect(entranceIndex([window, folding, door])).toBe(2);
    expect(entranceIndex([{ ...door, kind: 'SLIDING_DOOR' }, door])).toBe(0);
    // A kind that does not fit the type is ignored at read time.
    expect(entranceIndex([{ ...door, kind: 'FIXED_GLAZING' }])).toBe(0);
    expect(entranceIndex([window])).toBe(-1);
    expect(entranceCandidate({ ...door, kind: 'FOLDING_GLAZING' })).toBe(false);
  });
  test('the entrance notes are opt-in and skip a folding glazing door before the entrance', async () => {
    const folding: ReviewOpening = { ...door, offset: 0, width: 0.9, wallIndex: 1, kind: 'FOLDING_GLAZING', swing: 'NONE' };
    const off = await renderEditor({ openings: [folding, door], index: 1 });
    expect(off.screen.queryByTestId('capture-opening-hide-entrance-note')).toBeNull();
    const entrance = await renderEditor({ openings: [folding, door], index: 1, entranceNotes: true });
    expect(entrance.screen.getByTestId('capture-opening-hide-entrance-note')).toBeTruthy();
    const glazing = await renderEditor({ openings: [folding, door], index: 0, entranceNotes: true });
    expect(glazing.screen.queryByTestId('capture-opening-hide-entrance-note')).toBeNull();
    // Turning the glazing into a door puts it before the entrance: the note says so.
    await pick(glazing.screen, 'capture-opening-kind', 'DOOR');
    expect(glazing.screen.getByTestId('capture-opening-entrance-note')).toBeTruthy();
    // A sliding door is the entrance; folding glazing makes it no longer one.
    const sliding = await renderEditor({ openings: [{ ...door, kind: 'SLIDING_DOOR', swing: 'NONE' }], entranceNotes: true });
    expect(sliding.screen.getByTestId('capture-opening-hide-entrance-note')).toBeTruthy();
    await pick(sliding.screen, 'capture-opening-kind', 'FOLDING_GLAZING');
    expect(sliding.screen.getByTestId('capture-opening-entrance-note')).toBeTruthy();
  });
  test('onApply carries the opening id', async () => {
    const { screen, onApply } = await renderEditor({ openings: [linked] });
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ id: 'd1', kind: 'DOOR' })], 'd1');
  });
  test('a linked door cannot become a window kind or a passage; the options say why', async () => {
    const { screen, onApply } = await renderEditor({ openings: [linked], connectedIds: ['d1'] });
    expect(screen.getByTestId('capture-opening-connected').props.children).toBe('This door is linked to another room.');
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    for (const kind of ['WINDOW', 'FIXED_GLAZING', 'PASSAGE']) {
      const option = screen.getByTestId(`capture-opening-kind-option-${kind}`);
      expect(option.props.accessibilityState).toMatchObject({ disabled: true, selected: false });
      expect(option.props.accessibilityHint).toBe('This door is linked to another room.');
      expect(screen.getByTestId(`capture-opening-kind-option-${kind}-reason`, { includeHiddenElements: true })).toBeTruthy();
    }
    for (const kind of ['DOOR', 'SLIDING_DOOR', 'FOLDING_GLAZING']) {
      expect(screen.getByTestId(`capture-opening-kind-option-${kind}`).props.accessibilityState.disabled).toBeFalsy();
    }
    await fireEvent.press(screen.getByTestId('capture-opening-kind-option-WINDOW'));
    // Folding glazing is taken at floor level; the parapet is disabled.
    await fireEvent.press(screen.getByTestId('capture-opening-kind-option-FOLDING_GLAZING'));
    await fireEvent.press(screen.getByTestId('capture-opening-folding-position'));
    expect(screen.getByTestId('capture-opening-folding-position-option-parapet').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-opening-folding-position-option-parapet'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ type: 'DOOR', kind: 'FOLDING_GLAZING', sillHeight: 0 })], 'd1');
  });
  test('an unlinked door keeps every kind; a linked one asks before hiding', async () => {
    const free = await renderEditor({ openings: [linked], connectedIds: ['other'] });
    await fireEvent.press(free.screen.getByTestId('capture-opening-kind'));
    expect(free.screen.getByTestId('capture-opening-kind-option-WINDOW').props.accessibilityState.disabled).toBeFalsy();
    const { screen, onRemove, onClose } = await renderEditor({ openings: [linked], connectedIds: ['d1'] });
    await fireEvent.press(screen.getByTestId('capture-opening-hide'));
    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.getByTestId('capture-opening-hide-connected').props.children).toBe('This door is linked to another room. Hiding it breaks the link.');
    await fireEvent.press(screen.getByTestId('capture-opening-hide-cancel'));
    expect(screen.queryByTestId('capture-opening-hide-connected')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-opening-hide'));
    await fireEvent.press(screen.getByTestId('capture-opening-hide-confirm'));
    expect(onRemove).toHaveBeenCalledWith(0);
    expect(onClose).toHaveBeenCalled();
  });
  test('a merge that would turn the linked door into a window is blocked', () => {
    const wide: ReviewOpening = { ...window, id: 'w', offset: 0, width: 1.5 };
    expect(mergeReviewOpenings(input, [wide, linked], 0, 1, ['d1'])).toEqual({ ok: false, reason: 'CONNECTED_KIND' });
    expect(mergeReviewOpenings(input, [wide, linked], 0, 1).ok).toBe(true);
    expect(breaksConnection('DOOR', 'WINDOW')).toBe(true);
    expect(breaksConnection('DOOR', 'OPENING')).toBe(true);
    expect(breaksConnection('OPENING', 'DOOR')).toBe(false);
    expect(breaksConnection('OPENING', 'OPENING')).toBe(false);
  });
});

describe('P3-2f4 review fixes: linked openings', () => {
  const linked: ReviewOpening = { ...door, id: 'd1', kind: 'DOOR' };
  test('moving a linked opening warns, visibly and announced; a small move does not', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    try {
      const { screen } = await renderEditor({ openings: [linked], connectedIds: ['d1'] });
      expect(screen.queryByTestId('capture-opening-connected-moved')).toBeNull();
      await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '1.8');
      expect(screen.queryByTestId('capture-opening-connected-moved')).toBeNull();
      await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '2.0');
      const text = 'This opening is linked to another room; moving it can break the link.';
      expect(screen.getByTestId('capture-opening-connected-moved').props).toMatchObject({ children: text, accessibilityLiveRegion: 'polite' });
      await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '1.6');
      expect(screen.queryByTestId('capture-opening-connected-moved')).toBeNull();
      // A width change kept on the start edge moves the centre too.
      await pick(screen, 'capture-opening-anchor', 'start');
      await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '0.6');
      expect(screen.getByTestId('capture-opening-connected-moved')).toBeTruthy();
      const wall = await renderEditor({ openings: [linked], connectedIds: ['d1'] });
      await pick(wall.screen, 'capture-opening-wall', '1');
      expect(wall.screen.getByTestId('capture-opening-connected-moved')).toBeTruthy();
      // Not linked: no warning.
      const free = await renderEditor({ openings: [linked] });
      await fireEvent.changeText(free.screen.getByTestId('capture-opening-offset'), '3');
      expect(free.screen.queryByTestId('capture-opening-connected-moved')).toBeNull();
    } finally {
      announce.mockRestore();
    }
  });
  test('a blocked CONNECTED_KIND merge shows the linked door text', async () => {
    const wide: ReviewOpening = { ...window, id: 'w', offset: 0, width: 1.5 };
    const { screen, onMerge } = await renderEditor({ openings: [wide, linked], connectedIds: ['d1'] });
    const button = screen.getByTestId('capture-opening-merge-1');
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(button.props.accessibilityHint).toBe('This door is linked to another room.');
    expect(screen.getByTestId('capture-opening-merge-1-blocked', { includeHiddenElements: true }).props.children).toBe('This door is linked to another room.');
    await fireEvent.press(button);
    expect(onMerge).not.toHaveBeenCalled();
  });
  test('a linked passage uses the opening texts and can still become a door, not a window', async () => {
    const passage: ReviewOpening = { ...door, id: 'p1', type: 'OPENING', kind: 'PASSAGE', sillHeight: 0, swing: 'NONE' };
    const { screen, onRemove } = await renderEditor({ openings: [passage], connectedIds: ['p1'] });
    expect(screen.getByTestId('capture-opening-connected').props.children).toBe('This opening is linked to another room.');
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    expect(screen.getByTestId('capture-opening-kind-option-WINDOW').props.accessibilityHint).toBe('This opening is linked to another room.');
    expect(screen.getByTestId('capture-opening-kind-option-DOOR').props.accessibilityState.disabled).toBeFalsy();
    expect(screen.getByTestId('capture-opening-kind-option-PASSAGE').props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId('capture-opening-kind-option-PASSAGE'));
    await fireEvent.press(screen.getByTestId('capture-opening-hide'));
    expect(screen.getByTestId('capture-opening-hide-connected').props.children).toBe('This opening is linked to another room. Hiding it breaks the link.');
    expect(onRemove).not.toHaveBeenCalled();
  });
});

test.each(['tr', 'en'] as const)('2f4 strings exist in %s', (language) => {
  for (const key of ['capture.openings.connected', 'capture.openings.hideConnected', 'capture.openings.connectedOpening',
    'capture.openings.hideConnectedOpening', 'capture.openings.connectedMoved', 'capture.home.review.openingsReadOnly', 'capture.home.review.openingsTitle',
    'capture.home.review.openingsSave', 'capture.home.review.openingsSaved', 'capture.home.review.openingsConflict',
    'capture.home.review.openingsUnsaved', 'capture.home.review.openingsLeave', 'capture.home.review.openingsClose',
    'capture.home.review.openingsLoadError', 'capture.home.review.openings_one', 'capture.home.review.openingsToCheck_other']) {
    expect(i18n.exists(key, { lng: language })).toBe(true);
  }
  expect(i18n.getFixedT(language)('capture.openings.connected')).toBe(language === 'tr' ? 'Bu kapı başka bir odaya bağlı.' : 'This door is linked to another room.');
});
