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
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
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
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
  expect(createConfiguredRoom).toHaveBeenCalledTimes(2);
  expect(createDesign).toHaveBeenCalledTimes(2);
});
test('quota redirects with reason and opening server errors stay on the form', async () => {
  (createConfiguredRoom as jest.Mock).mockRejectedValueOnce(new ApiError(400, 'OPENING_TOO_WIDE', 'Opening on wall 1 does not fit'));
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(screen.getAllByText(i18n.t('configurator.openingInvalid')).length).toBeGreaterThan(0));
  await fireEvent.changeText(screen.getByLabelText('Opening width (m)'), '0.8');
  (createConfiguredRoom as jest.Mock).mockRejectedValueOnce(new ApiError(403, 'QUOTA_EXCEEDED', 'quota'));
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/plans?reason=quota'));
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
  await draw([[1, 1], [5, 5], [1, 5], [5, 1], [1, 1]]);
  expect(canvasProps().closed).toBe(true);
  expect(canvasProps().invalidEdges).toEqual([0, 2]);
  expect(screen.getByTestId('configurator-save').props.accessibilityState.disabled).toBe(true);
  expect(createConfiguredRoom).not.toHaveBeenCalled();
});
test('short walls require confirmation before either API mutation', async () => {
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
  await draw([[1, 1], [1.8, 1], [1.8, 3], [1, 3], [1, 1]]);
  await fireEvent.press(screen.getByTestId('configurator-save'));
  expect(createConfiguredRoom).not.toHaveBeenCalled();
  expect(screen.getByText('Walls 1, 3 are shorter than 1 m. Continue saving?')).toBeTruthy();
  await fireEvent.press(screen.getByText('Cancel'));
  expect(createConfiguredRoom).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('configurator-save'));
  await fireEvent.press(screen.getByText('Continue'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
});
test('server polygon issues highlight walls until geometry changes', async () => {
  (createConfiguredRoom as jest.Mock).mockRejectedValueOnce(new ApiError(400, 'POLYGON_INVALID', 'invalid', [{ edgeA: 0, edgeB: 2 }]));
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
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
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?place=0192f0a1-7c3e-7000-8000-000000000000'));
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
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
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

  test('a quick draft then a freeform draft keep their own fields when switching modes', async () => {
    const freeform = { ...polygonDraft, draft: { ...polygonDraft.draft, body: { ...polygonDraft.draft.body, openings: [{ ...door(0, 0.5), width: 0.8, height: 2 }] } } };
    (draftRoom as jest.Mock).mockResolvedValueOnce(rectDraft).mockResolvedValueOnce(freeform);
    const screen = await renderScreen();
    await describe(screen);
    await waitFor(() => expect(widthField(screen)).toBe('1.20'));
    await fireEvent.press(screen.getByTestId('ai-room-draft-submit'));
    await waitFor(() => expect(widthField(screen)).toBe('0.80'));
    expect(heightField(screen)).toBe('2.00');
    await fireEvent.press(screen.getByTestId('configurator-mode-quick'));
    expect(widthField(screen)).toBe('1.20');
    expect(heightField(screen)).toBe('1.20');
    await fireEvent.press(screen.getByTestId('configurator-mode-freeform'));
    expect(widthField(screen)).toBe('0.80');
    expect(heightField(screen)).toBe('2.00');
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
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design'));
    expect(createConfiguredRoom).toHaveBeenCalledTimes(1);
    expect(createConfiguredRoom).toHaveBeenCalledWith(expect.objectContaining({ structures: [column] }));
  });
});
