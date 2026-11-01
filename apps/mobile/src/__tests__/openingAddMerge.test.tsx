import { act, fireEvent, render, within } from '@testing-library/react-native';
import { AccessibilityInfo, Keyboard, Platform, processColor, ScrollView, StyleSheet } from 'react-native';
import { entranceOpeningIndex as entranceIndex, isEntranceOpening as entranceCandidate, type Vec2 } from '@keyif/scene-schema';
import { addStateOnWall, expandedPreviewHeight, OpeningEditor, OpeningList, OpeningWallPicker, type ReviewOpening } from '../capture/OpeningList';
import {
  breaksConnection, dragSpan, markedSpan, markSnap, markSnapDistance, mergeReviewOpenings, objectsAgainstOpening, substituteEditedOpening, newReviewOpening, placeOnWall, RESIZE_ANCHORS, resizeAnchored, type CapturedOpening, type ResizeAnchor,
} from '../capture/openingEdits';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { canvasMatrix, wallFocusCamera } from '../rooms/canvasTransform';
import { wallsOf } from '@keyif/scene-engine';
import { rectangle, roomDocument, validateCapturedOpenings, wallAtPoint, wallHitAtPoint } from '../rooms/configurator';
import i18n from '../i18n';
import { colors } from '../theme';
import { fakeStateManager, gestureRecords, lastGesture, lastGestureWith, resetGestures } from '../test-utils/gestureMocks';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

/** The last plan tap's `onEnd` (shared gesture mock, P3-2f7c). */
const tapEnd = (event: { x: number; y: number }, success: boolean) =>
  (lastGesture('Tap')!.handlers.onEnd as unknown as (event: { x: number; y: number }, success: boolean) => void)(event, success);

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
    expect(screen.getByTestId('capture-opening-anchor').props.accessibilityLabel).toBe('Centre (equally on both sides), Edge that stays put when the width changes');
    await fireEvent.press(screen.getByTestId('capture-opening-anchor'));
    // The wall chips are radios too (P3-2f6b): only the anchor options here.
    expect(screen.getAllByRole('radio').filter((radio) => radio.props.testID.startsWith('capture-opening-anchor-'))
      .map((radio) => [radio.props.testID, radio.props.accessibilityState.selected])).toEqual([
      ['capture-opening-anchor-option-start', false], ['capture-opening-anchor-option-centre', true], ['capture-opening-anchor-option-end', false],
    ]);
  });
  test('change the wall, then the width: centred on the new wall, not from the old offset', async () => {
    const { screen, onApply } = await renderEditor({ openings: [window] });
    await fireEvent.press(screen.getByTestId('capture-opening-wall-chip-1'));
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
    tapEnd({ x: 134.766, y: 73.887 }, true);
    tapEnd({ x: 247.851, y: 211.851 }, true);
    tapEnd({ x: 190, y: 140 }, true);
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
    await fireEvent.press(screen.getByTestId('capture-opening-wall-chip-2'));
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
    // P3-2f6c: the draft goes with the merge.
    expect(onMerge).toHaveBeenCalledWith(0, 1, expect.objectContaining({ id: 'a', kind: 'WINDOW', width: 1 }), expect.objectContaining({ id: 'a' }));
    expect(onAnnounce).toHaveBeenCalledWith('Openings merged: 2.50 m');
    expect(onClose).toHaveBeenCalled();
  });
  test('P3-2f6c: a draft change keeps the merge and goes with it; the merge is not offered while splitting', async () => {
    const { screen, onMerge } = await renderEditor({ openings: [{ ...a, kind: 'WINDOW' }, b] });
    await fireEvent.changeText(screen.getByTestId('capture-opening-height'), '1.3');
    const button = screen.getByTestId('capture-opening-merge-1');
    expect(button.props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(button);
    // The original is the opening as the editor opened on it, not the draft.
    expect(onMerge).toHaveBeenCalledWith(0, 1, expect.objectContaining({ height: 1.3 }), expect.objectContaining({ id: 'a', height: 1.2 }));
    const split = await renderEditor({ openings: [{ ...a, kind: 'WINDOW' }, b] });
    await fireEvent.press(split.screen.getByTestId('capture-opening-split'));
    expect(split.screen.queryByTestId('capture-opening-merge-1')).toBeNull();
    // A changed kind is a draft change too: still enabled.
    const kindChanged = await renderEditor({ openings: [{ ...a, kind: 'WINDOW' }, b] });
    await pick(kindChanged.screen, 'capture-opening-kind', 'FIXED_GLAZING');
    expect(kindChanged.screen.getByTestId('capture-opening-merge-1').props.accessibilityState.disabled).toBe(false);
  });
  test('a merge is still offered at 20 openings', async () => {
    const rest = Array.from({ length: 18 }, (_, i): ReviewOpening => ({ ...window, wallIndex: 1 + (i % 3), offset: Math.floor(i / 3) * 0.6, width: 0.3, kind: 'WINDOW' }));
    const list = [{ ...a, kind: 'WINDOW' as const }, b, ...rest];
    expect(mergeReviewOpenings(input, list, 0, 1).ok).toBe(true);
    const { screen, onMerge } = await renderEditor({ openings: list });
    await fireEvent.press(screen.getByTestId('capture-opening-merge-1'));
    expect(onMerge).toHaveBeenCalledWith(0, 1, expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'a' }));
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
  for (const key of ['anchor', 'anchors.start', 'anchors.centre', 'anchors.end', 'merge', 'mergeResult', 'mergeConnected', 'mergeInvalid', 'merged', 'add',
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
      await fireEvent.press(wall.screen.getByTestId('capture-opening-wall-chip-1'));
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

describe('P3-2f6c: texts, merge with the draft, the hide button', () => {
  const a: ReviewOpening = { ...window, id: 'a', captureConfidence: 'medium' };
  const b: ReviewOpening = { ...door, id: 'b', captureConfidence: 'low' };
  const testIds = (screen: Screen) => {
    const ids: string[] = [];
    const walk = (node: { props?: { testID?: string }; children?: unknown[] } | string) => {
      if (typeof node === 'string') return;
      if (node.props?.testID) ids.push(node.props.testID);
      (node.children ?? []).forEach((child) => walk(child as never));
    };
    walk(screen.root as never);
    return ids;
  };
  const merge = (screen: Screen, n: number) => screen.getByTestId(`capture-opening-merge-${n}`);
  test('the frame text sits right under the width field', async () => {
    const { screen } = await renderEditor({ openings: [a] });
    const ids = testIds(screen);
    const frame = ids.indexOf('capture-opening-frame-help');
    expect(frame).toBeGreaterThan(ids.indexOf('capture-opening-width'));
    expect(ids.slice(ids.indexOf('capture-opening-width') + 1, frame).every((id) => id.startsWith('capture-opening-width'))).toBe(true);
    expect(frame).toBeLessThan(ids.indexOf('capture-opening-anchor'));
    expect(screen.getByTestId('capture-opening-frame-help').props.children).toBe(
      'The scan measures doors and windows between the inner edges of the frame. If you measured with a tape including the frame, subtract the frame on both sides.');
  });
  test('widen into the neighbour, then merge: enabled despite the OVERLAP, one onMerge with the draft, spans both', async () => {
    const { screen, onMerge } = await renderEditor({ openings: [a, b] });
    await pick(screen, 'capture-opening-anchor', 'start');
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '2.7');
    expect(screen.getByTestId('capture-opening-error').props.children).toContain(i18n.t('capture.openings.reasons.OVERLAP'));
    expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(true);
    expect(merge(screen, 1).props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId('capture-opening-merge-1-result', { includeHiddenElements: true }).props.children).toBe('After merging: Window · 2.70 m');
    expect(merge(screen, 1).props.accessibilityHint).toBe('After merging: Window · 2.70 m');
    await fireEvent.press(merge(screen, 1));
    expect(onMerge).toHaveBeenCalledTimes(1);
    const edited = (onMerge.mock.calls[0] as unknown as [number, number, ReviewOpening])[2];
    expect(edited).toMatchObject({ id: 'a', offset: 0.5, width: 2.7 });
    // The bindings' substitution, then the merge: the edited width decides the span.
    const substituted = substituteEditedOpening(input, [a, b], 0, 1, edited)!;
    const result = mergeReviewOpenings(input, substituted.openings, substituted.index, 1);
    expect(result.ok && [result.opening.offset, result.opening.width]).toEqual([0.5, 2.7]);
  });
  test('merge is disabled for a half-typed width and a blocking RANGE or FIT; an OVERLAP with a third opening disables it', async () => {
    const half = await renderEditor({ openings: [a, b] });
    await fireEvent.changeText(half.screen.getByTestId('capture-opening-width'), '');
    expect(merge(half.screen, 1).props.accessibilityState.disabled).toBe(true);
    const range = await renderEditor({ openings: [a, b] });
    await fireEvent.changeText(range.screen.getByTestId('capture-opening-height'), '7');
    expect(merge(range.screen, 1).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(merge(range.screen, 1));
    expect(range.onMerge).not.toHaveBeenCalled();
    const atEnd = await renderEditor({ openings: [{ ...a, offset: 2.4 }, { ...b, offset: 3.5 }] });
    await fireEvent.changeText(atEnd.screen.getByTestId('capture-opening-offset'), '4.2');
    expect(merge(atEnd.screen, 1).props.accessibilityState.disabled).toBe(true);
    const third: ReviewOpening = { ...window, id: 'c', offset: 3.1, width: 0.5 };
    const both = await renderEditor({ openings: [a, b, third] });
    await pick(both.screen, 'capture-opening-anchor', 'start');
    await fireEvent.changeText(both.screen.getByTestId('capture-opening-width'), '2.75');
    expect(merge(both.screen, 1).props.accessibilityState.disabled).toBe(true);
    expect(merge(both.screen, 2).props.accessibilityState.disabled).toBe(true);
  });
  test('the neighbour list follows the draft\'s offset and wall', async () => {
    const far: ReviewOpening = { ...b, offset: 3 };
    const { screen } = await renderEditor({ openings: [a, far] });
    expect(screen.queryByTestId('capture-opening-merge-1')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '1.8');
    expect(merge(screen, 1)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '0.2');
    expect(screen.queryByTestId('capture-opening-merge-1')).toBeNull();
    // On another wall, the neighbours of that wall.
    const other = await renderEditor({ openings: [a, { ...b, wallIndex: 1, offset: 0.2 }] });
    expect(other.screen.queryByTestId('capture-opening-merge-1')).toBeNull();
    await fireEvent.press(other.screen.getByTestId('capture-opening-wall-chip-1'));
    expect(merge(other.screen, 1)).toBeTruthy();
  });
  test('substitution by id; the index fallback is refused when the opening at that index changed', () => {
    const [x, y] = [{ ...a, id: undefined }, { ...b, id: undefined }];
    expect(substituteEditedOpening(input, [b, a], 1, 0, { ...a, width: 0.8 })).toMatchObject({ index: 1, openings: [b, { id: 'a', width: 0.8 }] });
    expect(substituteEditedOpening(input, [x, y], 0, 1, { ...x, width: 0.8 }, x)).toMatchObject({ index: 0 });
    expect(substituteEditedOpening(input, [{ ...x, offset: 0.4 }, y], 0, 1, { ...x, width: 0.8 }, x)).toBeNull();
    // A blocking issue other than the overlap with `b` refuses it.
    expect(substituteEditedOpening(input, [a, b], 0, 1, { ...a, height: 7 })).toBeNull();
    expect(substituteEditedOpening(input, [a, b], 0, 1, { ...a, width: 2.7 })).not.toBeNull();
  });
  test('the merge\'s link warning compares with the stored linked opening, not the draft', async () => {
    const linked: ReviewOpening = { ...a, id: 'a' };
    const narrow: ReviewOpening = { ...door, id: 'n', offset: 1.6, width: 0.3, swing: 'NONE' };
    const { screen } = await renderEditor({ openings: [linked, narrow], connectedIds: ['a'] });
    expect(screen.queryByTestId('capture-opening-merge-1-moved', { includeHiddenElements: true })).toBeNull();
    // Draft 1.0–2.0: the merged centre (1.5) is the draft's, but 0.5 m from the stored one (1.0).
    await fireEvent.changeText(screen.getByTestId('capture-opening-offset'), '1');
    expect(screen.getByTestId('capture-opening-merge-1-moved', { includeHiddenElements: true }).props.children).toBe(i18n.t('capture.openings.connectedMoved'));
  });
  test('the merge result names the wider one\'s kind, even after a kind change on the narrower one', async () => {
    const { screen } = await renderEditor({ openings: [{ ...a, kind: 'WINDOW' }, b] });
    await pick(screen, 'capture-opening-kind', 'FIXED_GLAZING');
    expect(screen.getByTestId('capture-opening-merge-1-result', { includeHiddenElements: true }).props.children).toBe('After merging: Door · 2.50 m');
  });
  test('hide is a dangerOutline button with its help line; mergeSaveFirst is gone', async () => {
    const { screen } = await renderEditor({ openings: [a] });
    const style = StyleSheet.flatten(screen.getByTestId('capture-opening-hide').props.style);
    expect(style).toMatchObject({ borderColor: colors.danger, borderWidth: 1, backgroundColor: colors.white, alignSelf: 'stretch' });
    expect(screen.getByTestId('capture-opening-hide-help').props.children).toBe(i18n.t('capture.openings.hideHelp'));
    for (const language of ['tr', 'en']) {
      expect(i18n.exists('capture.openings.mergeSaveFirst', { lng: language })).toBe(false);
      for (const key of ['mergeResult', 'hideHelp', 'frameHelp', 'planHelp']) expect(i18n.exists(`capture.openings.${key}`, { lng: language })).toBe(true);
    }
    expect(i18n.getFixedT('tr')('capture.openings.mergeResult', { kind: 'Kapı', width: '1,20' })).toBe('Birleşince: Kapı · 1,20 m');
  });
});

describe('P3-2f6b: live preview, wall chips and steppers in the editor', () => {
  const a: ReviewOpening = { ...window, id: 'a' };
  // The preview is hidden from VoiceOver, and the sheet plan below may render the same test ids: scope every query.
  const hidden = { includeHiddenElements: true };
  const inPreview = (screen: Screen, id: string) => within(screen.getByTestId('capture-opening-preview', hidden)).getByTestId(id, hidden);
  const strokeX = (screen: Screen, id: string) => {
    const { x1, x2 } = inPreview(screen, `opening-stroke-${id}`).props;
    return [x1, x2] as number[];
  };
  /** SVG units per metre on wall 0 of the 5 × 4 room, from the preview's own corners. */
  const metres = (screen: Screen) => {
    const c0 = inPreview(screen, 'plan-corner-0').props, c1 = inPreview(screen, 'plan-corner-1').props;
    return { x0: c0.cx as number, z0: c0.cy as number, scale: (c1.cx - c0.cx) / 5 };
  };
  test('typing a width redraws the edited stroke at the new span; nothing is applied before "Done"', async () => {
    const { screen, onApply } = await renderEditor({ openings: [a, { ...door, id: 'b' }] });
    const { x0, scale } = metres(screen);
    expect(strokeX(screen, 'a')[0]).toBeCloseTo(x0 + 0.5 * scale, 6);
    expect(strokeX(screen, 'a')[1]).toBeCloseTo(x0 + 1.5 * scale, 6);
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '0.6');
    // Centre anchor: 0.7–1.3.
    expect(strokeX(screen, 'a')[0]).toBeCloseTo(x0 + 0.7 * scale, 6);
    expect(strokeX(screen, 'a')[1]).toBeCloseTo(x0 + 1.3 * scale, 6);
    // P3-2f8a: the edited window keeps its type's stroke, 2 wider (5 + 2).
    expect(inPreview(screen, 'opening-stroke-a').props.strokeWidth).toBe(7);
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toBe('Wall 1 · 0.70 m from the start · 0.60 m wide · sill 1.00 m');
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByTestId('capture-opening-preview', hidden).props.accessibilityElementsHidden).toBe(true);
  });
  test('a wall chip moves the opening in the preview and selects that wall; chips are radios in a radio group', async () => {
    const { screen } = await renderEditor({ openings: [a] });
    const group = screen.getByTestId('capture-opening-wall');
    expect(group.props).toMatchObject({ accessibilityRole: 'radiogroup', accessibilityLabel: 'Wall' });
    const chip = screen.getByTestId('capture-opening-wall-chip-1');
    expect(chip.props).toMatchObject({ accessibilityRole: 'radio', accessibilityLabel: 'Wall 2, 4.00 m', accessibilityState: { selected: false, disabled: false } });
    expect(screen.getByTestId('capture-opening-wall-chip-0').props.accessibilityState.selected).toBe(true);
    const copper = { type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 };
    expect(inPreview(screen, 'wall-number-badge-0').props.fill).toEqual(copper);
    await fireEvent.press(chip);
    expect(screen.getByTestId('capture-opening-wall-chip-1').props.accessibilityState.selected).toBe(true);
    expect(inPreview(screen, 'wall-number-badge-1').props.fill).toEqual(copper);
    expect(inPreview(screen, 'wall-number-badge-0').props.fill).not.toEqual(copper);
    // Wall 2 runs along x = 5: the stroke is vertical there now.
    const stroke = inPreview(screen, 'opening-stroke-a').props;
    expect(stroke.x1).toBeCloseTo(stroke.x2, 6);
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toMatch(/^Wall 2 · /);
    const readOnly = await renderEditor({ openings: [a], disabled: true });
    expect(readOnly.screen.getByTestId('capture-opening-wall-chip-1').props.accessibilityState).toEqual({ selected: false, disabled: true });
  });
  test('a 0.4 m wall has no badge in the preview but keeps its wall chip', async () => {
    const lShape: Vec2[] = [[0, 0], [6, 0], [6, 4], [3, 4], [3, 3.6], [0, 3.6]];
    const { screen } = await renderEditor({ openings: [a], polygon: lShape });
    expect(within(screen.getByTestId('capture-opening-preview', hidden)).queryByTestId('wall-number-3', hidden)).toBeNull();
    expect(within(screen.getByTestId('capture-opening-preview', hidden)).getByTestId('wall-number-0', hidden)).toBeTruthy();
    expect(screen.getByTestId('capture-opening-wall-chip-3').props.accessibilityLabel).toBe('Wall 4, 0.40 m');
  });
  test('the selected chip is scrolled into view on layout and on change', async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
    try {
      const { screen } = await renderEditor({ openings: [{ ...a, wallIndex: 3 }] });
      const chips = [0, 1, 2, 3].map((i) => screen.getByTestId(`capture-opening-wall-chip-${i}`));
      await fireEvent(chips[1]!, 'layout', { nativeEvent: { layout: { x: 100, y: 0, width: 80, height: 44 } } });
      expect(scrollTo).not.toHaveBeenCalled();
      await fireEvent(chips[3]!, 'layout', { nativeEvent: { layout: { x: 300, y: 0, width: 80, height: 44 } } });
      expect(scrollTo).toHaveBeenLastCalledWith({ x: 284, animated: true });
      await fireEvent.press(chips[1]!);
      expect(scrollTo).toHaveBeenLastCalledWith({ x: 84, animated: true });
    } finally {
      scrollTo.mockRestore();
    }
  });
});

describe('P3-2f6b: steppers, keyboard and half-typed values', () => {
  const a: ReviewOpening = { ...window, id: 'a', offset: 1.2 };
  const hidden = { includeHiddenElements: true };
  const inPreview = (screen: Screen, id: string) => within(screen.getByTestId('capture-opening-preview', hidden)).queryByTestId(id, hidden);
  let speak: jest.SpyInstance;
  // An earlier spy on the same method may still be installed: start each test from no calls.
  beforeEach(() => { speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {}); speak.mockClear(); });
  afterEach(() => speak.mockRestore());
  test('+5 cm on the offset: rounded to mm, shown in the field and the dimension, announced once; disabled at the wall end', async () => {
    const { screen, onApply } = await renderEditor({ openings: [a] });
    const plus = screen.getByTestId('capture-opening-offset-plus');
    expect(plus.props).toMatchObject({ accessibilityLabel: 'Increase the distance by 5 cm' });
    expect(screen.getByTestId('capture-opening-offset-minus').props.accessibilityLabel).toBe('Decrease the distance by 5 cm');
    const before = inPreview(screen, 'plan-offset-dimension')!.props.x2;
    await fireEvent.press(plus);
    expect(screen.getByTestId('capture-opening-offset').props.value).toBe('1.25');
    expect(inPreview(screen, 'plan-offset-dimension')!.props.x2).toBeGreaterThan(before);
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith('Distance: 1.25 m', { queue: true });
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect((onApply.mock.calls[0] as unknown as [number, CapturedOpening[]])[1][0]!.offset).toBe(1.25);
    // 1 m wide on a 5 m wall: the last step stops at 4.00.
    const end = await renderEditor({ openings: [{ ...a, offset: 3.97 }] });
    expect(end.screen.getByTestId('capture-opening-offset-plus').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(end.screen.getByTestId('capture-opening-offset-plus'));
    expect(end.screen.getByTestId('capture-opening-offset').props.value).toBe('4.00');
    expect(end.screen.getByTestId('capture-opening-offset-plus').props.accessibilityState.disabled).toBe(true);
    expect(end.screen.getByTestId('capture-opening-offset-minus').props.accessibilityState.disabled).toBe(false);
    const start = await renderEditor({ openings: [{ ...a, offset: 0 }] });
    expect(start.screen.getByTestId('capture-opening-offset-minus').props.accessibilityState.disabled).toBe(true);
  });
  test('+5 cm on the width with the centre anchor grows both sides by 2.5 cm', async () => {
    const { screen, onApply } = await renderEditor({ openings: [a] });
    expect(screen.getByTestId('capture-opening-width-plus').props.accessibilityLabel).toBe('Increase the width by 5 cm');
    await fireEvent.press(screen.getByTestId('capture-opening-width-plus'));
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.05');
    expect(speak).toHaveBeenCalledWith('Width: 1.05 m', { queue: true });
    await fireEvent.press(screen.getByTestId('capture-opening-width-plus'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    const applied = (onApply.mock.calls[0] as unknown as [number, CapturedOpening[]])[1][0]!;
    expect(applied.width).toBe(1.1);
    expect(applied.offset).toBeCloseTo(1.15, 9);
    // A half-typed width disables both width steppers.
    const half = await renderEditor({ openings: [a] });
    await fireEvent.changeText(half.screen.getByTestId('capture-opening-width'), '');
    expect(half.screen.getByTestId('capture-opening-width-plus').props.accessibilityState.disabled).toBe(true);
    expect(half.screen.getByTestId('capture-opening-width-minus').props.accessibilityState.disabled).toBe(true);
  });
  test('the preview shrinks while the keyboard is shown and grows back; listeners are removed on unmount', async () => {
    const handlers: Record<string, () => void> = {};
    const removes: jest.Mock[] = [];
    const listen = jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, handler: () => void) => {
      handlers[event] = handler;
      const remove = jest.fn();
      removes.push(remove);
      return { remove } as never;
    }) as never);
    try {
      const { screen } = await renderEditor({ openings: [a] });
      const height = () => StyleSheet.flatten(screen.getByTestId('capture-opening-preview', hidden).props.style).height;
      expect(height()).toBe(210);
      const [show, hide] = Platform.OS === 'ios' ? ['keyboardWillShow', 'keyboardWillHide'] : ['keyboardDidShow', 'keyboardDidHide'];
      await act(() => handlers[show]!());
      expect(height()).toBe(130);
      await act(() => handlers[hide]!());
      expect(height()).toBe(210);
      await screen.unmount();
      expect(removes.length).toBeGreaterThanOrEqual(2);
      removes.forEach((remove) => expect(remove).toHaveBeenCalled());
    } finally {
      listen.mockRestore();
    }
  });
  test('a half-typed width draws no stroke for the opening, without a crash', async () => {
    const { screen } = await renderEditor({ openings: [a, { ...door, id: 'b' }] });
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '');
    expect(inPreview(screen, 'opening-stroke-a')).toBeNull();
    expect(inPreview(screen, 'opening-stroke-b')).toBeTruthy();
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toBe('Wall 1 · 1.20 m from the start · – m wide · sill 1.00 m');
  });
  test('2f6b strings exist in TR and EN', () => {
    for (const language of ['tr', 'en'] as const) {
      for (const key of ['previewSummary', 'offsetLabel', 'offsetHelp', 'wallChip', 'stepMinus', 'stepPlus', 'offsetMinus', 'offsetPlus',
        'widthMinus', 'widthPlus', 'stepDistance', 'stepWidth', 'stepAnnounce']) expect(i18n.exists(`capture.openings.${key}`, { lng: language })).toBe(true);
    }
    expect(i18n.getFixedT('tr')('capture.openings.previewSummary', { wall: 2, offset: '1,20', width: '0,90' })).toBe('Duvar 2 · başından 1,20 m · genişlik 0,90 m');
    expect(i18n.getFixedT('tr')('capture.openings.stepAnnounce', { label: 'Uzaklık', value: '1,25' })).toBe('Uzaklık: 1,25 m');
  });
});

describe('P3-2f6g: an added or moved opening against a captured object', () => {
  // Wall 2 (index 1) of the 5 × 4 room runs from (5, 0) to (5, 4): u = z, v = 5 − x.
  const object = (id: string, x: number, z: number, extra: Partial<{ width: number; depth: number; height: number; y: number; rotationY: number; visible: boolean; category: string }> = {}) => ({
    id, category: extra.category ?? 'storage', rawCategory: extra.category ?? 'storage', width: extra.width ?? 0.6, depth: extra.depth ?? 1.2, height: extra.height ?? 2,
    position: { x, y: extra.y ?? 0, z }, rotationY: extra.rotationY ?? 0, visible: extra.visible ?? true, userCorrected: false,
  });
  const wardrobe = object('wardrobe', 4.7, 1.95);
  const onSpan: CapturedOpening = { type: 'DOOR', wallIndex: 1, offset: 1.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
  const ids = (list: { id: string }[]) => list.map((entry) => entry.id);
  test('a wardrobe 0.6 m deep against the wall: a door on its span warns, one beside it does not', () => {
    expect(ids(objectsAgainstOpening(polygon, onSpan, [wardrobe]))).toEqual(['wardrobe']);
    expect(objectsAgainstOpening(polygon, { ...onSpan, offset: 2.7 }, [wardrobe])).toEqual([]);
  });
  test('an object 0.5 m from the wall: none for a NONE door, a warning for a 0.9 m inward door', () => {
    const away = object('away', 4.2, 1.95);
    expect(objectsAgainstOpening(polygon, onSpan, [away])).toEqual([]);
    expect(objectsAgainstOpening(polygon, { ...onSpan, swing: 'OUTWARD_LEFT' }, [away])).toEqual([]);
    expect(ids(objectsAgainstOpening(polygon, { ...onSpan, swing: 'INWARD_LEFT' }, [away]))).toEqual(['away']);
  });
  test('a window on a 0.9 m sill over a 0.8 m cabinet does not warn; a taller one does', () => {
    const windowOver: CapturedOpening = { ...onSpan, type: 'WINDOW', sillHeight: 0.9, height: 1.2 };
    expect(objectsAgainstOpening(polygon, windowOver, [object('cabinet', 4.7, 1.95, { height: 0.8 })])).toEqual([]);
    expect(ids(objectsAgainstOpening(polygon, windowOver, [object('tall', 4.7, 1.95, { height: 1.2 })]))).toEqual(['tall']);
  });
  test('a 45° object: a bounding box that reaches the span does not warn; a corner deeper than 0.01 m² in the band does', () => {
    const diamond = (id: string, x: number, z: number) => object(id, x, z, { width: 0.6, depth: 0.6, height: 1, rotationY: Math.PI / 4 });
    expect(objectsAgainstOpening(polygon, onSpan, [diamond('box-only', 4.7, 2.75)])).toEqual([]);
    expect(ids(objectsAgainstOpening(polygon, onSpan, [diamond('corner', 5 - 0.3 * Math.SQRT2, 1.95)]))).toEqual(['corner']);
  });
  test('a hidden object never warns', () => {
    expect(objectsAgainstOpening(polygon, onSpan, [{ ...wardrobe, visible: false }])).toEqual([]);
  });
  test('the editor warns for an added door over the wardrobe, highlights it in the preview, announces once; "Done" stays enabled', async () => {
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    speak.mockClear();
    try {
      const { screen, onAdd } = await renderEditor({ openings: [], index: 0, adding: onSpan, objects: [wardrobe, object('hidden', 4.7, 1.95, { visible: false })] });
      const text = "This opening may overlap the Storage in front of the wall. If that's right, you can leave it.";
      expect(screen.getByTestId('capture-opening-object-warning').props.children).toBe(text);
      expect(speak.mock.calls.filter(([message]) => message === text)).toHaveLength(1);
      const hidden = { includeHiddenElements: true };
      expect(within(screen.getByTestId('capture-opening-preview', hidden)).getByTestId('captured-footprint-wardrobe', hidden).props.strokeWidth).toBe(4);
      // A keystroke that keeps the same overlap is not spoken again.
      await fireEvent.changeText(screen.getByTestId('capture-opening-height'), '2');
      expect(speak.mock.calls.filter(([message]) => message === text)).toHaveLength(1);
      expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(false);
      await fireEvent.press(screen.getByTestId('capture-opening-done'));
      expect(onAdd).toHaveBeenCalled();
    } finally {
      speak.mockRestore();
    }
  });
  test('an untouched scanned door over the wardrobe does not warn; moving it onto the wardrobe does', async () => {
    const { screen } = await renderEditor({ openings: [onSpan], objects: [wardrobe] });
    expect(screen.queryByTestId('capture-opening-object-warning')).toBeNull();
    const elsewhere = await renderEditor({ openings: [{ ...onSpan, offset: 2.7 }], objects: [wardrobe] });
    expect(elsewhere.screen.queryByTestId('capture-opening-object-warning')).toBeNull();
    await fireEvent.changeText(elsewhere.screen.getByTestId('capture-opening-offset'), '1.5');
    expect(elsewhere.screen.getByTestId('capture-opening-object-warning')).toBeTruthy();
    expect(i18n.getFixedT('tr')('capture.openings.objectOverlap', { objects: 'dolap' })).toBe('Bu açıklık duvar önündeki dolap ile çakışıyor olabilir. Doğruysa böyle bırakabilirsin.');
    expect(i18n.getFixedT('tr')('capture.openings.objectFallback')).toBe('eşya');
  });
});

describe('P3-2f6 review fixes', () => {
  const a: ReviewOpening = { ...window, id: 'a' };
  test('a disabled selected wall chip still looks selected (emerald border, bold ink 700)', async () => {
    const { screen } = await renderEditor({ openings: [a], disabled: true });
    const chip = screen.getByTestId('capture-opening-wall-chip-0');
    expect(chip.props.accessibilityState).toEqual({ selected: true, disabled: true });
    expect(StyleSheet.flatten(chip.props.style)).toMatchObject({ borderColor: colors.emerald[500], borderWidth: 2, backgroundColor: colors.ink[100] });
    const text = within(chip).getByText('Wall 1');
    expect(StyleSheet.flatten(text.props.style)).toMatchObject({ color: colors.ink[700], fontWeight: '700' });
    const other = screen.getByTestId('capture-opening-wall-chip-1');
    expect(StyleSheet.flatten(other.props.style)).toMatchObject({ borderColor: colors.ink[100], borderWidth: 1 });
    expect(StyleSheet.flatten(within(other).getByText('Wall 2').props.style)).toMatchObject({ color: colors.ink[500], fontWeight: '500' });
  });
  test('steppers on a FIT draft only move in their own direction', async () => {
    // 1 m wide at 4.5 m on a 5 m wall: past the end.
    const { screen } = await renderEditor({ openings: [{ ...a, offset: 4.5 }] });
    expect(screen.getByTestId('capture-opening-offset-plus').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-opening-offset-minus').props.accessibilityState.disabled).toBe(false);
    // 5.5 m wide on the 5 m wall: "+" would not widen it, "−" narrows it.
    const wide = await renderEditor({ openings: [{ ...a, offset: 0, width: 5.5 }] });
    expect(wide.screen.getByTestId('capture-opening-width-plus').props.accessibilityState.disabled).toBe(true);
    expect(wide.screen.getByTestId('capture-opening-width-minus').props.accessibilityState.disabled).toBe(false);
  });
  test('a step updates the field in place (no remount, so it keeps focus)', async () => {
    const { screen } = await renderEditor({ openings: [{ ...a, offset: 1.2 }] });
    const offset = screen.getByTestId('capture-opening-offset');
    const width = screen.getByTestId('capture-opening-width');
    await fireEvent.press(screen.getByTestId('capture-opening-offset-plus'));
    expect(screen.getByTestId('capture-opening-offset')).toBe(offset);
    expect(offset.props.value).toBe('1.25');
    await fireEvent.press(screen.getByTestId('capture-opening-width-minus'));
    expect(screen.getByTestId('capture-opening-width')).toBe(width);
    expect(width.props.value).toBe('0.95');
  });
  test('a typed width keeps the offset in millimetres', async () => {
    const { screen, onApply } = await renderEditor({ openings: [{ ...a, offset: 1, width: 1.67 }] });
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '2.14');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect((onApply.mock.calls[0] as unknown as [number, CapturedOpening[]])[1][0]!.offset).toBe(0.765);
  });
  test('while a measure is half-typed, a merge shows no stale reason', async () => {
    const b: ReviewOpening = { ...door, id: 'b' };
    const { screen } = await renderEditor({ openings: [a, b], connectedIds: ['a', 'b'] });
    expect(screen.getByTestId('capture-opening-merge-1-blocked', { includeHiddenElements: true })).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '');
    const button = screen.getByTestId('capture-opening-merge-1');
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(button.props.accessibilityHint).toBeUndefined();
    expect(screen.queryByTestId('capture-opening-merge-1-blocked', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByTestId('capture-opening-merge-1-moved', { includeHiddenElements: true })).toBeNull();
  });
});

describe('P3-2f7b: height and sill steppers, the window sill default', () => {
  let speak: jest.SpyInstance;
  beforeEach(() => { speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {}); speak.mockClear(); });
  afterEach(() => speak.mockRestore());
  const value = (screen: Screen, id: string) => screen.getByTestId(`capture-opening-${id}`).props.value;
  const off = (screen: Screen, id: string) => screen.getByTestId(`capture-opening-${id}`).props.accessibilityState.disabled;
  test('height 2.10 + 5 cm → 2.15, announced once; labelled ±5 cm buttons', async () => {
    const { screen } = await renderEditor({ openings: [{ ...door, offset: 1 }] });
    expect(screen.getByTestId('capture-opening-height-plus').props.accessibilityLabel).toBe('Increase the height by 5 cm');
    expect(screen.getByTestId('capture-opening-height-minus').props.accessibilityLabel).toBe('Decrease the height by 5 cm');
    await fireEvent.press(screen.getByTestId('capture-opening-height-plus'));
    expect(value(screen, 'height')).toBe('2.15');
    expect(speak.mock.calls).toEqual([['Height: 2.15 m', { queue: true }]]);
  });
  test('on a 2.50 m ceiling with a 0.40 m sill the height "+" is disabled at 2.10', async () => {
    const { screen } = await renderEditor({ openings: [{ ...window, height: 2.1, sillHeight: 0.4 }], ceilingHeight: 2.5 });
    expect(off(screen, 'height-plus')).toBe(true);
    expect(off(screen, 'height-minus')).toBe(false);
  });
  test('a height above the ceiling: "+" disabled, "−" goes to ceiling − sill in one press (TR: 2,60)', async () => {
    await act(() => i18n.changeLanguage('tr'));
    try {
      const { screen } = await renderEditor({ openings: [{ ...door, offset: 1, height: 2.7 }] });
      expect(off(screen, 'height-plus')).toBe(true);
      await fireEvent.press(screen.getByTestId('capture-opening-height-minus'));
      expect(value(screen, 'height')).toBe('2,60');
      expect(speak.mock.calls).toEqual([['Yükseklik: 2,60 m', { queue: true }]]);
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });
  test('sill on Sabit cam at 0: "−" disabled, "+" → 0.05; labels and announcement', async () => {
    const { screen } = await renderEditor({ openings: [{ ...window, kind: 'FIXED_GLAZING', sillHeight: 0 }] });
    expect(screen.getByTestId('capture-opening-sill-plus').props.accessibilityLabel).toBe('Increase the sill height by 5 cm');
    expect(screen.getByTestId('capture-opening-sill-minus').props.accessibilityLabel).toBe('Decrease the sill height by 5 cm');
    expect(off(screen, 'sill-minus')).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-opening-sill-plus'));
    expect(value(screen, 'sill')).toBe('0.05');
    expect(speak.mock.calls).toEqual([['Sill height: 0.05 m', { queue: true }]]);
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toBe('Wall 1 · 0.50 m from the start · 1.00 m wide · sill 0.05 m');
  });
  test('Katlanır cam on a parapet at 0.30: "−" disabled; a typed 0,10 keeps the parapet and blocks nothing', async () => {
    const { screen, onApply } = await renderEditor({ openings: [{ ...window, kind: 'FOLDING_GLAZING', sillHeight: 0.3 }] });
    expect(off(screen, 'sill-minus')).toBe(true);
    await fireEvent.changeText(screen.getByTestId('capture-opening-sill'), '0.10');
    expect(screen.getByTestId('capture-opening-folding-position').props.accessibilityLabel).toBe('On a parapet, Where the glass starts');
    expect(screen.queryByTestId('capture-opening-error')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ type: 'WINDOW', kind: 'FOLDING_GLAZING', sillHeight: 0.1 })], undefined);
  });
  test.each([
    ['DOOR', { ...door, kind: 'DOOR' }], ['SLIDING_DOOR', { ...door, kind: 'SLIDING_DOOR' }],
    ['FOLDING_GLAZING at floor level', { ...door, kind: 'FOLDING_GLAZING' }],
    ['PASSAGE', { ...door, type: 'OPENING', kind: 'PASSAGE', swing: 'NONE' }],
  ] as const)('no sill field and no sill steppers for %s', async (_name, opening) => {
    const { screen } = await renderEditor({ openings: [opening as CapturedOpening] });
    expect(screen.queryByTestId('capture-opening-sill')).toBeNull();
    expect(screen.queryByTestId('capture-opening-sill-plus')).toBeNull();
    expect(screen.queryByTestId('capture-opening-sill-minus')).toBeNull();
    expect(screen.getByTestId('capture-opening-height-plus')).toBeTruthy();
  });
  test('a half-typed height survives a width step; a height step keeps its own field (no remount)', async () => {
    const { screen } = await renderEditor({ openings: [{ ...door, offset: 1 }] });
    await fireEvent.changeText(screen.getByTestId('capture-opening-height'), '1,');
    await fireEvent.press(screen.getByTestId('capture-opening-width-plus'));
    expect(value(screen, 'height')).toBe('1,');
    const fresh = await renderEditor({ openings: [{ ...door, offset: 1 }] });
    const height = fresh.screen.getByTestId('capture-opening-height');
    await fireEvent.press(fresh.screen.getByTestId('capture-opening-height-minus'));
    expect(fresh.screen.getByTestId('capture-opening-height')).toBe(height);
    expect(height.props.value).toBe('2.05');
  });
  const added: CapturedOpening = { type: 'DOOR', kind: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, wallIndex: 0, offset: 1, swing: 'NONE' };
  test('F3: add a door, type the width 1.40, make it Sabit cam: sill 0.90, width kept, the fields show the new sill and clamped height', async () => {
    const { screen, onAdd } = await renderEditor({ openings: [], adding: added });
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.40');
    await pick(screen, 'capture-opening-kind', 'FIXED_GLAZING');
    expect(value(screen, 'sill')).toBe('0.90');
    expect(value(screen, 'height')).toBe('1.70');
    expect(value(screen, 'width')).toBe('1.40');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ type: 'WINDOW', kind: 'FIXED_GLAZING', width: 1.4, sillHeight: 0.9, height: 1.7 }));
  });
  test('F3: an untouched add made Sabit cam still takes the window default size', async () => {
    const { screen } = await renderEditor({ openings: [], adding: added });
    await pick(screen, 'capture-opening-kind', 'FIXED_GLAZING');
    expect(value(screen, 'sill')).toBe('0.90');
    expect(value(screen, 'width')).toBe('1.20');
  });
  test('F15: an added door reopened (no captureConfidence) made Pencere gets 0.90; a set sill of 0.40 is kept', async () => {
    const { screen, onApply } = await renderEditor({ openings: [added] });
    await pick(screen, 'capture-opening-kind', 'WINDOW');
    expect(value(screen, 'sill')).toBe('0.90');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ type: 'WINDOW', sillHeight: 0.9, width: 0.9, offset: 1 })], undefined);
    const raised = await renderEditor({ openings: [{ ...added, sillHeight: 0.4 }] });
    await pick(raised.screen, 'capture-opening-kind', 'WINDOW');
    expect(value(raised.screen, 'sill')).toBe('0.40');
  });
  test('F15: a scanned door made Sabit cam keeps sill 0, shows the sill field and blocks nothing', async () => {
    const { screen, onApply } = await renderEditor({ openings: [{ ...added, captureConfidence: 'high' }] });
    await pick(screen, 'capture-opening-kind', 'FIXED_GLAZING');
    expect(value(screen, 'sill')).toBe('0.00');
    expect(screen.queryByTestId('capture-opening-error')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ type: 'WINDOW', sillHeight: 0 })], undefined);
    expect(validateCapturedOpenings(polygon, [{ ...window, sillHeight: 0 }], 2.6).map((issue) => issue.reason)).not.toContain('RANGE');
  });
});

describe('P3-2f7e: the enlarged, zoomable preview', () => {
  const hidden = { includeHiddenElements: true };
  const a: ReviewOpening = { ...window, id: 'a' };
  const size = (screen: Screen) => {
    const style = StyleSheet.flatten(screen.getByTestId('capture-opening-preview', hidden).props.style);
    return [style.height, style.width] as number[];
  };
  test.each([
    // iPhone SE (667 × 375): 0.55 × 667 = 366.9 and 600.3 − 120 − 160 = 320.3, but 343 pt wide allows 274.4.
    [667, 343, 120, 274.4],
    // A tall window with room to spare: 0.55 × 932 = 512.6 versus 838.8 − 120 − 160 = 558.8.
    [932, 1000, 120, 512.6],
    // A large header: 838.8 − 400 − 160 = 278.8.
    [932, 1000, 400, 278.8],
    // Never below the normal 210 pt.
    [500, 1000, 120, 210],
  ])('expandedPreviewHeight(window %s, inner width %s, header %s) = %s', (windowHeight, innerWidth, headerRest, expected) => {
    expect(expandedPreviewHeight(windowHeight, innerWidth, headerRest)).toBeCloseTo(expected, 6);
  });
  test('"Enlarge plan" grows the preview and flips its expanded state; the zoom help shows; the plan is zoomable', async () => {
    resetGestures();
    const { screen } = await renderEditor({ openings: [a] });
    const expand = screen.getByTestId('capture-opening-preview-expand');
    expect(expand.props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.getByText('Enlarge plan')).toBeTruthy();
    expect(size(screen)).toEqual([210, 262.5]);
    expect(screen.queryByTestId('capture-opening-zoom-help')).toBeNull();
    expect(gestureRecords.filter((record) => record.kind === 'Pinch').at(-1)!.enabled).toEqual([true]);
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    await fireEvent.press(expand);
    expect(dismiss).toHaveBeenCalled();
    dismiss.mockRestore();
    expect(screen.getByTestId('capture-opening-preview-expand').props.accessibilityState).toMatchObject({ expanded: true });
    expect(screen.getByText('Make the plan smaller')).toBeTruthy();
    const [height, width] = size(screen);
    expect(height).toBeGreaterThan(210);
    expect(width).toBeCloseTo(height! * 600 / 480, 6);
    // P3-2f8c: with the span handles shown, the drag help takes the zoom help's place.
    expect(screen.queryByTestId('capture-opening-zoom-help')).toBeNull();
    expect(screen.getByTestId('capture-opening-drag-help').props.children)
      .toBe('Drag an end bar to change the width, or the middle to move it. Pinch to zoom; drag with two fingers to move.');
    await fireEvent.press(screen.getByTestId('capture-opening-preview-expand'));
    expect(size(screen)).toEqual([210, 262.5]);
    // Read-only: no handles, so the zoom help shows.
    const readOnly = await renderEditor({ openings: [a], disabled: true });
    await fireEvent.press(readOnly.screen.getByTestId('capture-opening-preview-expand'));
    expect(readOnly.screen.queryByTestId('capture-opening-drag-help')).toBeNull();
    expect(readOnly.screen.getByTestId('capture-opening-zoom-help').props.children).toBe('Pinch to zoom, drag with two fingers to move.');
  });
  test('with the keyboard shown an expanded preview stays at 130 pt', async () => {
    const handlers: Record<string, () => void> = {};
    const listen = jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, handler: () => void) => {
      handlers[event] = handler;
      return { remove: jest.fn() } as never;
    }) as never);
    try {
      const { screen } = await renderEditor({ openings: [a] });
      await fireEvent.press(screen.getByTestId('capture-opening-preview-expand'));
      const [show] = Platform.OS === 'ios' ? ['keyboardWillShow'] : ['keyboardDidShow'];
      await act(() => handlers[show!]!());
      expect(size(screen)[0]).toBe(130);
    } finally {
      listen.mockRestore();
    }
  });
  test('plan help and start label strings in TR and EN', () => {
    expect(i18n.getFixedT('en')('capture.openings.planHelp')).toContain('● Start and the arrow');
    expect(i18n.getFixedT('tr')('capture.openings.planHelp')).toContain('● Başlangıç ve ok');
    expect(i18n.getFixedT('tr')('capture.openings.zoomHelp')).toBe('İki parmakla yakınlaştırıp kaydırabilirsin.');
  });
});

describe('P3-2f7f: mark the span on the plan', () => {
  test('markedSpan: 1 cm grid, either order, edge snaps, the snap distance, too narrow', () => {
    expect(markedSpan(1.234, 2.006, 5, [], 0.05)).toEqual({ ok: true, offset: 1.23, width: 0.78 });
    expect(markedSpan(2.006, 1.234, 5, [], 0.05)).toEqual({ ok: true, offset: 1.23, width: 0.78 });
    // 3 cm from the wall end.
    expect(markedSpan(1, 4.97, 5, [], 0.05)).toEqual({ ok: true, offset: 1, width: 4 });
    // 4 cm from a neighbour's edge at 2.5 m: touches it.
    expect(markedSpan(1, 2.46, 5, [2.5, 3.4], 0.05)).toEqual({ ok: true, offset: 1, width: 1.5 });
    // 4 cm from the draft's own edge (an extension keeps it).
    expect(markedSpan(0.84, 3, 5, [0.8, 1.8], 0.05)).toEqual({ ok: true, offset: 0.8, width: 2.2 });
    // At 0.01 m per point the snap distance is 8 cm: 7 cm away snaps, 5 cm would at 5 cm too.
    expect(markSnapDistance(0.01)).toBeCloseTo(0.08, 9);
    expect(markSnapDistance(undefined)).toBe(0.05);
    expect(markedSpan(1, 2.43, 5, [2.5], markSnapDistance(0.01))).toEqual({ ok: true, offset: 1, width: 1.5 });
    expect(markedSpan(1, 2.43, 5, [2.5], 0.05)).toEqual({ ok: true, offset: 1, width: 1.43 });
    // 1.33 snaps onto 1.28: 0.28 m is too narrow.
    expect(markedSpan(1, 1.33, 5, [1.28], 0.05)).toEqual({ ok: false, reason: 'TOO_NARROW' });
    expect(markedSpan(1, 1.29, 5, [], 0.05)).toEqual({ ok: false, reason: 'TOO_NARROW' });
  });

  const hidden = { includeHiddenElements: true };
  const inPreview = (screen: Screen, id: string) => within(screen.getByTestId('capture-opening-preview', hidden)).queryByTestId(id, hidden);
  const viewport = { width: 360, height: 288, viewBoxWidth: 600, viewBoxHeight: 480 };
  /** Taps plan point `at` on the preview, under the camera that focused `focusedWall` (the canvas is 360 pt before layout). */
  const planTap = async (screen: Screen, at: Vec2, focusedWall: number) => {
    const c0 = inPreview(screen, 'plan-corner-0')!.props, c1 = inPreview(screen, 'plan-corner-1')!.props;
    const projection = { origin: [c0.cx, c0.cy] as Vec2, pixelsPerMetre: (c1.cx - c0.cx) / 5 };
    const camera = wallFocusCamera(wallsOf(polygon)[focusedWall]!, projection, viewport);
    const [s, , , , e, f] = canvasMatrix(camera, viewport);
    const svg = [projection.origin[0] + at[0] * projection.pixelsPerMetre, projection.origin[1] + at[1] * projection.pixelsPerMetre];
    await act(() => tapEnd({ x: (s * svg[0]! + e) * 360 / 600, y: (s * svg[1]! + f) * 360 / 600 }, true));
  };
  const prompt = (screen: Screen) => screen.queryByTestId('capture-opening-mark-prompt')?.props.children;
  // Wall 2 (index 1) runs from (5, 0) to (5, 4).
  const onWall2: ReviewOpening = { ...window, id: 'w', wallIndex: 1, offset: 1, width: 1 };
  let speak: jest.SpyInstance;
  beforeEach(() => { speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {}); speak.mockClear(); });
  afterEach(() => { speak.mockRestore(); jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(false)); });
  const renderMarkable = async (props: Partial<Parameters<typeof OpeningEditor>[0]> & { openings: ReviewOpening[] }) => {
    const result = await renderEditor(props);
    // isScreenReaderEnabled() answers (false) after the first render.
    await act(async () => {});
    return result;
  };

  test('edit flow: start 0.5, end 1.7 on wall 2; tap 1 changes nothing but the tick, tap 2 sets the span, announced once', async () => {
    const { screen, onApply } = await renderMarkable({ openings: [onWall2] });
    expect(lastGesture('Tap')!.enabled.at(-1)).toBe(false);
    const summary = screen.getByTestId('capture-opening-preview-summary').props.children;
    await fireEvent.press(screen.getByTestId('capture-opening-mark'));
    expect(prompt(screen)).toBe('Tap where the opening starts.');
    expect(screen.getByTestId('capture-opening-mark-prompt').props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByTestId('capture-opening-preview-expand').props.accessibilityState).toMatchObject({ expanded: true });
    expect(screen.queryByTestId('capture-opening-zoom-help')).toBeNull();
    expect(lastGesture('Tap')!.enabled.at(-1)).toBe(true);
    await planTap(screen, [5, 0.5], 1);
    expect(prompt(screen)).toBe('Now tap where it ends.');
    expect(inPreview(screen, 'plan-mark-start')).toBeTruthy();
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.00');
    expect(screen.getByTestId('capture-opening-offset').props.value).toBe('1.00');
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toBe(summary);
    await planTap(screen, [5, 1.7], 1);
    expect(prompt(screen)).toBeUndefined();
    expect(inPreview(screen, 'plan-mark-start')).toBeNull();
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.20');
    expect(screen.getByTestId('capture-opening-offset').props.value).toBe('0.50');
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toBe('Wall 2 · 0.50 m from the start · 1.20 m wide · sill 1.00 m');
    expect(speak.mock.calls.filter(([text]) => String(text).startsWith('Marked'))).toEqual([['Marked: 0.50 m from the start, 1.20 m wide', { queue: true }]]);
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ wallIndex: 1, offset: 0.5, width: 1.2 })], 'w');
  });
  test('tap 1 at a shared corner stays on the current wall; clearly on another wall it moves the draft', async () => {
    // On wall 1: (5, 0) is its end and wall 2's start; without the preference the tie goes to wall 2.
    const { screen } = await renderMarkable({ openings: [{ ...onWall2, wallIndex: 0 }] });
    await fireEvent.press(screen.getByTestId('capture-opening-mark'));
    await planTap(screen, [5, 0], 0);
    expect(screen.getByTestId('capture-opening-wall-chip-0').props.accessibilityState.selected).toBe(true);
    expect(prompt(screen)).toBe('Now tap where it ends.');
    // The start snapped onto the wall end (5 m): the tick sits at the corner.
    const tick = inPreview(screen, 'plan-mark-start')!.props, corner = inPreview(screen, 'plan-corner-1')!.props;
    expect((tick.x1 + tick.x2) / 2).toBeCloseTo(corner.cx, 6);
    expect((tick.y1 + tick.y2) / 2).toBeCloseTo(corner.cy, 6);
    const moved = await renderMarkable({ openings: [onWall2] });
    await fireEvent.press(moved.screen.getByTestId('capture-opening-mark'));
    await planTap(moved.screen, [2.5, 0], 1);
    expect(moved.screen.getByTestId('capture-opening-wall-chip-0').props.accessibilityState.selected).toBe(true);
    expect(prompt(moved.screen)).toBe('Now tap where it ends.');
  });
  test('tap 2 on another wall asks for the same wall; a tap on no wall says "Tap on a wall."; the step stays', async () => {
    const announceError = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    try {
      const { screen } = await renderMarkable({ openings: [onWall2] });
      await fireEvent.press(screen.getByTestId('capture-opening-mark'));
      await planTap(screen, [2.5, 2], 1);
      expect(screen.getByTestId('capture-opening-mark-error').props.children).toBe('Tap on a wall.');
      expect(prompt(screen)).toBe('Tap where the opening starts.');
      await planTap(screen, [5, 0.5], 1);
      await planTap(screen, [2.5, 4], 1);
      expect(screen.getByTestId('capture-opening-mark-error').props.children).toBe('The end point must be on Wall 2 too.');
      expect(prompt(screen)).toBe('Now tap where it ends.');
      expect(announceError).toHaveBeenCalledWith('The end point must be on Wall 2 too.');
      // Too narrow after snapping.
      await planTap(screen, [5, 0.7], 1);
      expect(screen.getByTestId('capture-opening-mark-error').props.children).toBe('An opening must be at least 30 cm wide. Tap the end point again.');
      expect(prompt(screen)).toBe('Now tap where it ends.');
    } finally {
      announceError.mockRestore();
    }
  });
  test('focusing a field ends mark mode; the draft is unchanged', async () => {
    const { screen, onApply } = await renderMarkable({ openings: [onWall2] });
    await fireEvent.press(screen.getByTestId('capture-opening-mark'));
    await planTap(screen, [5, 0.5], 1);
    await fireEvent(screen.getByTestId('capture-opening-width'), 'focus');
    expect(prompt(screen)).toBeUndefined();
    expect(inPreview(screen, 'plan-mark-start')).toBeNull();
    expect(lastGesture('Tap')!.enabled.at(-1)).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ wallIndex: 1, offset: 1, width: 1 })], 'w');
  });
  const newDoor = newReviewOpening(input, [], 0, 'opening')!;
  test('the list add starts mark mode only once isScreenReaderEnabled answers false', async () => {
    let answer: (value: boolean) => void = () => {};
    jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const { screen } = await renderEditor({ openings: [], adding: newDoor, autoMark: true });
    expect(prompt(screen)).toBeUndefined();
    expect(screen.queryByTestId('capture-opening-mark')).toBeNull();
    await act(async () => answer(false));
    expect(prompt(screen)).toBe('Tap where the opening starts.');
    expect(screen.getByTestId('capture-opening-preview-expand').props.accessibilityState).toMatchObject({ expanded: true });
    jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(true));
    const voiceOver = await renderMarkable({ openings: [], adding: newDoor, autoMark: true });
    expect(prompt(voiceOver.screen)).toBeUndefined();
    expect(voiceOver.screen.queryByTestId('capture-opening-mark')).toBeNull();
  });
  test('no auto-start without autoMark (neighbour-door add, plan tap); addStateOnWall carries the source', async () => {
    const { screen } = await renderMarkable({ openings: [], adding: newDoor });
    expect(prompt(screen)).toBeUndefined();
    expect(screen.getByTestId('capture-opening-mark')).toBeTruthy();
    expect(addStateOnWall(input, [], 'opening', 0, undefined, undefined, 'list')).toMatchObject({ source: 'list' });
    expect(addStateOnWall(input, [], 'opening', 0, 2, 0.8, 'neighbour')).toMatchObject({ source: 'neighbour', opening: { width: 0.8 } });
    expect(addStateOnWall(input, [], 'opening', 0, 2)).not.toHaveProperty('source');
  });
  test('"Stop marking" keeps the default opening', async () => {
    const { screen, onAdd } = await renderMarkable({ openings: [], adding: newDoor, autoMark: true });
    expect(prompt(screen)).toBe('Tap where the opening starts.');
    await fireEvent.press(screen.getByTestId('capture-opening-mark-cancel'));
    expect(prompt(screen)).toBeUndefined();
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(newDoor);
  });
  test('a passage add marked by two taps is an OPENING with that span', async () => {
    const passage = newReviewOpening(input, [], 0, 'passage')!;
    const { screen, onAdd } = await renderMarkable({ openings: [], adding: passage, autoMark: true });
    await planTap(screen, [1.4, 0], 0);
    await planTap(screen, [3.6, 0], 0);
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPENING', kind: 'PASSAGE', wallIndex: 0, offset: 1.4, width: 2.2 }));
  });
  test('no mark button in split mode, read-only, or with a screen reader', async () => {
    const wide: ReviewOpening = { ...onWall2, width: 2 };
    const { screen } = await renderMarkable({ openings: [wide] });
    expect(screen.getByTestId('capture-opening-mark')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-opening-split'));
    expect(screen.queryByTestId('capture-opening-mark')).toBeNull();
    const readOnly = await renderMarkable({ openings: [wide], disabled: true });
    expect(readOnly.screen.queryByTestId('capture-opening-mark')).toBeNull();
    jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(true));
    const voiceOver = await renderMarkable({ openings: [wide] });
    expect(voiceOver.screen.queryByTestId('capture-opening-mark')).toBeNull();
  });
  test('review fixes: the snap distance is capped at 10 cm; a snapped mark stays on the wall', () => {
    expect(markSnapDistance(0.02)).toBe(0.1);
    expect(markSnapDistance(1)).toBe(0.1);
    expect(markSnapDistance(0.001)).toBe(0.05);
    expect(markSnap(4.99, 5, [5.03], 0.1)).toBe(5);
    expect(markSnap(0.02, 5, [-0.02], 0.1)).toBe(0);
    // 9 cm from an edge snaps at the cap, 11 cm does not.
    expect(markSnap(2.41, 5, [2.5], markSnapDistance(1))).toBe(2.5);
    expect(markSnap(2.39, 5, [2.5], markSnapDistance(1))).toBe(2.39);
  });
  test('review fixes: an untouched new opening\'s own edges are no snap targets', async () => {
    // The default door is centred on wall 1: 2.05–2.95 m. A start 5 cm before its edge stays at 2.00.
    const { screen, onAdd } = await renderMarkable({ openings: [], adding: newDoor, autoMark: true });
    expect(newDoor.offset).toBeCloseTo(2.05, 9);
    await planTap(screen, [2, 0], 0);
    await planTap(screen, [3.2, 0], 0);
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ offset: 2, width: 1.2 }));
    // An edited opening keeps its own edges as targets: 4 cm from its start edge (1.00) snaps onto it.
    const edited = await renderMarkable({ openings: [{ ...onWall2, wallIndex: 0 }] });
    await fireEvent.press(edited.screen.getByTestId('capture-opening-mark'));
    await planTap(edited.screen, [1.04, 0], 0);
    await planTap(edited.screen, [3, 0], 0);
    expect(edited.screen.getByTestId('capture-opening-offset').props.value).toBe('1.00');
  });
  test('review fixes: a screen reader turning on mid-mark ends mark mode and hides Mark and Enlarge', async () => {
    let changed: (value: boolean) => void = () => {};
    // The jest setup's mock returns a subscription; `finally` puts it back (mockRestore would leave none).
    const previous = jest.mocked(AccessibilityInfo.addEventListener).getMockImplementation();
    const listen = jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((event: string, handler: (value: boolean) => void) => {
      if (event === 'screenReaderChanged') changed = handler;
      return { remove: jest.fn() } as never;
    }) as never);
    try {
      const { screen } = await renderMarkable({ openings: [onWall2] });
      await fireEvent.press(screen.getByTestId('capture-opening-mark'));
      expect(prompt(screen)).toBe('Tap where the opening starts.');
      await act(() => changed(true));
      expect(prompt(screen)).toBeUndefined();
      expect(screen.queryByTestId('capture-opening-mark')).toBeNull();
      expect(screen.queryByTestId('capture-opening-preview-expand')).toBeNull();
      expect(lastGesture('Tap')!.enabled.at(-1)).toBe(false);
      await act(() => changed(false));
      expect(screen.getByTestId('capture-opening-preview-expand')).toBeTruthy();
      expect(prompt(screen)).toBeUndefined();
    } finally {
      if (previous) listen.mockImplementation(previous);
      else listen.mockRestore();
    }
  });
  test('mark strings exist in TR and EN', () => {
    for (const key of ['mark', 'markCancel', 'markStart', 'markEnd', 'markSameWall', 'markMiss', 'markTooNarrow', 'markDone']) {
      for (const language of ['tr', 'en']) expect(i18n.exists(`capture.openings.${key}`, { lng: language })).toBe(true);
    }
    expect(i18n.getFixedT('tr')('capture.openings.markDone', { offset: '0,50', width: '1,20' })).toBe('İşaretlendi: başından 0,50 m, genişlik 1,20 m');
  });

  // P3-2f8c: draggable span handles on the enlarged plan.
  const handleBar = (screen: Screen, end: 'start' | 'end') => inPreview(screen, `plan-span-handle-${end}`);
  test('P3-2f8c: after a mark the handles show at the span; an opening opened with the plan enlarged shows them too (Q1)', async () => {
    const { screen } = await renderMarkable({ openings: [onWall2] });
    expect(handleBar(screen, 'start')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-opening-mark'));
    // Mark mode: no handles while marking.
    expect(handleBar(screen, 'start')).toBeNull();
    await planTap(screen, [5, 0.5], 1);
    expect(handleBar(screen, 'start')).toBeNull();
    await planTap(screen, [5, 1.7], 1);
    // Wall 2 runs along z from (5, 0): the bars sit at 0.50 m and 1.70 m.
    const c1 = inPreview(screen, 'plan-corner-1')!.props, c2 = inPreview(screen, 'plan-corner-2')!.props;
    const pixelsPerMetre = (c2.cy - c1.cy) / 4;
    const middle = (bar: { props: Record<string, number> }) => (bar.props.y1! + bar.props.y2!) / 2;
    expect(middle(handleBar(screen, 'start')!)).toBeCloseTo(c1.cy + 0.5 * pixelsPerMetre, 6);
    expect(middle(handleBar(screen, 'end')!)).toBeCloseTo(c1.cy + 1.7 * pixelsPerMetre, 6);
    expect(screen.getByTestId('capture-opening-drag-help')).toBeTruthy();
    const opened = await renderMarkable({ openings: [onWall2] });
    expect(handleBar(opened.screen, 'end')).toBeNull();
    await fireEvent.press(opened.screen.getByTestId('capture-opening-preview-expand'));
    expect(handleBar(opened.screen, 'start')).toBeTruthy();
    expect(handleBar(opened.screen, 'end')).toBeTruthy();
  });
  test('P3-2f8c: a mocked end drag updates the width field and the summary live; steppers still work afterwards', async () => {
    const onWall1: ReviewOpening = { ...window, id: 'w', wallIndex: 0, offset: 0.5, width: 1 };
    const { screen, onApply } = await renderMarkable({ openings: [onWall1] });
    await fireEvent.press(screen.getByTestId('capture-opening-preview-expand'));
    // Identity camera on the 360 pt placeholder canvas: screen = SVG × 0.6.
    const c0 = inPreview(screen, 'plan-corner-0')!.props, c1 = inPreview(screen, 'plan-corner-1')!.props;
    const pixelsPerMetre = (c1.cx - c0.cx) / 5;
    const at = (along: number) => ({ id: 1, x: (c0.cx + along * pixelsPerMetre) * 0.6, y: c0.cy * 0.6 + 8 });
    const event = (touch: { id: number; x: number; y: number }) => ({ numberOfTouches: 1, allTouches: [touch], changedTouches: [touch] });
    const pan = () => lastGestureWith('Pan', 'manualActivation')!.handlers as unknown as Record<string, (...args: unknown[]) => void>;
    const manager = fakeStateManager();
    await act(() => { pan().onTouchesDown!(event(at(1.5)), manager); pan().onTouchesMove!(event(at(1.8)), manager); });
    expect(manager.activate).toHaveBeenCalled();
    await act(() => { pan().onStart!(); pan().onUpdate!({}); });
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.30');
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toBe('Wall 1 · 0.50 m from the start · 1.30 m wide · sill 1.00 m');
    await act(() => { pan().onTouchesMove!(event(at(2)), manager); pan().onUpdate!({}); pan().onFinalize!(); });
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.50');
    expect(screen.getByTestId('capture-opening-offset').props.value).toBe('0.50');
    expect(screen.getByTestId('capture-opening-preview-summary').props.children).toBe('Wall 1 · 0.50 m from the start · 1.50 m wide · sill 1.00 m');
    // The width stepper starts from the dragged span (centre anchor: 1.55 wide at 0.475).
    await fireEvent.press(screen.getByTestId('capture-opening-width-plus'));
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.55');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ wallIndex: 0, width: 1.55, offset: 0.475 })], 'w');
  });
  test('P3-2f8c: no handles with a screen reader, in split mode or read-only', async () => {
    const wide: ReviewOpening = { ...onWall2, width: 2 };
    const { screen } = await renderMarkable({ openings: [wide] });
    await fireEvent.press(screen.getByTestId('capture-opening-preview-expand'));
    expect(handleBar(screen, 'start')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-opening-split'));
    expect(handleBar(screen, 'start')).toBeNull();
    expect(screen.queryByTestId('capture-opening-drag-help')).toBeNull();
    const readOnly = await renderMarkable({ openings: [wide], disabled: true });
    await fireEvent.press(readOnly.screen.getByTestId('capture-opening-preview-expand'));
    expect(handleBar(readOnly.screen, 'start')).toBeNull();
    jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockImplementation(() => Promise.resolve(true));
    const voiceOver = await renderMarkable({ openings: [wide] });
    expect(voiceOver.screen.queryByTestId('capture-opening-preview-expand')).toBeNull();
    expect(handleBar(voiceOver.screen, 'start')).toBeNull();
    expect(lastGestureWith('Pan', 'manualActivation')!.enabled.at(-1)).toBe(false);
  });
  test('P3-2f8c: drag help in TR and EN', () => {
    expect(i18n.getFixedT('en')('capture.openings.dragHelp')).toBe('Drag an end bar to change the width, or the middle to move it. Pinch to zoom; drag with two fingers to move.');
    expect(i18n.getFixedT('tr')('capture.openings.dragHelp')).toBe('Uçlardaki çubukları sürükleyerek genişliği, ortasından sürükleyerek yerini değiştir. İki parmakla yakınlaştırıp kaydırabilirsin.');
    expect(i18n.getFixedT('en')('capture.openings.planHelp')).toContain('thicker with an orange outline');
    expect(i18n.getFixedT('tr')('capture.openings.planHelp')).toContain('kalın ve turuncu kenarlı');
  });
});

describe('P3-2f8c: dragSpan', () => {
  const span = { offset: 1, width: 1 };
  test('start and end snap onto a neighbour\'s edge within the snap distance; the other edge stays', () => {
    expect(dragSpan(span, 'start', 0.66, 5, [0.7], 0.05)).toEqual({ offset: 0.7, width: 1.3 });
    expect(dragSpan(span, 'end', 2.46, 5, [2.5], 0.05)).toEqual({ offset: 1, width: 1.5 });
    // Beyond the snap distance: the 1 cm grid.
    expect(dragSpan(span, 'end', 2.434, 5, [2.5], 0.05)).toEqual({ offset: 1, width: 1.43 });
  });
  test('the start cannot pass end − 0.30; the end clamps at the wall length', () => {
    expect(dragSpan(span, 'start', 1.9, 5, [], 0.05)).toEqual({ offset: 1.7, width: 0.3 });
    expect(dragSpan(span, 'start', -0.4, 5, [], 0.05)).toEqual({ offset: 0, width: 2 });
    expect(dragSpan(span, 'end', 1.1, 5, [], 0.05)).toEqual({ offset: 1, width: 0.3 });
    expect(dragSpan(span, 'end', 7, 5, [], 0.05)).toEqual({ offset: 1, width: 4 });
  });
  test('a span already 0.25 m wide stays draggable with a minimum of 0.25', () => {
    const narrow = { offset: 1, width: 0.25 };
    expect(dragSpan(narrow, 'end', 1.1, 5, [], 0.05)).toEqual({ offset: 1, width: 0.25 });
    expect(dragSpan(narrow, 'start', 1.2, 5, [], 0.05)).toEqual({ offset: 1, width: 0.25 });
    expect(dragSpan(narrow, 'end', 1.6, 5, [], 0.05)).toEqual({ offset: 1, width: 0.6 });
  });
  test('the body keeps its width and clamps at both wall ends; on a wall shorter than the span it clamps to 0', () => {
    expect(dragSpan(span, 'body', 2.234, 5, [], 0.05)).toEqual({ offset: 2.23, width: 1 });
    expect(dragSpan(span, 'body', -1, 5, [], 0.05)).toEqual({ offset: 0, width: 1 });
    expect(dragSpan(span, 'body', 4.5, 5, [], 0.05)).toEqual({ offset: 4, width: 1 });
    expect(dragSpan({ offset: 0, width: 1.2 }, 'body', 0.3, 1, [], 0.05)).toEqual({ offset: 0, width: 1.2 });
  });
  test('the body snaps only on a real target hit; with two hits the smaller delta wins, a tie goes to the start', () => {
    // Start 3 cm from a neighbour at 2.0, end (3.03) not near anything: snaps the start.
    expect(dragSpan(span, 'body', 2.03, 5, [2], 0.05)).toEqual({ offset: 2, width: 1 });
    // End (3.04) 2 cm from 3.06, start 4 cm from 2.0: the end wins.
    expect(dragSpan(span, 'body', 2.04, 5, [2, 3.06], 0.05)).toEqual({ offset: 2.06, width: 1 });
    // Both 3 cm away: the start wins.
    expect(dragSpan(span, 'body', 2.03, 5, [2, 3.06], 0.05)).toEqual({ offset: 2, width: 1 });
    // No hit: the 1 cm grid, not a snap.
    expect(dragSpan(span, 'body', 2.437, 5, [2.3, 3.6], 0.05)).toEqual({ offset: 2.44, width: 1 });
    // The wall end is a real target too.
    expect(dragSpan(span, 'body', 3.97, 5, [], 0.05)).toEqual({ offset: 4, width: 1 });
  });
  test('2.9996 on a 3.000 m wall is rounded, then clamped: never past the wall', () => {
    const end = dragSpan({ offset: 1, width: 1 }, 'end', 2.9996, 3, [], 0.05);
    expect(end.offset + end.width).toBeLessThanOrEqual(3);
    expect(end).toEqual({ offset: 1, width: 2 });
    const body = dragSpan({ offset: 1, width: 1.0004 }, 'body', 1.9996, 3, [], 0.01);
    expect(body.offset + body.width).toBeLessThanOrEqual(3 + 1e-12);
  });
  test('the draft\'s own old edges are no targets: an end 4 cm past its old edge is not pulled back', () => {
    // The editor passes only the other openings' edges; with the old end (2.0) as a target it would snap back.
    expect(dragSpan(span, 'end', 2.04, 5, [], 0.05)).toEqual({ offset: 1, width: 1.04 });
    expect(dragSpan(span, 'end', 2.04, 5, [2], 0.05)).toEqual({ offset: 1, width: 1 });
  });
});
