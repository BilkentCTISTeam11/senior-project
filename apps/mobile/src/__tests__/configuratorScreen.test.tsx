import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ApiError } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import RoomConfigurator from '../app/rooms/configurator';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import { createConfiguredRoom, createDesign } from '../rooms/rooms.api';

jest.mock('expo-router', () => ({ router: { replace: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(() => ({})), useNavigation: () => ({ dispatch: jest.fn() }) }));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('../api/client', () => ({ useMe: () => ({ data: { entitlements: { rooms: { used: 0, limit: 2 } } } }) }));
jest.mock('../rooms/rooms.api', () => ({ createConfiguredRoom: jest.fn(), createDesign: jest.fn() }));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
const renderScreen = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><RoomConfigurator /></SafeAreaProvider>);
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  jest.clearAllMocks(); useSession.setState({ status: 'authenticated' });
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
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1'));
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
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/editor/design?newRoom=1&place=0192f0a1-7c3e-7000-8000-000000000000'));
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});
