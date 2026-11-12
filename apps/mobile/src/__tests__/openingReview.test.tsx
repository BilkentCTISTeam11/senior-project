import { readFileSync } from 'fs';
import { join } from 'path';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { buildCapturePayload } from '../capture/flow';
import { OpeningEditor, OpeningList, type ReviewOpening } from '../capture/OpeningList';
import { foldingPositionOf, openingWithKind, OPENING_KINDS, showsSwing, splitCapturedOpening, type CapturedOpening } from '../capture/openingEdits';
import { isChecked, openingEditorDirty, openingReviewReasons, openingsToCheck, reviewSelectedWall, sheetDragOutcome } from '../capture/openingReview';
import { animationLog, gestureRecords, resetAnimationLog, resetGestures, setReducedMotion } from '../test-utils/gestureMocks';
import { normalizeCapture } from '../capture/normalizeCapture';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import { getCaptureKeyDef, OPENING_KIND_REGISTRY_KEY, OpeningKindSchema } from '@keyif/scene-schema';
import { Choice, OpeningEditors } from '../rooms/OpeningEditors';
import { rectangle, validateCapturedOpenings } from '../rooms/configurator';
import i18n from '../i18n';


jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn() } }));
// The opening editor draws a live plan preview (P3-2f6b).
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../rooms/rooms.api', () => ({ createDesign: jest.fn() }));

const polygon = rectangle(5, 4);
const window: CapturedOpening = { type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 1, wallIndex: 0, offset: 1, swing: 'NONE' };
const door: CapturedOpening = { type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, wallIndex: 1, offset: 1, swing: 'INWARD_LEFT' };

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

describe('openingReviewReasons (P3-2f §4)', () => {
  test('WIDE from 1.50 m, not 1.49 m', () => {
    expect(openingReviewReasons([{ ...window, width: 1.49 }, { ...window, width: 1.5, wallIndex: 2 }]))
      .toEqual([[], [{ code: 'WIDE' }]]);
  });
  test('CONFIDENCE for medium and low, from the confidences list or else the stored captureConfidence', () => {
    const openings = [0, 1, 2].map((wallIndex) => ({ ...window, wallIndex }));
    expect(openingReviewReasons(openings, ['high', 'medium', 'low'])).toEqual([
      [], [{ code: 'CONFIDENCE', level: 'medium' }], [{ code: 'CONFIDENCE', level: 'low' }],
    ]);
    expect(openingReviewReasons(openings.map((opening, i) => ({ ...opening, captureConfidence: (['high', 'medium', 'low'] as const)[i] }))))
      .toEqual([[], [{ code: 'CONFIDENCE', level: 'medium' }], [{ code: 'CONFIDENCE', level: 'low' }]]);
    // The review list wins over a stored value.
    expect(openingReviewReasons([{ ...window, captureConfidence: 'low' }], ['high'])).toEqual([[]]);
  });
  test('ADJACENT within a 0.30 m edge gap on the same wall, not at 0.31 m or on another wall', () => {
    const at = (gap: number) => openingReviewReasons([window, { ...window, offset: window.offset + window.width + gap }]);
    expect(at(0.3)).toEqual([[{ code: 'ADJACENT', neighbours: [1] }], [{ code: 'ADJACENT', neighbours: [0] }]]);
    expect(at(0)).toEqual([[{ code: 'ADJACENT', neighbours: [1] }], [{ code: 'ADJACENT', neighbours: [0] }]]);
    expect(at(0.31)).toEqual([[], []]);
    expect(openingReviewReasons([window, { ...window, wallIndex: 2 }])).toEqual([[], []]);
    // The neighbour on the left counts as well.
    expect(openingReviewReasons([{ ...window, offset: 3 }, { ...window, offset: 1.5, width: 1.2 }])[0]).toEqual([{ code: 'ADJACENT', neighbours: [1] }]);
  });
  test('an explicit kind clears every reason; its unchecked neighbour keeps ADJACENT', () => {
    const wide = { ...window, width: 2.4, captureConfidence: 'low' as const };
    expect(openingReviewReasons([{ ...wide, kind: 'WINDOW' }, { ...window, offset: 3.4, width: 1 }])).toEqual([
      [], [{ code: 'ADJACENT', neighbours: [0] }],
    ]);
  });
  test('the check order is low confidence first, then the widest', () => {
    const openings = [
      { ...window, width: 1.6, wallIndex: 0 }, { ...window, width: 2.2, wallIndex: 1 },
      { ...window, width: 0.8, wallIndex: 2, captureConfidence: 'low' as const }, { ...window, width: 0.8, wallIndex: 3 },
    ];
    expect(openingsToCheck(openings, openingReviewReasons(openings))).toEqual([2, 1, 0]);
  });
});

describe('kind edits (P3-2f §5.2)', () => {
  test.each([
    ['DOOR', 'DOOR'], ['SLIDING_DOOR', 'DOOR'], ['WINDOW', 'WINDOW'], ['FIXED_GLAZING', 'WINDOW'], ['PASSAGE', 'OPENING'],
  ] as const)('%s sets type %s and writes the kind', (kind, type) => {
    const next = openingWithKind(polygon, door, kind);
    expect(next).toMatchObject({ kind, type });
    if (type !== 'DOOR') expect(next.swing).toBe('NONE');
    if (type !== 'WINDOW') expect(next.sillHeight).toBe(0);
  });
  test('a plain door keeps its swing; a sliding door is forced to NONE', () => {
    expect(openingWithKind(polygon, door, 'DOOR').swing).toBe('INWARD_LEFT');
    expect(openingWithKind(polygon, door, 'SLIDING_DOOR').swing).toBe('NONE');
    expect(showsSwing({ type: 'DOOR', kind: 'DOOR' })).toBe(true);
    expect(showsSwing({ type: 'DOOR' })).toBe(true);
    for (const kind of ['SLIDING_DOOR', 'FOLDING_GLAZING'] as const) expect(showsSwing({ type: 'DOOR', kind })).toBe(false);
  });
  test('folding glazing: floor level is a DOOR at sill 0, a parapet a WINDOW at 0.90 m or the current parapet sill', () => {
    expect(foldingPositionOf(window)).toBe('parapet');
    expect(foldingPositionOf({ ...window, sillHeight: 0.29 })).toBe('floor');
    expect(foldingPositionOf(door)).toBe('floor');
    expect(openingWithKind(polygon, window, 'FOLDING_GLAZING')).toMatchObject({ type: 'WINDOW', sillHeight: 1, swing: 'NONE', kind: 'FOLDING_GLAZING' });
    expect(openingWithKind(polygon, door, 'FOLDING_GLAZING')).toMatchObject({ type: 'DOOR', sillHeight: 0, swing: 'NONE' });
    expect(openingWithKind(polygon, window, 'FOLDING_GLAZING', 'floor')).toMatchObject({ type: 'DOOR', sillHeight: 0, swing: 'NONE' });
    expect(openingWithKind(polygon, door, 'FOLDING_GLAZING', 'parapet')).toMatchObject({ type: 'WINDOW', sillHeight: 0.9, swing: 'NONE' });
  });
  test('split: the door part is a DOOR kind and the remainder keeps the original effective kind', () => {
    const input = { floorPolygon: polygon, ceilingHeight: 2.6 };
    expect(splitCapturedOpening(input, { ...window, width: 2 }, { doorWidth: 0.9, doorSide: 'end' })!.map((part) => part.kind)).toEqual(['WINDOW', 'DOOR']);
    expect(splitCapturedOpening(input, { ...window, width: 2, kind: 'FIXED_GLAZING' }, { doorWidth: 0.9, doorSide: 'start' })!.map((part) => part.kind))
      .toEqual(['FIXED_GLAZING', 'DOOR']);
    expect(splitCapturedOpening(input, { ...window, type: 'OPENING', sillHeight: 0, width: 2 }, { doorWidth: 0.9, doorSide: 'end' })!.map((part) => part.kind))
      .toEqual(['PASSAGE', 'DOOR']);
  });
  test.each(['start', 'end'] as const)('split edges: a 1.20 m window with a 0.90 m door at the %s stays inside its span', (doorSide) => {
    const neighbour: CapturedOpening = { ...door, wallIndex: 0, offset: window.offset + window.width };
    const parts = splitCapturedOpening({ floorPolygon: polygon, ceilingHeight: 2.6 }, window, { doorWidth: 0.9, doorSide })!;
    const spans = parts.map((part) => [part.offset, part.offset + part.width] as const).sort((a, b) => a[0] - b[0]);
    expect(spans[0]![0]).toBe(window.offset);
    expect(spans[0]![1]).toBe(spans[1]![0]);
    expect(spans[1]![1]).toBeCloseTo(window.offset + window.width, 9);
    expect(spans[1]![1]).toBeLessThanOrEqual(window.offset + window.width + 1e-9);
    parts.forEach((part) => expect(part.width).toBeGreaterThanOrEqual(0.3));
    expect(parts.find((part) => part.type === 'DOOR')!.width).toBeCloseTo(0.9, 9);
    expect(validateCapturedOpenings(polygon, [...parts, neighbour], 2.6).filter((issue) => issue.blocking)).toEqual([]);
  });
});

describe('buildCapturePayload (P3-2f §3.2)', () => {
  test('carries kind and RoomPlan confidence, and drops a kind that does not fit the type', () => {
    const raw = sampleScanV2();
    raw.doors[0]!.confidence = 'medium';
    const { input, meta } = normalizeCapture(raw);
    const index = input.openings.findIndex((opening) => opening.type === 'DOOR');
    const openings = input.openings.map((opening, i) => i === index ? { ...opening, kind: 'SLIDING_DOOR' as const }
      : { ...opening, kind: 'PASSAGE' as const });
    const { payload } = buildCapturePayload({ input: { ...input, openings }, meta, level: null, saveColors: true });
    expect(payload.openings[index]).toMatchObject({ kind: 'SLIDING_DOOR', captureConfidence: 'medium' });
    payload.openings.forEach((opening, i) => {
      if (i !== index) expect(opening).not.toHaveProperty('kind');
      expect(opening.captureConfidence).toBe(meta.openings[i]!.confidence);
    });
  });
});

describe('OpeningList / OpeningEditor without the store', () => {
  test('the shared components never import the capture store', () => {
    const source = readFileSync(join(__dirname, '../capture/OpeningList.tsx'), 'utf8');
    expect(source).not.toMatch(/from '\.\/store'/);
  });
  const openings: ReviewOpening[] = [
    { ...window, width: 2, id: 'a', captureConfidence: 'medium' },
    { ...door, id: 'b', kind: 'DOOR' },
    { ...window, wallIndex: 2, width: 0.8, id: 'c', captureConfidence: 'low' },
  ];
  test('lists the openings to check with their reasons and the full list; rows call onSelect', async () => {
    const onSelect = jest.fn();
    const screen = await render(<OpeningList openings={openings} issues={[]} disabled={false} onSelect={onSelect} />);
    expect(screen.getByText(i18n.t('capture.openings.checkTitle', { count: 2 }))).toBeTruthy();
    expect(screen.getByText(i18n.t('capture.openings.checkHelp'))).toBeTruthy();
    expect(screen.queryByTestId('capture-opening-check-1')).toBeNull();
    const check = screen.getByTestId('capture-opening-check-0');
    expect(check.props.accessibilityLabel).toBe(['Window · Wall 1 · 2.00 m', 'Wide opening (2.00 m)',
      i18n.t('capture.openings.mediumConfidence')].join(' · '));
    // Low confidence first.
    const order = screen.getAllByTestId(/^capture-opening-check-/).map((node) => node.props.testID);
    expect(order).toEqual(['capture-opening-check-2', 'capture-opening-check-0']);
    expect(screen.getByTestId('capture-opening-check-2').props.accessibilityLabel).toContain(i18n.t('capture.openings.lowConfidence'));
    expect(screen.getByTestId('capture-opening-1').props.accessibilityLabel).toBe('Door · Wall 2 · 0.90 m · Checked');
    expect(screen.getByText('Checked')).toBeTruthy();
    expect(screen.getByTestId('capture-opening-0').props.accessibilityLabel).toContain('Wide opening (2.00 m)');
    await fireEvent.press(check);
    await fireEvent.press(screen.getByTestId('capture-opening-1'));
    expect(onSelect.mock.calls).toEqual([[0], [1]]);
  });
  test('confidences override the stored value; no section when nothing is flagged', async () => {
    const screen = await render(<OpeningList openings={[openings[2]!]} confidences={['high']} issues={[]} disabled={false} onSelect={jest.fn()} />);
    expect(screen.queryByTestId('capture-openings-check')).toBeNull();
  });

  const renderEditor = (index: number, list = openings) => {
    const onApply = jest.fn(() => true), onRemove = jest.fn(() => true), onClose = jest.fn();
    return render(<OpeningEditor polygon={polygon} ceilingHeight={2.6} openings={list} index={index} disabled={false}
      onApply={onApply} onRemove={onRemove} onClose={onClose} />).then((screen) => ({ screen, onApply, onRemove, onClose }));
  };
  const pick = async (screen: Awaited<ReturnType<typeof render>>, testID: string, value: string) => {
    await fireEvent.press(screen.getByTestId(testID));
    await fireEvent.press(screen.getByTestId(`${testID}-option-${value}`));
  };

  test('Bitti writes the shown kind even when unchanged, through onApply', async () => {
    const { screen, onApply, onClose } = await renderEditor(0);
    expect(screen.getByTestId('capture-opening-kind').props.accessibilityLabel).toBe('Window, Type');
    expect(screen.getByText(i18n.t('capture.openings.kindHelp'))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [{ ...openings[0], kind: 'WINDOW' }], 'a');
    expect(onClose).toHaveBeenCalled();
  });
  test('the six kinds are radios in order; the shown kind is selected', async () => {
    const { screen } = await renderEditor(0);
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    // The wall chips are radios too (P3-2f6b): only the kind options here.
    const radios = screen.getAllByRole('radio').filter((radio) => radio.props.testID.startsWith('capture-opening-kind-option-'));
    expect(radios.map((radio) => radio.props.accessibilityLabel ?? radio.props.testID)).toEqual(
      ['DOOR', 'SLIDING_DOOR', 'WINDOW', 'FIXED_GLAZING', 'FOLDING_GLAZING', 'PASSAGE'].map((kind) => `capture-opening-kind-option-${kind}`));
    expect(radios.map((radio) => radio.props.accessibilityState.selected)).toEqual([false, false, true, false, false, false]);
    expect(screen.getByRole('radio', { name: 'Folding balcony glazing' })).toBeTruthy();
  });
  test('a sliding door hides the swing and commits swing NONE', async () => {
    const { screen, onApply } = await renderEditor(1);
    expect(screen.getByTestId('capture-opening-swing')).toBeTruthy();
    await pick(screen, 'capture-opening-kind', 'SLIDING_DOOR');
    expect(screen.queryByTestId('capture-opening-swing')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(1, [expect.objectContaining({ kind: 'SLIDING_DOOR', type: 'DOOR', swing: 'NONE' })], 'b');
  });
  test('folding glazing asks floor level or parapet, which sets type and sill, and never shows a swing', async () => {
    const { screen, onApply } = await renderEditor(1);
    await pick(screen, 'capture-opening-kind', 'FOLDING_GLAZING');
    expect(screen.getByTestId('capture-opening-folding-position').props.accessibilityLabel).toBe('At floor level, Where the glass starts');
    expect(screen.queryByTestId('capture-opening-swing')).toBeNull();
    expect(screen.queryByTestId('capture-opening-sill')).toBeNull();
    await pick(screen, 'capture-opening-folding-position', 'parapet');
    expect(screen.getByTestId('capture-opening-sill').props.value).toBe('0.90');
    await fireEvent.press(screen.getByTestId('capture-opening-folding-position'));
    expect(screen.getByRole('radio', { name: 'On a parapet' }).props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByRole('radio', { name: 'On a parapet' }));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenLastCalledWith(1, [expect.objectContaining({ kind: 'FOLDING_GLAZING', type: 'WINDOW', sillHeight: 0.9, swing: 'NONE' })], 'b');
  });
  test('a split hands both parts to onApply with their kinds', async () => {
    const { screen, onApply } = await renderEditor(0);
    await fireEvent.press(screen.getByTestId('capture-opening-split'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ type: 'WINDOW', kind: 'WINDOW' }), expect.objectContaining({ type: 'DOOR', kind: 'DOOR' })], 'a');
  });
  test('Hide calls onRemove; a refused apply keeps the editor open', async () => {
    const { screen, onApply, onRemove, onClose } = await renderEditor(0);
    onApply.mockReturnValueOnce(false);
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onClose).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('capture-opening-hide'));
    expect(onRemove).toHaveBeenCalledWith(0);
    expect(onClose).toHaveBeenCalled();
  });
});

test('Choice options expose selected and disabled, and a disabled option keeps its reason as a hint', async () => {
  const onSelect = jest.fn();
  const screen = await render(<Choice testID="choice" label="Type" value="Door" selected="DOOR" onSelect={onSelect}
    options={[{ value: 'DOOR', label: 'Door' }, { value: 'WINDOW', label: 'Window', disabled: true, hint: 'Linked to another room.' }]} />);
  await fireEvent.press(screen.getByTestId('choice'));
  const [first, second] = screen.getAllByRole('radio');
  expect(first!.props.accessibilityState).toMatchObject({ selected: true, disabled: false });
  expect(second!.props.accessibilityState).toMatchObject({ selected: false, disabled: true });
  expect(second!.props.accessibilityHint).toBe('Linked to another room.');
  await fireEvent.press(second!);
  expect(onSelect).not.toHaveBeenCalled();
});

describe('2f2 review fixes', () => {
  test('a kind that does not fit the type is not "checked": the reasons stay', () => {
    const wide = { ...window, width: 2 };
    expect(isChecked({ ...wide, kind: 'PASSAGE' })).toBe(false);
    expect(isChecked({ ...wide, kind: 'FIXED_GLAZING' })).toBe(true);
    expect(openingReviewReasons([{ ...wide, kind: 'PASSAGE' }])).toEqual([[{ code: 'WIDE' }]]);
  });
  test('a row with a mismatched kind shows no "Checked" and its effective kind', async () => {
    const screen = await render(<OpeningList openings={[{ ...door, kind: 'WINDOW' }]} issues={[]} disabled={false} onSelect={jest.fn()} />);
    expect(screen.getByTestId('capture-opening-0').props.accessibilityLabel).toBe('Door · Wall 2 · 0.90 m');
    expect(screen.queryByText('Checked')).toBeNull();
  });
  test('re-selecting folding glazing keeps the type-based position, even on a low parapet sill', () => {
    const parapet: CapturedOpening = { ...window, kind: 'FOLDING_GLAZING', sillHeight: 0.2 };
    expect(openingWithKind(polygon, parapet, 'FOLDING_GLAZING')).toMatchObject({ type: 'WINDOW', sillHeight: 0.2 });
    expect(openingWithKind(polygon, parapet, 'FOLDING_GLAZING', 'parapet')).toMatchObject({ type: 'WINDOW', sillHeight: 0.2 });
    const floor: CapturedOpening = { ...door, kind: 'FOLDING_GLAZING', swing: 'NONE' };
    expect(openingWithKind(polygon, floor, 'FOLDING_GLAZING')).toMatchObject({ type: 'DOOR', sillHeight: 0 });
    expect(openingWithKind(polygon, floor, 'FOLDING_GLAZING', 'parapet')).toMatchObject({ type: 'WINDOW', sillHeight: 0.9 });
    // Switching into folding glazing still follows the sill.
    expect(openingWithKind(polygon, { ...window, sillHeight: 0.2 }, 'FOLDING_GLAZING')).toMatchObject({ type: 'DOOR', sillHeight: 0 });
  });
  test('re-picking the kind in effect in the editor changes nothing', async () => {
    const onApply = jest.fn(() => true);
    const parapet: ReviewOpening = { ...window, kind: 'FOLDING_GLAZING', sillHeight: 0.2 };
    const screen = await render(<OpeningEditor polygon={polygon} ceilingHeight={2.6} openings={[parapet]} index={0} disabled={false}
      onApply={onApply} onRemove={jest.fn()} onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    await fireEvent.press(screen.getByTestId('capture-opening-kind-option-FOLDING_GLAZING'));
    expect(screen.getByTestId('capture-opening-folding-position').props.accessibilityLabel).toBe('On a parapet, Where the glass starts');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [parapet], undefined);
  });
  test('a hidden swing is NONE from the start', async () => {
    const onApply = jest.fn(() => true);
    const screen = await render(<OpeningEditor polygon={polygon} ceilingHeight={2.6} openings={[{ ...door, kind: 'SLIDING_DOOR' }]} index={0}
      disabled={false} onApply={onApply} onRemove={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByTestId('capture-opening-swing')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(onApply).toHaveBeenCalledWith(0, [expect.objectContaining({ kind: 'SLIDING_DOOR', swing: 'NONE' })], undefined);
  });
  test('a 2f0 merge keeps the lower confidence of the two parts', () => {
    const raw = sampleScanV2();
    // A second, narrower part of the door on the same wall (0.95–1.85 m), with a low confidence.
    raw.doors.push({ ...raw.doors[0]!, identifier: 'door-part', confidence: 'low', transform: captureTransform(1.4, 1.05, 0) });
    const { input, meta } = normalizeCapture(raw);
    const index = input.openings.findIndex((opening) => opening.type === 'DOOR');
    expect(input.openings.filter((opening) => opening.type === 'DOOR')).toHaveLength(1);
    expect(meta.openings[index]!.confidence).toBe('low');
    expect(input.openings[index]!.captureConfidence).toBe('low');
  });
  test('reason lines under the check rows are hidden from VoiceOver; the row label speaks them', async () => {
    const screen = await render(<OpeningList openings={[{ ...window, width: 2 }]} issues={[]} disabled={false} onSelect={jest.fn()} />);
    expect(screen.getByTestId('capture-opening-check-0').props.accessibilityLabel).toContain('Wide opening (2.00 m)');
    expect(screen.queryByText('Wide opening (2.00 m)')).toBeNull();
    expect(screen.getByText('Wide opening (2.00 m)', { includeHiddenElements: true })).toBeTruthy();
  });
  test('Choice options sit in a radio group; a disabled option shows its reason', async () => {
    const screen = await render(<Choice testID="choice" label="Type" value="Door" selected="DOOR" onSelect={jest.fn()}
      options={[{ value: 'DOOR', label: 'Door' }, { value: 'WINDOW', label: 'Window', disabled: true, hint: 'Linked to another room.' }]} />);
    await fireEvent.press(screen.getByTestId('choice'));
    expect(screen.getByTestId('choice-options').props).toMatchObject({ accessibilityRole: 'radiogroup', accessibilityLabel: 'Type' });
    expect(screen.getByTestId('choice-option-WINDOW-reason', { includeHiddenElements: true }).props.children).toBe('Linked to another room.');
    expect(screen.queryByTestId('choice-option-DOOR-reason', { includeHiddenElements: true })).toBeNull();
  });
  test.each(['tr', 'en'] as const)('kind labels match the capture registry in %s (DOOR is the generic "Kapı", §3.1)', (language) => {
    const t = i18n.getFixedT(language);
    expect([...OPENING_KINDS]).toEqual(OpeningKindSchema.options);
    for (const kind of OPENING_KINDS) {
      const key = OPENING_KIND_REGISTRY_KEY[kind];
      if (kind === 'DOOR') { expect(t('capture.openings.kinds.DOOR')).toBe(t('configurator.DOOR')); continue; }
      if (!key) continue;
      const def = getCaptureKeyDef(key)!;
      expect(t(`capture.openings.kinds.${kind}`)).toBe(language === 'tr' ? def.nameTr : def.nameEn);
    }
  });
});

describe('P3-2f6a: the review plan\'s selected wall', () => {
  test('selected opening > add-flow wall > level wall', () => {
    expect(reviewSelectedWall({ selectedOpening: { wallIndex: 2 }, levelWall: 0 })).toBe(2);
    expect(reviewSelectedWall({ selectedOpening: { wallIndex: 2 }, adding: { opening: { wallIndex: 3 } }, levelWall: 0 })).toBe(2);
    expect(reviewSelectedWall({ adding: { opening: { wallIndex: 3 } }, levelWall: 0 })).toBe(3);
    expect(reviewSelectedWall({ adding: { noRoomWall: 1 }, levelWall: 0 })).toBe(1);
    expect(reviewSelectedWall({ adding: {}, levelWall: 0 })).toBe(0);
    expect(reviewSelectedWall({ levelWall: 0 })).toBe(0);
    expect(reviewSelectedWall({})).toBeUndefined();
  });
});

describe('P3-2f7a: plain texts', () => {
  const editor = (openings: ReviewOpening[]) => render(<OpeningEditor polygon={polygon} ceilingHeight={2.6} openings={openings} index={0}
    disabled={false} onApply={jest.fn(() => true)} onRemove={jest.fn()} onClose={jest.fn()} />);
  test('the sill and split help lines render under their controls on a window', async () => {
    const screen = await editor([{ ...window, width: 2 }]);
    expect(screen.getByText('Sill height (m)')).toBeTruthy();
    expect(screen.getByTestId('capture-opening-sill-help').props.children).toBe(i18n.t('capture.openings.sillHelp'));
    expect(screen.getByRole('button', { name: 'Split into a door and the part beside it' })).toBeTruthy();
    expect(screen.getByTestId('capture-opening-split-help').props.children).toBe(i18n.t('capture.openings.splitHelp'));
    expect(screen.queryByTestId('capture-opening-swing-help')).toBeNull();
  });
  test('the swing help renders under the swing choice of a plain door', async () => {
    const screen = await editor([door]);
    expect(screen.getByTestId('capture-opening-swing').props.accessibilityLabel).toBe('Inward, left hinge, Hinge side and opening direction');
    expect(screen.getByTestId('capture-opening-swing-help').props.children).toBe(i18n.t('capture.openings.swingHelp'));
    expect(screen.queryByTestId('capture-opening-sill-help')).toBeNull();
    expect(screen.queryByTestId('capture-opening-split-help')).toBeNull();
  });
  test('the configurator screen keeps its own sill and swing labels', async () => {
    await act(() => i18n.changeLanguage('tr'));
    try {
      const doc = [
        { id: 'w', type: 'WINDOW' as const, wallIndex: 0, offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' as const },
        { id: 'd', type: 'DOOR' as const, wallIndex: 1, offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' as const },
      ];
      const screen = await render(<OpeningEditors polygon={polygon} openings={doc} onChange={jest.fn()} errors={[]} />);
      expect(screen.getByText('Pencere eşiği (m)')).toBeTruthy();
      expect(screen.getByText('Kapı açılış yönü')).toBeTruthy();
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });
  test.each(['tr', 'en'] as const)('the reworded texts in %s', (language) => {
    const t = i18n.getFixedT(language);
    expect(t('capture.openings.anchor')).toBe(language === 'tr' ? 'Genişlik değişince yerinde kalan kenar' : 'Edge that stays put when the width changes');
    expect(t('capture.openings.foldingPosition')).toBe(language === 'tr' ? 'Cam nereden başlıyor' : 'Where the glass starts');
    expect(t('capture.openings.frameHelp')).toMatch(language === 'tr' ? /^Tarama / : /^The scan /);
    expect(t('capture.openings.reasons.RANGE')).not.toMatch(/eşik|offset/);
  });
});

describe('P3-2f7c: swipe down to close the editor', () => {
  test.each([
    [150, 0, 600, 'close'], [100, 0, 600, 'back'], [40, 1000, 600, 'close'], [20, 1000, 600, 'back'], [-50, -1000, 600, 'back'],
    // A short sheet: 30 % of 300 pt is 90 pt.
    [95, 0, 300, 'close'],
    // Not laid out yet: 140 pt.
    [100, 0, 0, 'back'], [150, 0, 0, 'close'],
  ] as const)('sheetDragOutcome(%s pt, %s pt/s, sheet %s pt) is %s', (translationY, velocityY, sheetHeight, outcome) => {
    expect(sheetDragOutcome({ translationY, velocityY, sheetHeight })).toBe(outcome);
  });
  test('openingEditorDirty: unchanged, typed width, NaN width, split on', () => {
    const base = { ...window, kind: 'WINDOW' as const };
    expect(openingEditorDirty(base, base, false)).toBe(false);
    expect(openingEditorDirty({ ...base, width: 1.4 }, base, false)).toBe(true);
    expect(openingEditorDirty({ ...base, width: Number.NaN }, base, false)).toBe(true);
    expect(openingEditorDirty(base, base, true)).toBe(true);
    expect(openingEditorDirty({ ...base, sillHeight: undefined as unknown as number }, { ...base, sillHeight: 0 }, false)).toBe(false);
    expect(openingEditorDirty({ ...base, swing: 'INWARD_LEFT' }, base, false)).toBe(true);
    // The add flow's snapshot is the new opening itself.
    const added: CapturedOpening = { type: 'DOOR', kind: 'DOOR', wallIndex: 0, offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
    expect(openingEditorDirty(added, added, false)).toBe(false);
  });

  const openings: ReviewOpening[] = [{ ...window, id: 'a' }, { ...door, id: 'b' }];
  const setup = async (props: Partial<Parameters<typeof OpeningEditor>[0]> = {}) => {
    const onClose = jest.fn(), onApply = jest.fn(() => true);
    const element = (extra: Partial<Parameters<typeof OpeningEditor>[0]> = {}) => <OpeningEditor polygon={polygon} ceilingHeight={2.6}
      openings={openings} index={0} disabled={false} onApply={onApply} onRemove={jest.fn()} onClose={onClose} {...props} {...extra} />;
    const screen = await render(element());
    return { screen, onClose, element };
  };
  const requestCloseOf = (screen: Awaited<ReturnType<typeof render>>) => {
    for (let node = screen.getByTestId('capture-opening-modal').parent; node; node = node.parent) {
      if (typeof node.props.onRequestClose === 'function') return node.props.onRequestClose as () => void;
    }
    throw new Error('no Modal onRequestClose');
  };
  let alert: jest.SpyInstance;
  beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
  afterEach(() => alert.mockRestore());
  const buttons = () => alert.mock.calls[0]![2] as { text: string; style: string; onPress?: () => void }[];

  test('a clean editor closes on Android back and on the escape gesture without asking', async () => {
    const { screen, onClose } = await setup();
    await act(() => requestCloseOf(screen)());
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent(screen.getByTestId('capture-opening-modal'), 'accessibilityEscape');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(alert).not.toHaveBeenCalled();
  });
  test('after a width edit the escape asks; "Discard changes" closes, "Keep editing" keeps the draft', async () => {
    const { screen, onClose } = await setup();
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.4');
    await fireEvent(screen.getByTestId('capture-opening-modal'), 'accessibilityEscape');
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe('Your changes to this opening are not applied.');
    expect(alert.mock.calls[0]![1]).toBe('If you close, these changes are lost.');
    expect(buttons().map(({ text, style }) => [text, style])).toEqual([['Keep editing', 'cancel'], ['Discard changes', 'destructive']]);
    expect(onClose).not.toHaveBeenCalled();
    // "Keep editing" has no action: the editor stays with the typed width.
    expect(buttons()[0]!.onPress).toBeUndefined();
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('1.4');
    await act(() => buttons()[1]!.onPress!());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  test('Android back on a dirty editor asks with the TR texts', async () => {
    await act(() => i18n.changeLanguage('tr'));
    try {
      const { screen, onClose } = await setup();
      await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1,4');
      await act(() => requestCloseOf(screen)());
      expect(alert.mock.calls[0]![0]).toBe('Bu açıklıktaki değişiklikler uygulanmadı.');
      expect(buttons().map(({ text }) => text)).toEqual(['Düzenlemeye devam et', 'Değişiklikleri sil']);
      await act(() => buttons()[1]!.onPress!());
      expect(onClose).toHaveBeenCalled();
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });
  test('"Cancel" still closes at once, even when dirty', async () => {
    const { screen, onClose } = await setup();
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.4');
    await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });
  test('a read-only editor is never dirty', async () => {
    const { screen, onClose } = await setup({ disabled: true, openings: [{ ...window, id: 'a', width: 1.4 }] });
    await fireEvent(screen.getByTestId('capture-opening-modal'), 'accessibilityEscape');
    expect(onClose).toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });
  test('dirty is judged against the snapshot: a re-render with a new openings array keeps it', async () => {
    const edited = await setup();
    await fireEvent.changeText(edited.screen.getByTestId('capture-opening-width'), '1.4');
    await edited.screen.rerender(edited.element({ openings: openings.map((opening) => ({ ...opening })) }));
    await fireEvent(edited.screen.getByTestId('capture-opening-modal'), 'accessibilityEscape');
    expect(alert).toHaveBeenCalledTimes(1);
    expect(edited.onClose).not.toHaveBeenCalled();
    const clean = await setup();
    // Same values, new objects, and even a changed stored width: the snapshot from the open stays.
    await clean.screen.rerender(clean.element({ openings: [{ ...openings[0]!, width: 1.3 }, { ...openings[1]! }] }));
    await fireEvent(clean.screen.getByTestId('capture-opening-modal'), 'accessibilityEscape');
    expect(clean.onClose).toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
  });
  test('the handle is decorative; its pan only activates downwards and a long drag closes a clean editor', async () => {
    resetGestures();
    const { screen, onClose } = await setup();
    const handle = screen.getByTestId('capture-opening-handle', { includeHiddenElements: true });
    expect(handle.props).toMatchObject({ accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
    // The preview's own pan is built after the sheet's: pick the handle's by its config.
    const pan = gestureRecords.filter((record) => record.kind === 'Pan' && record.config.activeOffsetY).at(-1)!;
    expect(pan.config.activeOffsetY).toEqual([[-Infinity, 8]]);
    expect(pan.config.failOffsetX).toEqual([[-24, 24]]);
    const handlers = pan.handlers as Record<string, (event?: object) => void>;
    await fireEvent(screen.getByTestId('capture-opening-modal'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } });
    await act(() => {
      handlers.onStart!();
      handlers.onUpdate!({ translationY: 60 });
      handlers.onEnd!({ translationY: 60, velocityY: 0 });
      handlers.onFinalize!();
    });
    expect(onClose).not.toHaveBeenCalled();
    await act(() => {
      handlers.onStart!();
      handlers.onEnd!({ translationY: 160, velocityY: 0 });
      handlers.onFinalize!();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

test('P3-2f7c: a press on the Choice scrim closes the dialog without onSelect', async () => {
  const onSelect = jest.fn();
  const screen = await render(<Choice testID="choice" label="Type" value="Door" selected="DOOR" onSelect={onSelect}
    options={[{ value: 'DOOR', label: 'Door' }, { value: 'WINDOW', label: 'Window' }]} />);
  await fireEvent.press(screen.getByTestId('choice'));
  expect(screen.getByTestId('choice-options')).toBeTruthy();
  // Hidden from screen readers (a sibling of the modal card); VoiceOver closes with "Vazgeç".
  await fireEvent.press(screen.getByTestId('choice-scrim', { includeHiddenElements: true }));
  expect(screen.queryByTestId('choice-options')).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
});

describe('P3-2f7c review fixes: swipe on a dirty editor, reduced motion', () => {
  const openings: ReviewOpening[] = [{ ...window, id: 'a' }];
  let alert: jest.SpyInstance;
  beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); resetGestures(); resetAnimationLog(); });
  afterEach(() => { alert.mockRestore(); setReducedMotion(false); });
  const setup = async () => {
    const onClose = jest.fn();
    const screen = await render(<OpeningEditor polygon={polygon} ceilingHeight={2.6} openings={openings} index={0} disabled={false}
      onApply={jest.fn(() => true)} onRemove={jest.fn()} onClose={onClose} />);
    await fireEvent(screen.getByTestId('capture-opening-modal'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } });
    const pan = () => gestureRecords.filter((record) => record.kind === 'Pan' && record.config.activeOffsetY).at(-1)!.handlers as Record<string, (event?: object) => void>;
    return { screen, onClose, pan };
  };
  test('a long swipe on a dirty editor reaches the alert and springs the sheet back; "Discard changes" closes', async () => {
    const { screen, onClose, pan } = await setup();
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1.4');
    resetAnimationLog();
    await act(() => {
      pan().onStart!();
      pan().onUpdate!({ translationY: 170 });
      pan().onEnd!({ translationY: 170, velocityY: 0 });
      pan().onFinalize!();
    });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe('Your changes to this opening are not applied.');
    expect(onClose).not.toHaveBeenCalled();
    // The close request springs the sheet back before asking; the finalize after a started close does not.
    expect(animationLog).toEqual([{ kind: 'spring', target: 0 }]);
    await act(() => (alert.mock.calls[0]![2] as { onPress?: () => void }[])[1]!.onPress!());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  test('a short drag springs back; with reduced motion the sheet returns at once (no spring)', async () => {
    const first = await setup();
    await act(() => { first.pan().onStart!(); first.pan().onUpdate!({ translationY: 50 }); first.pan().onEnd!({ translationY: 50, velocityY: 0 }); first.pan().onFinalize!(); });
    expect(animationLog).toEqual([{ kind: 'spring', target: 0 }]);
    expect(first.onClose).not.toHaveBeenCalled();
    setReducedMotion(true);
    resetAnimationLog();
    const reduced = await setup();
    await act(() => { reduced.pan().onStart!(); reduced.pan().onUpdate!({ translationY: 50 }); reduced.pan().onEnd!({ translationY: 50, velocityY: 0 }); reduced.pan().onFinalize!(); });
    await fireEvent.changeText(reduced.screen.getByTestId('capture-opening-width'), '1.4');
    await fireEvent(reduced.screen.getByTestId('capture-opening-modal'), 'accessibilityEscape');
    expect(alert).toHaveBeenCalledTimes(1);
    expect(animationLog).toEqual([]);
  });
});
