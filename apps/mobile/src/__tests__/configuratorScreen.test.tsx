import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ApiError } from '@keyif/api-client';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { Keyboard } from 'react-native';
import RoomConfigurator from '../app/rooms/configurator';
import { AiRoomDraftCard } from '../rooms/AiRoomDraftCard';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import { createConfiguredRoom, createDesign, draftRoom } from '../rooms/rooms.api';
import { parseLength } from '../rooms/configurator';

jest.mock('expo-router', () => ({ router: { replace: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(() => ({})), useNavigation: () => ({ dispatch: jest.fn() }), Redirect: jest.fn(() => null) }));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
let mockAiEnabled = false;
jest.mock('../api/client', () => ({ useMe: () => ({ data: { entitlements: { rooms: { used: 0, limit: 2 }, aiEnabled: mockAiEnabled } } }) }));
jest.mock('../rooms/rooms.api', () => ({ createConfiguredRoom: jest.fn(), createDesign: jest.fn(), draftRoom: jest.fn() }));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
const renderScreen = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><RoomConfigurator /></SafeAreaProvider>);
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  jest.clearAllMocks(); mockAiEnabled = false; useSession.setState({ status: 'authenticated' });
  (createConfiguredRoom as jest.Mock).mockResolvedValue({ id: 'room', name: 'My room' });
  (createDesign as jest.Mock).mockResolvedValue({ id: 'design' });
});
test('mode switching keeps dimensions and openings and disables Save for an open polygon', async () => {
  const screen = await renderScreen();
  await fireEvent.changeText(screen.getByTestId('configurator-width'), '5,2');
  await fireEvent.press(screen.getByTestId('configurator-window'));
  await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
  // AI-13d: the edited quick plan carries over; Clear starts a drawing from scratch.
  expect(canvasProps().closed).toBe(true);
  await fireEvent.press(screen.getByText('Clear'));
  expect(screen.getByTestId('polygon-error')).toBeTruthy();
  expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByTestId('configurator-mode-quick'));
  expect(screen.getByTestId('configurator-width').props.value).toBe('5,2');
  expect(screen.getByText('Window 2')).toBeTruthy();
  expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(false);
});
test('saves room then design and replaces editor route', async () => {
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
  expect(createConfiguredRoom).toHaveBeenCalledWith(expect.objectContaining({ mode: 'quick', width: 4.2, depth: 3.6 }));
  expect(createDesign).toHaveBeenCalledWith('room', 'My room');
});
test('dimension fields only show a helper hint when parsing fails', async () => {
  expect(i18n.t('configurator.numberHint')).toBe('Enter a number in metres (for example, 4.2 or 4,2).');
  const screen = await renderScreen();
  for (const field of ['width', 'depth', 'ceiling']) {
    expect(screen.queryByText(i18n.t('configurator.numberHint'))).toBeNull();
    await fireEvent.changeText(screen.getByTestId(`configurator-${field}`), 'invalid');
    expect(screen.getByText(i18n.t('configurator.numberHint'))).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId(`configurator-${field}`), '4,2');
    expect(screen.queryByText(i18n.t('configurator.numberHint'))).toBeNull();
  }
  expect(screen.queryByText('4.20 m')).toBeNull();
  expect(screen.queryByText('3.60 m')).toBeNull();
  expect(screen.queryByText('2.70 m')).toBeNull();
});
test('network failure keeps form and a failed design retries the existing room', async () => {
  (createConfiguredRoom as jest.Mock).mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'offline'));
  (createDesign as jest.Mock).mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'offline'));
  const screen = await renderScreen();
  await fireEvent.changeText(screen.getByTestId('configurator-name'), 'Kept room');
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(screen.getByText(i18n.t('configurator.saveError'))).toBeTruthy());
  expect(screen.getByTestId('configurator-name').props.value).toBe('Kept room');
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(screen.getByText(i18n.t('configurator.retryDesign'))).toBeTruthy());
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
  expect(createConfiguredRoom).toHaveBeenCalledTimes(2);
  expect(createDesign).toHaveBeenCalledTimes(2);
});
test('quota redirects with reason and opening server errors stay on the form', async () => {
  (createConfiguredRoom as jest.Mock).mockRejectedValueOnce(new ApiError(400, 'OPENING_TOO_WIDE', 'Opening on wall 1 does not fit'));
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(screen.getAllByText(i18n.t('configurator.openingInvalid')).length).toBeGreaterThan(0));
  await fireEvent.changeText(screen.getByLabelText('Opening width (m)'), '0.8');
  (createConfiguredRoom as jest.Mock).mockRejectedValueOnce(new ApiError(403, 'QUOTA_EXCEEDED', 'quota', { action: 'room.create', used: 4, limit: 3 }));
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/plans?reason=quota&used=3&limit=3'));
});

const canvasProps = () => {
  const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  return canvas.mock.calls.at(-1)![0];
};
async function draw(points: [number, number][]) {
  for (const point of points) await act(() => canvasProps().onPoint(point));
}
test('a closed self-intersection highlights its crossing walls and disables Save', async () => {
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
  // AI-13e: the default rectangle carries over; Clear starts drawing from scratch.
  await fireEvent.press(screen.getByText('Clear'));
  await draw([[1, 1], [5, 5], [1, 5], [5, 1], [1, 1]]);
  expect(canvasProps().closed).toBe(true);
  expect(canvasProps().invalidEdges).toEqual([0, 2]);
  expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(true);
  expect(createConfiguredRoom).not.toHaveBeenCalled();
});
test('short walls require confirmation before either API mutation', async () => {
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
  // AI-13e: the default rectangle carries over; Clear starts drawing from scratch.
  await fireEvent.press(screen.getByText('Clear'));
  await draw([[1, 1], [1.8, 1], [1.8, 3], [1, 3], [1, 1]]);
  await fireEvent.press(screen.getByTestId('configurator-save'));
  expect(createConfiguredRoom).not.toHaveBeenCalled();
  expect(screen.getByText('Walls 1, 3 are shorter than 1 m. Continue saving?')).toBeTruthy();
  await fireEvent.press(screen.getByText('Cancel'));
  expect(createConfiguredRoom).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await fireEvent.press(screen.getByText('Continue'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
});
test('server polygon issues highlight walls until geometry changes', async () => {
  (createConfiguredRoom as jest.Mock).mockRejectedValueOnce(new ApiError(400, 'POLYGON_INVALID', 'invalid', [{ edgeA: 0, edgeB: 2 }]));
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
  // AI-13e: the default rectangle carries over; Clear starts drawing from scratch.
  await fireEvent.press(screen.getByText('Clear'));
  await draw([[1, 1], [5, 1], [5, 5], [1, 5], [1, 1]]);
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(canvasProps().invalidEdges).toEqual([0, 2]));
  expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByText('Clear'));
  expect(canvasProps().invalidEdges).toEqual([]);
});

test('forwards placement intent after creating a configured room', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ place: '0192f0a1-7c3e-7000-8000-000000000000' });
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1&place=0192f0a1-7c3e-7000-8000-000000000000'));
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});

describe('AI room draft (AI-13)', () => {
  const column = { id: 'c1', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 };
  const window = (wallIndex: number, offset: number) => ({ type: 'WINDOW' as const, wallIndex, offset, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' as const });
  const door = (wallIndex: number, offset: number) => ({ type: 'DOOR' as const, wallIndex, offset, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' as const });
  const notices = { summary: 'A 5 × 4 m living room', assumptions: [{ code: 'CEILING_DEFAULT', params: { value: 2.8 } }], warnings: [], notes: ['Kept simple'] };
  const rectDraft = { operationId: 'op', draft: { kind: 'RECT', body: { name: 'Salon', ceilingHeight: 2.8, width: 5, depth: 4, openings: [window(2, 0.5), window(2, 3)], structures: [column] } }, ...notices };
  const polygon: [number, number][] = [[0, 0], [9.73, 0], [9.73, 5.7], [0, 5.7]];
  const polygonDraft = { operationId: 'op2', draft: { kind: 'POLYGON', body: { name: 'Ev', ceilingHeight: 2.7, floorPolygon: polygon,
    openings: [door(0, 0.5), window(0, 8), window(2, 4), { ...window(1, 2), type: 'OPENING' as const, sillHeight: 1.2, height: 1 }, door(3, 2)], structures: [] } }, ...notices, summary: 'L-free hall' };
  const describe = async (screen: Awaited<ReturnType<typeof renderScreen>>, text = '5x4 salon, two windows south') => {
    await fireEvent.changeText(screen.getByTestId('ai-room-draft-text'), text);
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
  };
  // The card only lives behind the "Describe it" entry (`?ai=1`).
  beforeEach(() => { mockAiEnabled = true; (useLocalSearchParams as jest.Mock).mockReturnValue({ ai: '1' }); });
  afterEach(() => { (useLocalSearchParams as jest.Mock).mockReturnValue({}); jest.useRealTimers(); });

  test('the card is hidden without aiEnabled', async () => {
    mockAiEnabled = false;
    const screen = await renderScreen();
    expect(screen.queryByTestId('ai-room-draft')).toBeNull();
  });

  test('plain Build room has no AI card even with aiEnabled', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({});
    const screen = await renderScreen();
    expect(screen.queryByTestId('ai-room-draft')).toBeNull();
    expect(screen.getByText('Build a room')).toBeTruthy();
    expect(screen.queryByText('Describe it')).toBeNull();
  });

  test('the Describe it entry shows the card, its title and focuses the description', async () => {
    const screen = await renderScreen();
    expect(screen.getByTestId('ai-room-draft')).toBeTruthy();
    expect(screen.queryByText('Build a room')).toBeNull();
    expect(screen.getAllByText('Describe it').length).toBeGreaterThan(0);
    expect(screen.getByTestId('ai-room-draft-text').props.autoFocus).toBe(true);
  });

  test('the auth gate returns to the Describe it entry with placement kept', async () => {
    const place = '0192f0a1-7c3e-7000-8000-000000000000';
    (useLocalSearchParams as jest.Mock).mockReturnValue({ ai: '1', place });
    useSession.setState({ status: 'guest' });
    await renderScreen();
    expect((Redirect as unknown as jest.Mock).mock.calls.at(-1)[0].href.params.returnTo).toBe(`/rooms/configurator?ai=1&place=${place}`);
  });

  test('the elapsed time ticks every second while a draft runs and stops after the answer', async () => {
    jest.useFakeTimers();
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    let resolve!: (value: unknown) => void;
    (draftRoom as jest.Mock).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const screen = await renderScreen();
    await describe(screen);
    expect(screen.getByTestId('ai-room-draft-elapsed').props.children).toBe('Elapsed: about 0 s');
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(screen.getByTestId('ai-room-draft-elapsed').props.children).toBe('Elapsed: about 3 s');
    const tick = setIntervalSpy.mock.results[setIntervalSpy.mock.calls.findIndex(([, delay]) => delay === 1000)]?.value;
    expect(tick).toBeDefined();
    expect(clearIntervalSpy).not.toHaveBeenCalledWith(tick);
    await act(async () => { resolve(rectDraft); });
    expect(screen.queryByTestId('ai-room-draft-elapsed')).toBeNull();
    // The one-second interval is cleared once the answer is in.
    expect(clearIntervalSpy).toHaveBeenCalledWith(tick);
    setIntervalSpy.mockRestore(); clearIntervalSpy.mockRestore();
  });

  test('a RECT draft fills quick mode, replaces the default door and saves its structures', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    expect(screen.getByText('Door 1')).toBeTruthy();
    expect(screen.getByTestId('ai-room-draft-submit').props.accessibilityState.disabled).toBe(true);
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('ai-room-draft-result')).toBeTruthy());
    expect(draftRoom).toHaveBeenCalledWith({ text: '5x4 salon, two windows south', locale: 'en' }, expect.any(AbortSignal));
    expect(screen.getByTestId('configurator-name').props.value).toBe('Salon');
    expect(screen.getByTestId('configurator-width').props.value).toBe('5.00');
    expect(screen.getByTestId('configurator-depth').props.value).toBe('4.00');
    expect(screen.getByTestId('configurator-ceiling').props.value).toBe('2.80');
    expect(screen.queryByText('Door 1')).toBeNull();
    expect(screen.getByText('Window 1')).toBeTruthy();
    expect(screen.getByText('Window 2')).toBeTruthy();
    // "Remove window" would drop both AI windows at once.
    expect(screen.queryByTestId('configurator-window')).toBeNull();
    expect(screen.getByText('A 5 × 4 m living room')).toBeTruthy();
    expect(screen.getByText('1 column')).toBeTruthy();
    expect(screen.getByText('• Kept simple')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
    expect(createConfiguredRoom).toHaveBeenCalledWith(expect.objectContaining({ mode: 'quick', name: 'Salon', width: 5, depth: 4, ceilingHeight: 2.8, structures: [column],
      openings: [expect.objectContaining({ id: 'ai-open-1-1', type: 'WINDOW' }), expect.objectContaining({ id: 'ai-open-1-2', type: 'WINDOW' })] }));
  });

  test('a POLYGON draft switches to a closed freeform plan with an OPENING that has a sill and no swing', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    expect(canvasProps().closed).toBe(true);
    expect(canvasProps().document.floorPolygon).toEqual(polygon);
    expect(canvasProps().document.openings).toHaveLength(5);
    expect(screen.queryByTestId('polygon-error')).toBeNull();
    expect(screen.getByText('Opening 4')).toBeTruthy();
    expect(screen.getAllByText('Door swing')).toHaveLength(2);
    expect(screen.getAllByLabelText('Window sill (m)')).toHaveLength(3);
    expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    const sent = (createConfiguredRoom as jest.Mock).mock.calls[0][0];
    expect(sent).toMatchObject({ mode: 'freeform', floorPolygon: polygon, structures: [] });
    expect(sent.openings[3]).toMatchObject({ type: 'OPENING', swing: 'NONE', sillHeight: 1.2 });
  });

  test('an edge resize keeps AI openings that still fit', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await act(() => canvasProps().onWall(0));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '5');
    await fireEvent.press(screen.getByText('Apply'));
    // The window at 8 m no longer fits wall 1; the other four stay.
    expect(canvasProps().document.openings.map((o: { id: string }) => o.id)).toEqual(['ai-open-1-1', 'ai-open-1-3', 'ai-open-1-4', 'ai-open-1-5']);
  });

  test('a changed form asks before a draft overwrites it; a fresh draft does not', async () => {
    (draftRoom as jest.Mock).mockResolvedValue(rectDraft);
    const screen = await renderScreen();
    await fireEvent.changeText(screen.getByTestId('configurator-name'), 'Mine');
    await describe(screen);
    expect(screen.getByTestId('ai-room-draft-overwrite')).toBeTruthy();
    expect(draftRoom).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('ai-room-draft-overwrite-confirm'));
    await waitFor(() => expect(screen.getByTestId('configurator-name').props.value).toBe('Salon'));
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    await waitFor(() => expect(draftRoom).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('ai-room-draft-overwrite')).toBeNull();
  });

  test('a running draft locks the form and save; leaving the screen aborts it', async () => {
    let resolve!: (value: unknown) => void;
    (draftRoom as jest.Mock).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const screen = await renderScreen();
    await describe(screen);
    expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('configurator-form').props.pointerEvents).toBe('none');
    expect(screen.getByText('Working on it…')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('configurator-save'));
    expect(createConfiguredRoom).not.toHaveBeenCalled();
    await act(async () => { resolve(rectDraft); });
    await waitFor(() => expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(false));
    expect(screen.getByTestId('configurator-form').props.pointerEvents).toBe('auto');

    (draftRoom as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    const signal = (draftRoom as jest.Mock).mock.calls[1][1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    await screen.unmount();
    expect(signal.aborted).toBe(true);
  });

  test('errors show the localized text, reasons and a retry only when retrying can help', async () => {
    (draftRoom as jest.Mock)
      .mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'Network request failed.'))
      .mockRejectedValueOnce(new ApiError(422, 'ROOM_DRAFT_INVALID', 'server english', [{ code: 'RECT_DIMS' }]));
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByText(i18n.t('rooms.ai.errors.NETWORK_ERROR'))).toBeTruthy());
    expect(screen.queryByText('Network request failed.')).toBeNull();
    await fireEvent.press(screen.getByTestId('ai-room-draft-retry'));
    await waitFor(() => expect(screen.getByText(i18n.t('rooms.ai.errors.ROOM_DRAFT_INVALID'))).toBeTruthy());
    expect(screen.getByText(`• ${i18n.t('rooms.ai.invalid.RECT_DIMS')}`)).toBeTruthy();
    expect(screen.queryByTestId('ai-room-draft-retry')).toBeNull();
    expect(screen.queryByText('server english')).toBeNull();
  });

  const widthField = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.getAllByLabelText('Opening width (m)')[0]!.props.value;
  const heightField = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.getAllByLabelText('Opening height (m)')[0]!.props.value;

  test('a second draft shows its own opening sizes in the same slot', async () => {
    const second = { ...rectDraft, draft: { kind: 'RECT', body: { ...rectDraft.draft.body, openings: [{ ...window(2, 0.5), width: 1.6, height: 1.4 }], structures: [] } } };
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft).mockResolvedValueOnce(second);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(widthField(screen)).toBe('1.20'));
    expect(heightField(screen)).toBe('1.20');
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    await waitFor(() => expect(widthField(screen)).toBe('1.60'));
    expect(heightField(screen)).toBe('1.40');
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalledWith(expect.objectContaining({ openings: [expect.objectContaining({ id: 'ai-open-2-1', width: 1.6, height: 1.4 })] })));
  });

  test('AI-13e: an unedited RECT draft is replaced in quick by a later POLYGON draft', async () => {
    const freeform = { ...polygonDraft, draft: { ...polygonDraft.draft, body: { ...polygonDraft.draft.body, openings: [{ ...door(0, 0.5), width: 0.8, height: 2 }] } } };
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft).mockResolvedValueOnce(freeform);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(widthField(screen)).toBe('1.20'));
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    await waitFor(() => expect(widthField(screen)).toBe('0.80'));
    expect(heightField(screen)).toBe('2.00');
    await fireEvent.press(screen.getByTestId('configurator-mode-quick'));
    expect(screen.getByTestId('configurator-width').props.value).toBe('9.73');
    expect(screen.getByTestId('configurator-depth').props.value).toBe('5.70');
    expect(widthField(screen)).toBe('0.80');
    expect(screen.getByTestId('configurator-derived-note')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
    expect(canvasProps().document.floorPolygon).toEqual(polygon);
  });

  test('AI-13e: a confirmed POLYGON draft replaces quick edits too: both modes show the new room', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '5,5');
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    await fireEvent.press(screen.getByTestId('ai-room-draft-overwrite-confirm'));
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await fireEvent.press(screen.getByTestId('configurator-mode-quick'));
    expect(screen.getByTestId('configurator-width').props.value).toBe('9.73');
    expect(screen.getByTestId('configurator-derived-note')).toBeTruthy();
  });

  test('AI-13e: a confirmed RECT draft replaces a hand-drawn freeform plan', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Clear'));
    await draw([[1, 1], [4, 1], [4, 6], [1, 6], [1, 1]]);
    await describe(screen);
    await fireEvent.press(screen.getByTestId('ai-room-draft-overwrite-confirm'));
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [5, 0], [5, 4], [0, 4]]);
  });

  // AI-13d: freeform shows the current quick plan. (`describe` is shadowed by the draft helper in this block.)
  const freeformChip = (screen: Awaited<ReturnType<typeof renderScreen>>) => fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
  const quickChip = (screen: Awaited<ReturnType<typeof renderScreen>>) => fireEvent.press(screen.getByTestId('configurator-mode-quick'));

  test('AI-13d: a RECT draft opens in freeform as the closed rectangle with its openings and column, and saves as freeform', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-name').props.value).toBe('Salon'));
    await freeformChip(screen);
    expect(canvasProps().freeform).toBe(true);
    expect(canvasProps().closed).toBe(true);
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [5, 0], [5, 4], [0, 4]]);
    expect(canvasProps().document.openings).toEqual([expect.objectContaining({ id: 'ai-open-1-1', wallIndex: 2, offset: 0.5 }), expect.objectContaining({ id: 'ai-open-1-2', wallIndex: 2, offset: 3 })]);
    expect(screen.queryByTestId('polygon-error')).toBeNull();
    expect(screen.queryByTestId('ai-room-draft-hidden')).toBeNull();
    expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    expect((createConfiguredRoom as jest.Mock).mock.calls[0][0]).toMatchObject({ mode: 'freeform', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], structures: [column],
      openings: [expect.objectContaining({ id: 'ai-open-1-1' }), expect.objectContaining({ id: 'ai-open-1-2' })] });
  });

  test('AI-13d: an untouched carried plan follows quick edits; an edited one is kept', async () => {
    const screen = await renderScreen();
    // AI-13e: the untouched default carries over too.
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [4.2, 0], [4.2, 3.6], [0, 3.6]]);
    await quickChip(screen);
    await fireEvent.changeText(screen.getByTestId('configurator-depth'), '3,5');
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [4.2, 0], [4.2, 3.5], [0, 3.5]]);
    expect(canvasProps().document.openings).toEqual([expect.objectContaining({ id: 'quick-door', wallIndex: 0, offset: 0.9 })]);
    await quickChip(screen);
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '6');
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [6, 0], [6, 3.5], [0, 3.5]]);
    // Resize wall 2 in freeform: the plan is now the user's and survives further quick edits.
    await act(() => canvasProps().onWall(1));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '3');
    await fireEvent.press(screen.getByText('Apply'));
    const edited = canvasProps().document.floorPolygon;
    expect(edited).not.toEqual([[0, 0], [6, 0], [6, 3.5], [0, 3.5]]);
    await quickChip(screen);
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '7');
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual(edited);
  });

  test('AI-13d: a POLYGON draft is never replaced by the quick rectangle', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await quickChip(screen);
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual(polygon);
    expect(canvasProps().document.openings).toHaveLength(5);
  });

  test.each(['width', 'depth'])('AI-13d: an invalid quick %s does not carry over', async (field) => {
    const screen = await renderScreen();
    await fireEvent.changeText(screen.getByTestId(`configurator-${field}`), '0,5');
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([]);
    expect(canvasProps().closed).toBe(false);
  });

  test('AI-13d: a second RECT draft replaces the rectangle the first one carried into freeform', async () => {
    const second = { ...rectDraft, draft: { kind: 'RECT', body: { ...rectDraft.draft.body, width: 6, depth: 3, openings: [window(0, 1)], structures: [] } } };
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft).mockResolvedValueOnce(second);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await freeformChip(screen);
    await quickChip(screen);
    // Nothing was edited: going to freeform and back is not a change the card asks about.
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    expect(screen.queryByTestId('ai-room-draft-overwrite')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('6.00'));
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [6, 0], [6, 3], [0, 3]]);
    expect(canvasProps().document.openings).toEqual([expect.objectContaining({ id: 'ai-open-2-1', wallIndex: 0, offset: 1 })]);
  });

  test('AI-13d: undo to an empty plan ends the lineage: a redrawn room does not get the quick draft column', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await freeformChip(screen);
    for (let i = 0; i < 5; i++) await fireEvent.press(screen.getByText('Undo point'));
    await draw([[0, 0], [5, 0], [5, 4], [0, 4], [0, 0]]);
    expect(canvasProps().closed).toBe(true);
    expect(screen.getByTestId('ai-room-draft-hidden')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    expect((createConfiguredRoom as jest.Mock).mock.calls[0][0]).toMatchObject({ mode: 'freeform', structures: [] });
  });

  test('AI-13d: editing an opening in quick counts as quick work and carries over', async () => {
    const screen = await renderScreen();
    await fireEvent.changeText(screen.getByLabelText('Opening width (m)'), '0,8');
    await freeformChip(screen);
    expect(canvasProps().closed).toBe(true);
    expect(canvasProps().document.openings).toEqual([expect.objectContaining({ id: 'quick-door', width: 0.8 })]);
  });

  test('AI-13d: undo to an empty plan carries the quick plan again', async () => {
    const screen = await renderScreen();
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '5');
    await freeformChip(screen);
    for (let i = 0; i < 5; i++) await fireEvent.press(screen.getByText('Undo point'));
    expect(canvasProps().document.floorPolygon).toEqual([]);
    await quickChip(screen);
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [5, 0], [5, 3.6], [0, 3.6]]);
  });

  test('AI-13d: a wall resize on a carried draft keeps fitting AI openings, drops other openings and keeps the column', async () => {
    const withDoor = { ...rectDraft, draft: { kind: 'RECT', body: { ...rectDraft.draft.body, openings: [window(2, 0.5)] } } };
    (draftRoom as jest.Mock).mockResolvedValueOnce(withDoor);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await fireEvent.press(screen.getByText('Add door'));
    await freeformChip(screen);
    expect(canvasProps().document.openings).toHaveLength(2);
    // Wall 2 (5,0) → (5,4) shortened to 3 m moves corner 2 to (5,3).
    await act(() => canvasProps().onWall(1));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '3');
    await fireEvent.press(screen.getByText('Apply'));
    expect(canvasProps().document.openings.map((o: { id: string }) => o.id)).toEqual(['ai-open-1-1']);
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    const sent = (createConfiguredRoom as jest.Mock).mock.calls[0][0];
    expect(sent.mode).toBe('freeform');
    expect(sent.floorPolygon).toEqual([[0, 0], [5, 0], [5, 3], [0, 4]]);
    expect(sent.structures).toEqual([column]);
  });

  test('AI-13d: Clear ends the carried plan: the quick draft column is hidden on a redrawn room', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-name').props.value).toBe('Salon'));
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Clear'));
    await draw([[0, 0], [5, 0], [5, 4], [0, 4], [0, 0]]);
    expect(canvasProps().closed).toBe(true);
    expect(screen.getByTestId('ai-room-draft-hidden')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    expect((createConfiguredRoom as jest.Mock).mock.calls[0][0]).toMatchObject({ mode: 'freeform', structures: [] });
  });

  // AI-13e: both modes show the room.
  test('AI-13e: plain Build room opens Freeform with the default rectangle and door; Clear gives the empty grid', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({});
    const screen = await renderScreen();
    await freeformChip(screen);
    expect(canvasProps()).toMatchObject({ freeform: true, closed: true });
    expect(canvasProps().document.floorPolygon).toEqual([[0, 0], [4.2, 0], [4.2, 3.6], [0, 3.6]]);
    expect(canvasProps().document.openings).toEqual([expect.objectContaining({ id: 'quick-door', wallIndex: 0, offset: 0.9 })]);
    expect(screen.getByText(i18n.t('configurator.closedHint'))).toBeTruthy();
    expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(false);
    // The carried copy is not turned back into a "derived" quick rectangle.
    await quickChip(screen);
    expect(screen.queryByTestId('configurator-derived-note')).toBeNull();
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Clear'));
    expect(canvasProps().document.floorPolygon).toEqual([]);
    expect(canvasProps().closed).toBe(false);
    expect(screen.getByText(i18n.t('configurator.gridHint'))).toBeTruthy();
  });

  test('AI-13e: a quick size with no room clears the carried freeform plan', async () => {
    const screen = await renderScreen();
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toHaveLength(4);
    await quickChip(screen);
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '0,5');
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([]);
    expect(canvasProps().document.openings).toEqual([]);
    expect(canvasProps().closed).toBe(false);
  });

  test('AI-13e: a POLYGON draft shows its rectangle in quick with the note, and quick saves that rectangle', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await quickChip(screen);
    expect(canvasProps().freeform).toBe(false);
    expect(screen.getByTestId('configurator-width').props.value).toBe('9.73');
    expect(screen.getByTestId('configurator-depth').props.value).toBe('5.70');
    expect(screen.getByTestId('configurator-derived-note').props.children).toBe(i18n.t('configurator.derivedNote'));
    expect(canvasProps().document.openings.map((o: { wallIndex: number; offset: number }) => [o.wallIndex, o.offset])).toEqual([[0, 0.5], [0, 8], [2, 4], [1, 2], [3, 2]]);
    expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    expect((createConfiguredRoom as jest.Mock).mock.calls[0][0]).toMatchObject({ mode: 'quick', width: 9.73, depth: 5.7, structures: [],
      openings: [expect.objectContaining({ id: 'ai-open-1-1', type: 'DOOR' }), expect.anything(), expect.anything(), expect.objectContaining({ type: 'OPENING', swing: 'NONE' }), expect.anything()] });
  });

  test('AI-13e: a cut-corner draft gives its bounding box and the note counts openings that do not fit', async () => {
    // A cut corner: wall 3 (6,1)→(3,4) is 4.24 m long and goes to the 4 m east side, so a 4.1 m window cannot fit there.
    const lShape: [number, number][] = [[0, 0], [6, 0], [6, 1], [3, 4], [0, 4]];
    const lDraft = { ...polygonDraft, draft: { kind: 'POLYGON', body: { ...polygonDraft.draft.body, floorPolygon: lShape,
      openings: [door(0, 1), window(4, 0.5), { ...window(2, 0.05), width: 4.1 }], structures: [] } } };
    (draftRoom as jest.Mock).mockResolvedValueOnce(lDraft);
    const screen = await renderScreen();
    await describe(screen, 'L room');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('6.00');
    expect(screen.getByTestId('configurator-depth').props.value).toBe('4.00');
    expect(screen.getByTestId('configurator-derived-note').props.children).toBe(`${i18n.t('configurator.derivedNote')} ${i18n.t('configurator.derivedDropped', { count: 1 })}`);
    expect(canvasProps().document.openings.map((o: { id: string }) => o.id)).toEqual(['ai-open-1-1', 'ai-open-1-2']);
  });

  test('AI-13e: freeform edits re-derive quick; a quick edit is kept and never changes the freeform polygon', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    // Wall 2 (9.73,0)→(9.73,5.7) lengthened to 7 m moves corner 2 to (9.73,7): the box depth becomes 7.00.
    await act(() => canvasProps().onWall(1));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '7');
    await fireEvent.press(screen.getByText('Apply'));
    const edited = canvasProps().document.floorPolygon;
    await quickChip(screen);
    expect(screen.getByTestId('configurator-depth').props.value).toBe('7.00');
    expect(screen.getByTestId('configurator-width').props.value).toBe('9.73');
    await freeformChip(screen);
    await act(() => canvasProps().onWall(0));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '8');
    await fireEvent.press(screen.getByText('Apply'));
    const second = canvasProps().document.floorPolygon;
    await quickChip(screen);
    expect(parseLength(screen.getByTestId('configurator-width').props.value, 'en')).toBeCloseTo(Math.max(...second.map(([x]: number[]) => x)) - Math.min(...second.map(([x]: number[]) => x)), 2);
    expect(second).not.toEqual(edited);
    // A quick edit makes quick the user's: the note goes, the value survives a round trip, freeform keeps its polygon.
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '7');
    expect(screen.queryByTestId('configurator-derived-note')).toBeNull();
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual(second);
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('7');
  });

  test('AI-13e: a freeform edit after a carried RECT draft reaches quick, with the draft column re-anchored', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await freeformChip(screen);
    // Wall 1 (0,0)→(5,0) lengthened to 7 m: the box becomes 7 × 4.
    await act(() => canvasProps().onWall(0));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '7');
    await fireEvent.press(screen.getByText('Apply'));
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('7.00');
    expect(screen.getByTestId('configurator-depth').props.value).toBe('4.00');
    expect(screen.getByTestId('configurator-derived-note')).toBeTruthy();
    expect(screen.queryByTestId('ai-room-draft-hidden')).toBeNull();
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    expect((createConfiguredRoom as jest.Mock).mock.calls[0][0]).toMatchObject({ mode: 'quick', width: 7, depth: 4, structures: [expect.objectContaining({ id: 'c1', kind: 'COLUMN' })] });
  });

  test('AI-13e: Clear and a new drawing still reach a quick plan unchanged since the carry', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Clear'));
    await draw([[1, 1], [4, 1], [4, 6], [1, 6], [1, 1]]);
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('3.00');
    expect(screen.getByTestId('configurator-depth').props.value).toBe('5.00');
    expect(screen.getByTestId('configurator-derived-note')).toBeTruthy();
  });

  test('AI-13e: freeform edited back to the carried rectangle refreshes a derived quick', async () => {
    const screen = await renderScreen();
    await freeformChip(screen);
    // Carried 4.2 × 3.6; wall 1 to 5 m, derive, then back to 4.2 m.
    await act(() => canvasProps().onWall(0));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '5');
    await fireEvent.press(screen.getByText('Apply'));
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('5.00');
    await freeformChip(screen);
    await act(() => canvasProps().onWall(0));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '4.2');
    await fireEvent.press(screen.getByText('Apply'));
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('4.20');
  });

  test('AI-13e: a quick edit after the carry is not replaced by freeform edits', async () => {
    const screen = await renderScreen();
    await freeformChip(screen);
    await quickChip(screen);
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '5');
    await freeformChip(screen);
    // Freeform carried the 5 m rectangle; now edit quick again and the freeform plan.
    await quickChip(screen);
    await fireEvent.changeText(screen.getByTestId('configurator-depth'), '3');
    await freeformChip(screen);
    // Freeform was still the unchanged carry, so it follows (AI-13d); edit it and go back.
    await act(() => canvasProps().onWall(0));
    await fireEvent.changeText(screen.getByTestId('wall-length'), '6');
    await fireEvent.press(screen.getByText('Apply'));
    await quickChip(screen);
    // Quick was unchanged since that carry, so it takes the edited plan.
    expect(screen.getByTestId('configurator-width').props.value).toBe('6.00');
    await fireEvent.changeText(screen.getByTestId('configurator-width'), '4');
    await freeformChip(screen);
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('4');
  });

  test('AI-13e: the note goes when freeform no longer has a room', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await quickChip(screen);
    expect(screen.getByTestId('configurator-derived-note')).toBeTruthy();
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Undo point'));
    expect(canvasProps().closed).toBe(false);
    await quickChip(screen);
    expect(screen.queryByTestId('configurator-derived-note')).toBeNull();
    expect(screen.getByTestId('configurator-width').props.value).toBe('9.73');
    await freeformChip(screen);
    expect(canvasProps().closed).toBe(false);
    expect(canvasProps().document.floorPolygon).toEqual(polygon);
  });

  test('AI-13e: undo on the carried default keeps the open plan and quick unchanged', async () => {
    const screen = await renderScreen();
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Undo point'));
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('4.20');
    expect(screen.queryByTestId('configurator-derived-note')).toBeNull();
    await freeformChip(screen);
    expect(canvasProps()).toMatchObject({ closed: false });
    expect(canvasProps().document.floorPolygon).toHaveLength(4);
  });

  test('AI-13e: in Turkish, switching back and forth after a POLYGON draft does not make the card ask', async () => {
    await i18n.changeLanguage('tr');
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      (draftRoom as jest.Mock).mockResolvedValueOnce(polygonDraft).mockResolvedValueOnce(rectDraft);
      const view = await renderScreen();
      screen = view;
      await describe(screen, '9,73 x 5,70 salon');
      await waitFor(() => expect(canvasProps().freeform).toBe(true));
      await quickChip(view);
      expect(view.getByTestId('configurator-width').props.value).toBe('9,73');
      await freeformChip(view);
      await quickChip(view);
      await fireEvent.press(view.getByTestId('ai-room-draft-submit'));
      expect(view.queryByTestId('ai-room-draft-overwrite')).toBeNull();
      await waitFor(() => expect(view.getByTestId('configurator-width').props.value).toBe('5,00'));
    } finally { await screen?.unmount(); await i18n.changeLanguage('en'); }
  });

  test('AI-13e: a hand-drawn plan on plain Build room shows in quick', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({});
    const screen = await renderScreen();
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Clear'));
    await draw([[1, 1], [4, 1], [4, 6], [1, 6], [1, 1]]);
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('3.00');
    expect(screen.getByTestId('configurator-depth').props.value).toBe('5.00');
    expect(screen.getByTestId('configurator-derived-note')).toBeTruthy();
    expect(canvasProps().document.openings).toEqual([]);
  });

  test('AI-13e: an open or invalid freeform plan leaves quick as it is', async () => {
    const screen = await renderScreen();
    await freeformChip(screen);
    await fireEvent.press(screen.getByText('Clear'));
    await draw([[1, 1], [4, 1], [4, 6]]);
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('4.20');
    expect(screen.queryByTestId('configurator-derived-note')).toBeNull();
    await freeformChip(screen);
    expect(canvasProps().document.floorPolygon).toEqual([[1, 1], [4, 1], [4, 6]]);
  });

  test('AI-13e: a POLYGON draft saved from freeform after visiting quick sends the identical payload', async () => {
    (draftRoom as jest.Mock).mockResolvedValue(polygonDraft);
    const direct = await renderScreen();
    await describe(direct, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await fireEvent.press(direct.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalledTimes(1));
    await direct.unmount();
    const visited = await renderScreen();
    await describe(visited, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    await quickChip(visited);
    await freeformChip(visited);
    await fireEvent.press(visited.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalledTimes(2));
    const [first, second] = (createConfiguredRoom as jest.Mock).mock.calls.map(([input]) => input);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(second.openings.map((o: { id: string }) => o.id)).toEqual(['ai-open-1-1', 'ai-open-1-2', 'ai-open-1-3', 'ai-open-1-4', 'ai-open-1-5']);
    expect(second.floorPolygon).toEqual(polygon);
  });

  test('AI-13e: a POLYGON draft column is hidden on the derived rectangle and not saved from quick', async () => {
    const withColumn = { ...polygonDraft, draft: { kind: 'POLYGON', body: { ...polygonDraft.draft.body, structures: [column] } } };
    (draftRoom as jest.Mock).mockResolvedValueOnce(withColumn);
    const screen = await renderScreen();
    await describe(screen, '9.73 x 5.70 hall');
    await waitFor(() => expect(canvasProps().freeform).toBe(true));
    expect(screen.queryByTestId('ai-room-draft-hidden')).toBeNull();
    await quickChip(screen);
    expect(screen.getByTestId('ai-room-draft-hidden').props.children).toBe(i18n.t('rooms.ai.structures.hidden', { count: 1, mode: i18n.t('configurator.freeform') }));
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(createConfiguredRoom).toHaveBeenCalled());
    expect((createConfiguredRoom as jest.Mock).mock.calls[0][0]).toMatchObject({ mode: 'quick', structures: [] });
  });

  test('AI-13e: switching modes alone is not an edit: a new draft does not ask', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft).mockResolvedValueOnce(polygonDraft);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-width').props.value).toBe('5.00'));
    await freeformChip(screen);
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    expect(screen.queryByTestId('ai-room-draft-overwrite')).toBeNull();
    await waitFor(() => expect(canvasProps().document.floorPolygon).toEqual(polygon));
    await quickChip(screen);
    expect(screen.getByTestId('configurator-width').props.value).toBe('9.73');
  });

  test('submitting dismisses the keyboard', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    const screen = await renderScreen();
    await describe(screen);
    expect(dismiss).toHaveBeenCalled();
    dismiss.mockRestore();
  });

  test('unmounting the card during a draft releases the form lock', async () => {
    (draftRoom as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    const onPendingChange = jest.fn();
    const card = await render(<AiRoomDraftCard dirty={false} onApply={jest.fn()} structures={[]} droppedStructures={0} onPendingChange={onPendingChange} />);
    await fireEvent.changeText(card.getByTestId('ai-room-draft-text'), '4x5 salon');
    await fireEvent.press(card.getByTestId('ai-room-draft-submit'));
    expect(onPendingChange).toHaveBeenLastCalledWith(true);
    const signal = (draftRoom as jest.Mock).mock.calls[0][1] as AbortSignal;
    await card.unmount();
    expect(signal.aborted).toBe(true);
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
  });

  test('after the room is created, a design retry hides the card and does not resend structures', async () => {
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft);
    (createDesign as jest.Mock).mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'offline'));
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(screen.getByTestId('configurator-name').props.value).toBe('Salon'));
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(screen.getByText(i18n.t('configurator.retryDesign'))).toBeTruthy());
    expect(screen.queryByTestId('ai-room-draft')).toBeNull();
    await fireEvent.press(screen.getByTestId('configurator-save'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
    expect(createConfiguredRoom).toHaveBeenCalledTimes(1);
    expect(createConfiguredRoom).toHaveBeenCalledWith(expect.objectContaining({ structures: [column] }));
  });
});
