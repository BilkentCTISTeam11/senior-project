import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import NewRoom from '../app/rooms/new';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() }, useLocalSearchParams: jest.fn(() => ({})), Redirect: () => null }));
jest.mock('../api/client', () => ({ useMe: jest.fn() }));

const place = '0192f0a1-7c3e-7000-8000-000000000000';
const me = (aiEnabled: boolean) => ({ isPending: false, isError: false, data: { entitlements: { captureEnabled: false, aiEnabled } } });
const renderScreen = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><NewRoom /></SafeAreaProvider>);

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  jest.clearAllMocks();
  useSession.setState({ status: 'authenticated' });
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});

test('the Describe it entry is hidden without aiEnabled', async () => {
  (useMe as jest.Mock).mockReturnValue(me(false));
  const screen = await renderScreen();
  expect(screen.getByTestId('rooms-new-build')).toBeTruthy();
  expect(screen.queryByTestId('rooms-new-ai')).toBeNull();
});

test('the Describe it entry is hidden while the profile loads', async () => {
  (useMe as jest.Mock).mockReturnValue({ isPending: true, isError: false, data: undefined });
  const screen = await renderScreen();
  expect(screen.queryByTestId('rooms-new-ai')).toBeNull();
});

test('the Describe it entry opens the configurator in AI mode; Build room stays plain', async () => {
  (useMe as jest.Mock).mockReturnValue(me(true));
  const screen = await renderScreen();
  expect(screen.getByText('Describe it')).toBeTruthy();
  expect(screen.getByText('Describe the room and let AI fill in the sizes')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('rooms-new-ai'));
  expect(router.push).toHaveBeenCalledWith('/rooms/configurator?ai=1');
  await fireEvent.press(screen.getByTestId('rooms-new-build'));
  expect(router.push).toHaveBeenLastCalledWith('/rooms/configurator');
});

test('the Describe it entry keeps the placement intent', async () => {
  (useMe as jest.Mock).mockReturnValue(me(true));
  (useLocalSearchParams as jest.Mock).mockReturnValue({ place });
  const screen = await renderScreen();
  await fireEvent.press(screen.getByTestId('rooms-new-ai'));
  expect(router.push).toHaveBeenCalledWith(`/rooms/configurator?ai=1&place=${place}`);
});
