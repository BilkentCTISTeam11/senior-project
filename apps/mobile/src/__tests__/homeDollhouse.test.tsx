import type * as ReactModule from 'react';
import type * as NativeModule from 'react-native';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ActionSheetIOS, Linking } from 'react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import type { WebViewProps } from 'react-native-webview';
import HomeDollhouseScreen from '../app/homes/[id]/3d';
import HomeScreen from '../app/homes/[id]';
import { useHome } from '../capture/homeCapture.api';
import { hasDollhouseRooms } from '../capture/savedHomes';
import { createNamedDesignAndOpen, findLatestDesign, openRoom } from '../rooms/openRoom';
import { queryClient } from '../api/queryClient';
import { WEB_URL } from '../config';
import { originOf } from '../embed/bridge';
import i18n from '../i18n';
import { toast } from '../ui';

let mockProps: WebViewProps;
const mockInject = jest.fn();
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn() }, useMe: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) }, useLocalSearchParams: jest.fn(),
  useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), dispatch: jest.fn() })),
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback])),
}));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: jest.fn().mockResolvedValue('tok'), refresh: jest.fn() }) } }));
jest.mock('../capture/homeCapture.api', () => ({ ...jest.requireActual('../capture/homeCapture.api'), useHome: jest.fn() }));
jest.mock('../capture/SavedRoomOpenings', () => ({ SavedRoomOpenings: ({ spaceId }: { spaceId: string }) => jest.requireActual<typeof ReactModule>('react').createElement(jest.requireActual<typeof NativeModule>('react-native').Text, { testID: 'openings' }, spaceId) }));
jest.mock('../rooms/openRoom', () => ({ openRoom: jest.fn().mockResolvedValue(undefined), findLatestDesign: jest.fn(), createNamedDesignAndOpen: jest.fn().mockResolvedValue(undefined) }));
jest.mock('react-native-webview', () => ({ WebView: jest.requireActual<typeof ReactModule>('react').forwardRef((props: WebViewProps, ref: React.Ref<unknown>) => {
  mockProps = props;
  jest.requireActual<typeof ReactModule>('react').useImperativeHandle(ref, () => ({ injectJavaScript: mockInject, reload: jest.fn() }), []);
  return jest.requireActual<typeof ReactModule>('react').createElement(jest.requireActual<typeof NativeModule>('react-native').View, { testID: 'native-3d' });
}) }));

const origin = originOf(WEB_URL)!;
const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, roomId: string, name: string, extra: Record<string, unknown> = {}, invalid = false) => ({
  id, levelId: 'l1', kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: roomId, name, invalid, ceilingHeight: 2.6, floorPolygon: invalid ? [] : square, openings: [], structures: [], structureOpenings: [] }, ...extra,
});
const home = (spaces: ReturnType<typeof space>[]) => ({ id: 'h1', name: 'My flat', customName: null, createdAt: 'x', updatedAt: 'x', levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }], spaces, connections: [] });
const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
const mockHome = (data: unknown) => (useHome as jest.Mock).mockReturnValue({ data, isError: false, refetch: jest.fn() });
const message = (data: unknown) => act(() => mockProps.onMessage?.({ nativeEvent: { url: `${origin}/embed/home/h1`, data: JSON.stringify(data) } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));

beforeEach(async () => {
  jest.clearAllMocks();
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1' });
  await i18n.changeLanguage('en');
});
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

describe('3B button on the home screen', () => {
  it('shows with a placed valid room and pushes the 3d route', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeScreen />, { wrapper });
    await fireEvent.press(screen.getByLabelText('3D view'));
    expect(router.push).toHaveBeenCalledWith('/homes/h1/3d');
    expect(screen.queryByTestId('home-no-3d')).toBeNull();
  });
  it('the page body has its own 3D row, and a note that says why when there is no 3D', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeScreen />, { wrapper });
    await fireEvent.press(screen.getByTestId('home-open-3d'));
    expect(router.push).toHaveBeenCalledWith('/homes/h1/3d');
    await cleanup();
    mockHome(home([space('s-a', 'r-a', 'A', { placed: false })]));
    const none = await render(<HomeScreen />, { wrapper });
    expect(none.getByTestId('home-no-3d')).toBeTruthy();
    expect(none.queryByTestId('home-open-3d')).toBeNull();
  });
  it('hides when no room is placed and valid', async () => {
    mockHome(home([space('s-a', 'r-a', 'A', { placed: false }), space('s-b', 'r-b', 'B', {}, true)]));
    const screen = await render(<HomeScreen />, { wrapper });
    expect(screen.queryByLabelText('3D view')).toBeNull();
    expect(hasDollhouseRooms(home([space('s-a', 'r-a', 'A', { placed: false })]) as never)).toBe(false);
  });
});

describe('home screen opens the overview (P3-3e C8)', () => {
  it('pushes the 3d route once with auto=1 for two placed rooms, not again on a later render', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier'), space('s-b', 'r-b', 'Kitchen')]));
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/homes/h1/3d?auto=1'));
    await screen.rerender(<HomeScreen />);
    mockHome({ ...home([space('s-a', 'r-a', 'Atelier'), space('s-b', 'r-b', 'Kitchen')]), updatedAt: 'y' });
    await screen.rerender(<HomeScreen />);
    expect(router.push).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['one placed room', [space('s-a', 'r-a', 'A')]],
    ['one placed room and a floating and an invalid one', [space('s-a', 'r-a', 'A'), space('s-b', 'r-b', 'B', { placed: false }), space('s-c', 'r-c', 'C', {}, true)]],
    ['no rooms', []],
  ])('keeps the plan for %s', async (_label, spaces) => {
    mockHome(home(spaces as ReturnType<typeof space>[]));
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-plan-card')).toBeTruthy());
    expect(router.push).not.toHaveBeenCalled();
  });
  it('waits for the home data, then opens once', async () => {
    (useHome as jest.Mock).mockReturnValue({ data: undefined, isError: false, refetch: jest.fn() });
    const screen = await render(<HomeScreen />, { wrapper });
    expect(router.push).not.toHaveBeenCalled();
    mockHome(home([space('s-a', 'r-a', 'Atelier'), space('s-b', 'r-b', 'Kitchen')]));
    await screen.rerender(<HomeScreen />);
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
  });
});

describe('3D screen load failure fallback (P3-3e C8)', () => {
  const errorEvent = { nativeEvent: { description: 'x' } } as Parameters<NonNullable<WebViewProps['onError']>>[0];
  it('auto=1: a load error before the page is ready goes back to the plan once, with a toast', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1', auto: '1' });
    const show = jest.spyOn(toast, 'show');
    mockHome(home([space('s-a', 'r-a', 'Atelier'), space('s-b', 'r-b', 'Kitchen')]));
    await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onError).toBeDefined());
    await act(() => { mockProps.onError?.(errorEvent); mockProps.onError?.(errorEvent); });
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(`${i18n.t('homes.view3dFailed')} (hata: x)`);
  });
  it('auto=1: an error after the page was ready does not leave the screen', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1', auto: '1' });
    mockHome(home([space('s-a', 'r-a', 'Atelier'), space('s-b', 'r-b', 'Kitchen')]));
    await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'ready' });
    await act(() => { mockProps.onError?.(errorEvent); });
    expect(router.back).not.toHaveBeenCalled();
  });
  it('opened with the 3D button (no auto): a load error keeps the screen with its retry state', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier'), space('s-b', 'r-b', 'Kitchen')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onError).toBeDefined());
    await act(() => { mockProps.onError?.(errorEvent); });
    expect(router.back).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText(i18n.t('common.retry'))).toBeTruthy());
  });
});

describe('3D screen', () => {
  it('loads the embed URL with origin trust and the home name as title', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('native-3d')).toBeTruthy());
    expect(screen.getByText('My flat')).toBeTruthy();
    expect(mockProps.source).toEqual({ uri: `${WEB_URL}/embed/home/h1?v=x` });
    expect(mockProps.injectedJavaScriptBeforeContentLoaded).toContain(`if (location.origin === ${JSON.stringify(origin)})`);
    const request = (url: string, top = true) => mockProps.onShouldStartLoadWithRequest?.({ url, isTopFrame: top } as Parameters<NonNullable<WebViewProps['onShouldStartLoadWithRequest']>>[0]);
    expect(request(`${origin}/embed/home/h1`)).toBe(true);
    expect(request(`${origin}/embed/home/h1?v=x`)).toBe(true);
    expect(request(`${origin}/vendor`)).toBe(false);
    expect(request(`${origin}/embed/home/other`)).toBe(false);
    expect(request('https://evil.example/embed/home/h1')).toBe(false);
  });
  it('changes the source URL when the home updatedAt changes, and waits while loading', async () => {
    (useHome as jest.Mock).mockReturnValue({ data: undefined, isError: false, refetch: jest.fn() });
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    expect(screen.queryByTestId('native-3d')).toBeNull();
    mockHome({ ...home([space('s-a', 'r-a', 'Atelier')]), updatedAt: '2026-11-09T10:00:00Z' });
    await screen.rerender(<HomeDollhouseScreen />);
    await waitFor(() => expect(mockProps.source).toEqual({ uri: `${WEB_URL}/embed/home/h1?v=2026-11-09T10%3A00%3A00Z` }));
    mockHome({ ...home([space('s-a', 'r-a', 'Atelier')]), updatedAt: '2026-11-09T11:00:00Z' });
    await screen.rerender(<HomeDollhouseScreen />);
    await waitFor(() => expect(mockProps.source).toEqual({ uri: `${WEB_URL}/embed/home/h1?v=2026-11-09T11%3A00%3A00Z` }));
  });
  it('falls back to the 3B title while the home is not cached', async () => {
    (useHome as jest.Mock).mockReturnValue({ data: undefined, isError: true, refetch: jest.fn() });
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('3D view')).toBeTruthy());
  });
  it('opens the action sheet for a valid selected space and runs its actions', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'homeRoom/selected', spaceId: 's-a' });
    const [options, select] = jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)!;
    expect(options.options).toEqual(expect.arrayContaining(['Openings and walls', 'Open in editor', 'Rename']));
    await act(() => select(options.options.indexOf('Open in editor')));
    expect(openRoom).toHaveBeenCalledWith({ id: 'r-a', name: 'Atelier' });
    await act(() => select(options.options.indexOf('Openings and walls')));
    expect(screen.getByTestId('openings')).toBeTruthy();
  });
  it.each([['action menu', { action: 'menu' }], ['a message without action (older page)', {}]])('%s shows the action sheet and opens nothing', async (_label, extra) => {
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'homeRoom/selected', spaceId: 's-a', ...extra });
    expect(ActionSheetIOS.showActionSheetWithOptions).toHaveBeenCalledTimes(1);
    expect(findLatestDesign).not.toHaveBeenCalled();
    expect(openRoom).not.toHaveBeenCalled();
  });
  it('action design opens the editor path directly when the room has a design', async () => {
    (findLatestDesign as jest.Mock).mockResolvedValue({ id: 'd1', roomId: 'r-a' });
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'homeRoom/selected', spaceId: 's-a', action: 'design' });
    await waitFor(() => expect(openRoom).toHaveBeenCalledWith({ id: 'r-a', name: 'Atelier' }));
    expect(findLatestDesign).toHaveBeenCalledWith('r-a');
    expect(ActionSheetIOS.showActionSheetWithOptions).not.toHaveBeenCalled();
    expect(screen.queryByText('Name the design')).toBeNull();
    expect(createNamedDesignAndOpen).not.toHaveBeenCalled();
  });
  it('action design without a design asks for the name (default: the room name), creates it with the typed name and opens it', async () => {
    (findLatestDesign as jest.Mock).mockResolvedValue(undefined);
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'homeRoom/selected', spaceId: 's-a', action: 'design' });
    await waitFor(() => expect(screen.getByText('Name the design')).toBeTruthy());
    expect(createNamedDesignAndOpen).not.toHaveBeenCalled();
    expect(openRoom).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name').props.value).toBe('Atelier');
    await fireEvent.changeText(screen.getByLabelText('Name'), '  Summer plan ');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(createNamedDesignAndOpen).toHaveBeenCalledWith({ id: 'r-a', name: 'Atelier' }, 'Summer plan'));
    await waitFor(() => expect(screen.queryByText('Name the design')).toBeNull());
    expect(openRoom).not.toHaveBeenCalled();
  });
  it('cancelling the design name dialog creates nothing and opens nothing', async () => {
    (findLatestDesign as jest.Mock).mockResolvedValue(undefined);
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'homeRoom/selected', spaceId: 's-a', action: 'design' });
    await waitFor(() => expect(screen.getByText('Name the design')).toBeTruthy());
    await fireEvent.press(screen.getByText('Cancel'));
    await waitFor(() => expect(screen.queryByText('Name the design')).toBeNull());
    expect(createNamedDesignAndOpen).not.toHaveBeenCalled();
    expect(openRoom).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });
  it('a failing create keeps the name dialog open with an error toast', async () => {
    (findLatestDesign as jest.Mock).mockResolvedValue(undefined);
    (createNamedDesignAndOpen as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'homeRoom/selected', spaceId: 's-a', action: 'design' });
    await waitFor(() => expect(screen.getByText('Name the design')).toBeTruthy());
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(createNamedDesignAndOpen).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Name the design')).toBeTruthy();
  });
  it('ignores a foreign, invalid or unknown space id and untrusted senders', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier'), space('s-bad', 'r-bad', 'Bad', {}, true)]));
    await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'homeRoom/selected', spaceId: 'foreign' });
    await message({ type: 'homeRoom/selected', spaceId: 's-bad' });
    await message({ type: 'homeRoom/selected', spaceId: 'foreign', action: 'design' });
    await message({ type: 'homeRoom/selected', spaceId: 's-bad', action: 'design' });
    await act(() => mockProps.onMessage?.({ nativeEvent: { url: 'https://evil.example/embed/home/h1', data: JSON.stringify({ type: 'homeRoom/selected', spaceId: 's-a' }) } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
    expect(ActionSheetIOS.showActionSheetWithOptions).not.toHaveBeenCalled();
    expect(findLatestDesign).not.toHaveBeenCalled();
  });
});

describe('closing the room sheet deselects the room in the page (homeRoom/deselect)', () => {
  const sentDeselects = () => mockInject.mock.calls.filter(([script]) => String(script).includes('"homeRoom/deselect"')).length;
  const lastSheet = () => jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)!;
  const openSheet = async () => {
    await message({ type: 'homeRoom/selected', spaceId: 's-a' });
    const [options, select] = lastSheet();
    return { options: options.options, select, cancel: options.options.length - 1 };
  };
  const openScreen = async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    return screen;
  };
  it('cancelling the sheet posts exactly one homeRoom/deselect to the page', async () => {
    await openScreen();
    await message({ type: 'ready' });
    const sheet = await openSheet();
    expect(sentDeselects()).toBe(0);
    await act(() => sheet.select(sheet.cancel));
    expect(sentDeselects()).toBe(1);
    const script = mockInject.mock.calls.map(([value]) => String(value)).find((value) => value.includes('"homeRoom/deselect"'))!;
    expect(script).toContain(`location.origin === ${JSON.stringify(origin)}`); // the origin guard of every host message
    expect(script).toContain('{"type":"homeRoom/deselect"}');
    // The same sheet's callback never fires twice.
    await act(() => sheet.select(sheet.cancel));
    expect(sentDeselects()).toBe(1);
  });
  it('choosing an action in the sheet (the room stays the subject) posts none', async () => {
    await openScreen();
    await message({ type: 'ready' });
    const sheet = await openSheet();
    await act(() => sheet.select(sheet.options.indexOf('Open in editor')));
    expect(openRoom).toHaveBeenCalledTimes(1);
    expect(sentDeselects()).toBe(0);
  });
  it('a cleared selection reported by the page closes the sheet state and posts no deselect back, not even when the native sheet then reports its dismissal', async () => {
    await openScreen();
    await message({ type: 'ready' });
    const sheet = await openSheet();
    await message({ type: 'homeRoom/cleared' });
    expect(sentDeselects()).toBe(0);
    await act(() => sheet.select(sheet.cancel)); // iOS: the native sheet cannot be withdrawn, its late dismissal must not echo
    expect(sentDeselects()).toBe(0);
    // A cleared report with no sheet open does nothing either, and the next sheet works again.
    await message({ type: 'homeRoom/cleared' });
    const again = await openSheet();
    await act(() => again.select(again.cancel));
    expect(sentDeselects()).toBe(1);
  });
  it('posts nothing before the page is ready, and again nothing after a reload took its readiness away', async () => {
    await openScreen();
    const early = await openSheet();
    await act(() => early.select(early.cancel));
    expect(sentDeselects()).toBe(0);
    await message({ type: 'ready' });
    const ready = await openSheet();
    await act(() => { mockProps.onLoadStart?.({ nativeEvent: { url: `${origin}/embed/home/h1` } } as Parameters<NonNullable<WebViewProps['onLoadStart']>>[0]); });
    await act(() => ready.select(ready.cancel));
    expect(sentDeselects()).toBe(0);
  });
  it('a message from an untrusted sender (homeRoom/cleared from another origin) changes nothing', async () => {
    await openScreen();
    await message({ type: 'ready' });
    const sheet = await openSheet();
    await act(() => mockProps.onMessage?.({ nativeEvent: { url: 'https://evil.example/embed/home/h1', data: JSON.stringify({ type: 'homeRoom/cleared' }) } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
    await act(() => sheet.select(sheet.cancel));
    expect(sentDeselects()).toBe(1); // the sheet was still open, so its dismissal counts
  });
});

describe('3D screen shows why it failed', () => {
  it('a load error keeps the reason in the visible status text', async () => {
    mockHome(home([space('s-a', 'r-a', 'Atelier')]));
    const screen = await render(<HomeDollhouseScreen />, { wrapper });
    await waitFor(() => expect(mockProps.onError).toBeDefined());
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await act(() => { mockProps.onError?.({ nativeEvent: { description: 'net::ERR_CONNECTION_REFUSED' } } as Parameters<NonNullable<WebViewProps['onError']>>[0]); });
    expect(screen.getByText(/hata: net::ERR_CONNECTION_REFUSED/)).toBeTruthy();
  });
  it('a page that never reports a load end ends in an error after 20 s', async () => {
    jest.useFakeTimers();
    try {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      mockHome(home([space('s-a', 'r-a', 'Atelier')]));
      const screen = await render(<HomeDollhouseScreen />, { wrapper });
      await act(async () => { await jest.advanceTimersByTimeAsync(20_100); });
      expect(screen.getByText(/hata: sayfa yüklenmedi/)).toBeTruthy();
    } finally { jest.useRealTimers(); }
  });
});
