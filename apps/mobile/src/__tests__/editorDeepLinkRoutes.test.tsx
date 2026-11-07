import { render } from '@testing-library/react-native';
import { Redirect, useLocalSearchParams } from 'expo-router';
import NativeEditor from '../app/editor/[designId]';
import WebEditor from '../app/editor/[designId].web';
import { useSession } from '../auth/session';
import '../i18n';
jest.mock('expo-router', () => ({ Redirect: jest.fn(() => null), useLocalSearchParams: jest.fn(), router: {}, useFocusEffect: jest.fn() }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
const designId = '01234567-89ab-cdef-0123-456789abcdef';
const focus = '11111111-2222-3333-4444-555555555555';
beforeEach(() => { jest.clearAllMocks(); useSession.setState({ status: 'guest' }); });
it.each([NativeEditor, WebEditor])('preserves validated panel/focus/place in login returnTo', async (Screen) => {
  jest.mocked(useLocalSearchParams).mockReturnValue({ designId, panel: 'openings', focus, place: focus });
  await render(<Screen />);
  const props = jest.mocked(Redirect).mock.calls[0]![0];
  expect(props.href).toEqual({ pathname: '/auth/login', params: { returnTo: `/editor/${designId}?place=${focus}&panel=openings&focus=${focus}` } });
});
it.each([NativeEditor, WebEditor])('drops invalid panel/focus before the login returnTo', async (Screen) => {
  jest.mocked(useLocalSearchParams).mockReturnValue({ designId, panel: 'other&admin=1', focus: 'bad&admin=1' });
  await render(<Screen />);
  const props = jest.mocked(Redirect).mock.calls[0]![0];
  expect(props.href).toEqual({ pathname: '/auth/login', params: { returnTo: `/editor/${designId}` } });
});
it.each([NativeEditor, WebEditor])('CV2-16c2: keeps newRoom=1 in the login returnTo and drops any other value', async (Screen) => {
  jest.mocked(useLocalSearchParams).mockReturnValue({ designId, newRoom: '1', place: focus });
  await render(<Screen />);
  expect(jest.mocked(Redirect).mock.calls[0]![0].href).toEqual({ pathname: '/auth/login', params: { returnTo: `/editor/${designId}?newRoom=1&place=${focus}` } });
  jest.clearAllMocks();
  jest.mocked(useLocalSearchParams).mockReturnValue({ designId, newRoom: 'yes&admin=1' });
  await render(<Screen />);
  expect(jest.mocked(Redirect).mock.calls[0]![0].href).toEqual({ pathname: '/auth/login', params: { returnTo: `/editor/${designId}` } });
});
