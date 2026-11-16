import type * as ReactModule from 'react';
import type * as NativeModule from 'react-native';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useLocalSearchParams } from 'expo-router';
import type { WebViewProps } from 'react-native-webview';
import BuildingScreen from '../app/buildings/[id]';
import BuildingsScreen from '../app/buildings/index';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { buildingPagePath, hasBuildings, isSafeId } from '../buildings/model';
import { WEB_URL } from '../config';
import { originOf } from '../embed/bridge';
import i18n from '../i18n';

/** P3-8a Rev 3 R3-8: the buildings list and the read-only building screen (WebView + the plain unit list). */
let mockProps: WebViewProps;
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
// Review 2: the list screen reads `GET /buildings` only on an API that lists `building-massing@1` (a deep link reaches it without the Rooms tab's gate).
let mockCapability: 'loading' | 'present' | 'absent' | 'error' = 'present';
const mockRetryCapability = jest.fn();
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), useServerCapabilityRead: jest.fn(() => ({ status: mockCapability, retry: mockRetryCapability })) }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn() }, useMe: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) }, useLocalSearchParams: jest.fn(),
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback])),
}));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: jest.fn().mockResolvedValue('tok'), refresh: jest.fn() }) } }));
jest.mock('react-native-webview', () => ({ WebView: jest.requireActual<typeof ReactModule>('react').forwardRef((props: WebViewProps, ref: React.Ref<unknown>) => {
  mockProps = props;
  jest.requireActual<typeof ReactModule>('react').useImperativeHandle(ref, () => ({ injectJavaScript: jest.fn(), reload: jest.fn() }), []);
  return jest.requireActual<typeof ReactModule>('react').createElement(jest.requireActual<typeof NativeModule>('react-native').View, { testID: 'native-building' });
}) }));

const origin = originOf(WEB_URL)!;
const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
/** The api-client's result for an HTTP failure: `unwrap` turns it into an ApiError carrying the status. */
const apiError = (statusCode: number) => ({ failure: statusCode });
const summary = (id: string, name: string, levelCount: number, unitCount: number, blockName: string | null = null) =>
  ({ id, name, blockName, kind: 'RESIDENTIAL', northAngle: null, levelCount, unitCount, createdAt: 'x', updatedAt: 'x' });
const unit = (homeId: string, over: Record<string, unknown> = {}) => ({
  homeId, name: `Ev ${homeId}`, kind: 'FLAT', unitNo: null, bbNo: '12/3', deedGrossArea: 111.5, placement: { bx: 0, bz: 0, bRotationY: 0 }, by: 0, mappings: [], removed: false,
  createdAt: 'x', updatedAt: 'x', warnings: [], roomSummary: null, ...over,
});
const detail = (units: unknown[] = [], over: Record<string, unknown> = {}) => ({
  building: { id: 'b1', name: 'Güneş Apt', blockName: 'A Blok', kind: 'RESIDENTIAL', northAngle: null, createdAt: 'x', updatedAt: 'x' },
  levels: [{ id: 'L0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 }, { id: 'L1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 }, { id: 'L2', name: '2. Kat', kind: 'NORMAL', sortOrder: 2, elevation: 6 }],
  units,
  schedule: { areaBasis: 'HOME_AREA_TABLE', rows: [{ bbNo: '12/3', deedGrossArea: 111.5 }], totals: {} },
  ...over,
});
const units = () => [
  unit('h1', { name: 'Daire 1', unitNo: '1', kind: 'FLAT', roomSummary: { rooms: 3, salons: 1, label: '3+1' }, warnings: [{ code: 'OVERLAP' }, { code: 'CLEAR_HEIGHT' }] }),
  unit('h2', { name: 'Dükkan', unitNo: '2', kind: 'SHOP' }),
  unit('h3', { name: '', kind: 'STORAGE' }),
  unit('gone', { name: 'Silinmiş', removed: true }),
];
let responses: { list: unknown; detail: unknown };
const calls = (path: string) => (client.GET as jest.Mock).mock.calls.filter(([p]) => p === path);
const message = (data: unknown) => act(() => mockProps.onMessage?.({ nativeEvent: { url: `${origin}/embed/building/b1?perf=1`, data: typeof data === 'string' ? data : JSON.stringify(data) } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
const showScreen = async () => {
  const screen = await render(<BuildingScreen />, { wrapper });
  await waitFor(() => expect(mockProps).toBeDefined());
  return screen;
};

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear(); queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  mockProps = undefined as unknown as WebViewProps;
  mockCapability = 'present';
  responses = { list: [], detail: detail(units()) };
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'b1' });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', entitlements: { buildingQuota: 0 } } });
  (client.GET as jest.Mock).mockImplementation(async (path: string) => {
    const value = path === '/api/v1/buildings' ? responses.list : responses.detail;
    if (value instanceof Error) throw value;
    if (value && typeof value === 'object' && 'failure' in value) {
      const statusCode = (value as { failure: number }).failure;
      return { data: undefined, error: { statusCode, code: statusCode === 404 ? 'NOT_FOUND' : 'INTERNAL', message: 'x' }, response: { ok: false, status: statusCode } };
    }
    return ok(value);
  });
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

describe('buildings list screen', () => {
  it('shows a spinner, then each building with its name and counts; a tap opens that building', async () => {
    responses.list = [summary('b1', 'Güneş Apt', 3, 7, 'A Blok'), summary('b2', 'Kuzey Plaza', 1, 1)];
    const screen = await render(<BuildingsScreen />, { wrapper });
    expect(screen.getByText('My buildings')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    expect(screen.getByText('A Blok')).toBeTruthy();
    expect(screen.getByText('3 levels · 7 units')).toBeTruthy();
    expect(screen.getByText('1 level · 1 unit')).toBeTruthy();
    await fireEvent.press(screen.getByText('Kuzey Plaza'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/buildings/[id]', params: { id: 'b2' } });
  });
  it('reads on a free plan too: no quota check, no redirect to plans, nothing to create or delete', async () => {
    responses.list = [summary('b1', 'Güneş Apt', 3, 7)];
    const screen = await render(<BuildingsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    expect(useMe).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.queryByText(/new|create|delete|edit/i)).toBeNull();
    expect(screen.queryByText(/csv/i)).toBeNull();
  });
  it('an empty list says buildings are created on the web', async () => {
    const screen = await render(<BuildingsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('No buildings yet')).toBeTruthy());
    expect(screen.getByText('You can create buildings on the web.')).toBeTruthy();
  });
  it('an error shows the reason and a retry that reads again', async () => {
    responses.list = apiError(500);
    const screen = await render(<BuildingsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('The building could not be loaded. Check your connection and try again.')).toBeTruthy());
    expect(calls('/api/v1/buildings')).toHaveLength(1);
    responses.list = [summary('b1', 'Güneş Apt', 3, 7)];
    await fireEvent.press(screen.getByText('Retry'));
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    expect(calls('/api/v1/buildings')).toHaveLength(2);
  });
  it('a failed capability read (network error) is not "unavailable": the common error state with Retry, which asks again; nothing is requested meanwhile', async () => {
    mockCapability = 'error';
    const screen = await render(<BuildingsScreen />, { wrapper });
    expect(screen.getByText('The building could not be loaded. Check your connection and try again.')).toBeTruthy();
    expect(screen.queryByText('Buildings are not available on this server yet.')).toBeNull();
    expect(calls('/api/v1/buildings')).toHaveLength(0);
    await fireEvent.press(screen.getByText('Retry'));
    expect(mockRetryCapability).toHaveBeenCalledTimes(1);
  });
  it('an API without building-massing@1 is never asked for buildings (deep link): the screen says they are not available yet', async () => {
    mockCapability = 'absent';
    responses.list = [summary('b1', 'Güneş Apt', 3, 7)];
    const screen = await render(<BuildingsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('Buildings are not available on this server yet.')).toBeTruthy());
    expect(calls('/api/v1/buildings')).toHaveLength(0);
    expect(screen.queryByText('Güneş Apt')).toBeNull();
    expect(screen.queryByText('Retry')).toBeNull();
  });
  it('while the capability list is still being read nothing is requested and a spinner shows; once it lists the key the buildings load', async () => {
    mockCapability = 'loading';
    responses.list = [summary('b1', 'Güneş Apt', 3, 7)];
    const screen = await render(<BuildingsScreen />, { wrapper });
    expect(calls('/api/v1/buildings')).toHaveLength(0);
    expect(screen.queryByText('Buildings are not available on this server yet.')).toBeNull();
    mockCapability = 'present';
    await screen.rerender(<BuildingsScreen />);
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    expect(calls('/api/v1/buildings')).toHaveLength(1);
  });
  it('says it in Turkish', async () => {
    mockCapability = 'absent';
    await i18n.changeLanguage('tr');
    const screen = await render(<BuildingsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('Binalar bu sunucuda henüz kullanılamıyor.')).toBeTruthy());
  });
  it('Back goes back, or to the Rooms tab when there is no history', async () => {
    const screen = await render(<BuildingsScreen />, { wrapper });
    await fireEvent.press(screen.getByLabelText('Back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
    await fireEvent.press(screen.getByLabelText('Back'));
    expect(router.replace).toHaveBeenCalledWith('/rooms');
  });
});

describe('building screen', () => {
  it('waits for the building (spinner, no page yet), then shows its name, level and unit counts (removed units not counted) and loads the embed page', async () => {
    const screen = await render(<BuildingScreen />, { wrapper });
    expect(screen.queryByTestId('building-web')).toBeNull();
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    expect(screen.getByTestId('building-summary').props.children.join('')).toBe('3 levels · 3 units');
    expect(calls('/api/v1/buildings/{id}')).toEqual([['/api/v1/buildings/{id}', { params: { path: { id: 'b1' } } }]]);
    // the page: the embed route of this building (a dev build appends perf=1), after the token is fetched
    await waitFor(() => expect(mockProps?.source).toEqual({ uri: `${WEB_URL.replace(/\/+$/, '')}/embed/building/b1?perf=1` }));
  });
  it('lists the units plainly (name, number, kind, "3+1 (estimate)", warning count), skips removed ones and shows no deed or bbNo anywhere', async () => {
    const screen = await showScreen();
    await waitFor(() => expect(screen.getByTestId('building-unit-h1')).toBeTruthy());
    expect(screen.getByText('Daire 1')).toBeTruthy();
    expect(screen.getByText('No. 1 · Flat')).toBeTruthy();
    expect(screen.getByText('3+1 (estimate)')).toBeTruthy();
    expect(screen.getByText('2 warnings')).toBeTruthy();
    expect(screen.getByText('No. 2 · Shop')).toBeTruthy();
    expect(screen.getByText('Unnamed unit')).toBeTruthy();
    expect(screen.getByText('Storage')).toBeTruthy();
    expect(screen.queryByTestId('building-unit-gone')).toBeNull();
    expect(screen.queryByText('Silinmiş')).toBeNull();
    // a unit without warnings or a summary shows neither line
    expect(screen.queryByText('0 warnings')).toBeNull();
    expect(JSON.stringify(screen.toJSON(), (key, value) => (key === 'Provider' || key === 'Consumer' ? undefined : value))).not.toMatch(/12\/3|111\.5|bbNo|deed|Tapu/i);
  });
  it('Turkish copy: "3+1 (tahmini)", counts and kinds', async () => {
    await i18n.changeLanguage('tr');
    const screen = await showScreen();
    await waitFor(() => expect(screen.getByTestId('building-unit-h1')).toBeTruthy());
    expect(screen.getByText('3+1 (tahmini)')).toBeTruthy();
    expect(screen.getByText('2 uyarı')).toBeTruthy();
    expect(screen.getByText('No 2 · Dükkan')).toBeTruthy();
    expect(screen.getByTestId('building-summary').props.children.join('')).toBe('3 kat · 3 birim');
  });
  it('the cache holds only the cut-down building (no schedule, deed, bbNo, placement) and nothing is persisted', async () => {
    const setItem = jest.spyOn(AsyncStorage, 'setItem');
    const screen = await showScreen();
    await waitFor(() => expect(screen.getByTestId('building-unit-h1')).toBeTruthy());
    const cached = JSON.stringify(queryClient.getQueryData(['buildings', 'b1']));
    expect(cached).toContain('h1');
    expect(cached).not.toMatch(/bbNo|deedGrossArea|schedule|placement|mappings/);
    expect(setItem).not.toHaveBeenCalled();
  });
  it('tapping a unit row opens that home', async () => {
    const screen = await showScreen();
    await waitFor(() => expect(screen.getByTestId('building-unit-h2')).toBeTruthy());
    await fireEvent.press(screen.getByText('Dükkan'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/homes/[id]', params: { id: 'h2' } });
  });
  it('buildingUnit/open from the page opens that home once (a repeat inside a second is one intent; another unit opens its own)', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(10_000);
    await showScreen();
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await message({ type: 'buildingUnit/open', homeId: 'h1' });
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith({ pathname: '/homes/[id]', params: { id: 'h1' } });
    now.mockReturnValue(10_400);
    await message({ type: 'buildingUnit/open', homeId: 'h1' });
    expect(router.push).toHaveBeenCalledTimes(1);
    await message({ type: 'buildingUnit/open', homeId: 'h2' });
    expect(router.push).toHaveBeenCalledTimes(2);
    now.mockReturnValue(12_000);
    await message({ type: 'buildingUnit/open', homeId: 'h1' });
    expect(router.push).toHaveBeenCalledTimes(3);
  });
  it('a malformed or unsafe message is ignored: bad id, wrong shape, not JSON, a nav to a home path (which would close the screen is not used either)', async () => {
    await showScreen();
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    for (const bad of [{ type: 'buildingUnit/open', homeId: '../etc' }, { type: 'buildingUnit/open', homeId: 'a/b' }, { type: 'buildingUnit/open', homeId: '' }, { type: 'buildingUnit/open' }, { type: 'buildingUnit/open', homeId: 7 },
      '{"type":"buildingUnit/open"', 'nonsense', { type: 'buildingUnit/opened', homeId: 'h1' }, { type: 'homeRoom/selected', spaceId: 's1' }]) {
      await message(bad);
    }
    expect(router.push).not.toHaveBeenCalled();
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });
  it('a message from another page (not this building\'s embed document) is not accepted', async () => {
    await showScreen();
    await waitFor(() => expect(mockProps.onMessage).toBeDefined());
    await act(() => mockProps.onMessage?.({ nativeEvent: { url: `${origin}/embed/building/other`, data: JSON.stringify({ type: 'buildingUnit/open', homeId: 'h1' }) } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
    await act(() => mockProps.onMessage?.({ nativeEvent: { url: 'https://evil.example/embed/building/b1', data: JSON.stringify({ type: 'buildingUnit/open', homeId: 'h1' }) } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
    expect(router.push).not.toHaveBeenCalled();
  });
  it('a failed read shows the error and a retry that reads again; the page is not loaded meanwhile', async () => {
    responses.detail = apiError(500);
    const screen = await render(<BuildingScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('The building could not be loaded. Check your connection and try again.')).toBeTruthy());
    expect(screen.queryByTestId('building-web')).toBeNull();
    responses.detail = detail(units());
    await fireEvent.press(screen.getByText('Retry'));
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    expect(calls('/api/v1/buildings/{id}')).toHaveLength(2);
    expect(screen.getByTestId('building-web')).toBeTruthy();
  });
  it('a 404 (or 403) says the building is gone and offers no retry', async () => {
    responses.detail = apiError(404);
    const screen = await render(<BuildingScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('Building not found. It may have been deleted, or you may not have access.')).toBeTruthy());
    expect(screen.queryByText('Retry')).toBeNull();
    expect(screen.queryByTestId('building-web')).toBeNull();
  });
  it('a failed capability read (network error) is not "unavailable": the common error state with Retry, which asks again; no building is requested meanwhile', async () => {
    mockCapability = 'error';
    const screen = await render(<BuildingScreen />, { wrapper });
    expect(screen.getByText('The building could not be loaded. Check your connection and try again.')).toBeTruthy();
    expect(screen.queryByText('Buildings are not available on this server yet.')).toBeNull();
    expect(client.GET).not.toHaveBeenCalled();
    expect(mockProps).toBeUndefined();
    await fireEvent.press(screen.getByText('Retry'));
    expect(mockRetryCapability).toHaveBeenCalledTimes(1);
  });
  it('an API without building-massing@1 (deep link, restored navigation state): no building read, no 3D page (it is what asks for /massing), no error state; the screen says buildings are not available yet', async () => {
    mockCapability = 'absent';
    const screen = await render(<BuildingScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('Buildings are not available on this server yet.')).toBeTruthy());
    expect(client.GET).not.toHaveBeenCalled();
    expect(mockProps).toBeUndefined();
    expect(screen.queryByTestId('building-web')).toBeNull();
    expect(screen.queryByTestId('building-units')).toBeNull();
    expect(screen.queryByText('Retry')).toBeNull();
    expect(screen.queryByText('The building could not be loaded. Check your connection and try again.')).toBeNull();
    expect(screen.queryByText('Building not found. It may have been deleted, or you may not have access.')).toBeNull();
  });
  it('while the capability list is still being read nothing is requested and no page loads (a spinner shows); once it lists the key the building loads as before', async () => {
    mockCapability = 'loading';
    const screen = await render(<BuildingScreen />, { wrapper });
    expect(client.GET).not.toHaveBeenCalled();
    expect(mockProps).toBeUndefined();
    expect(screen.queryByText('Buildings are not available on this server yet.')).toBeNull();
    expect(screen.queryByTestId('building-web')).toBeNull();
    mockCapability = 'present';
    await screen.rerender(<BuildingScreen />);
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    expect(calls('/api/v1/buildings/{id}')).toHaveLength(1);
    await waitFor(() => expect(mockProps?.source).toEqual({ uri: `${WEB_URL.replace(/\/+$/, '')}/embed/building/b1?perf=1` }));
  });
  it('the unavailable note is in Turkish and Back still works', async () => {
    mockCapability = 'absent';
    await i18n.changeLanguage('tr');
    const screen = await render(<BuildingScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('Binalar bu sunucuda henüz kullanılamıyor.')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Geri'));
    expect(router.back).toHaveBeenCalled();
  });
  it('an unsafe route id is rejected without any request', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ id: '../homes' });
    const screen = await render(<BuildingScreen />, { wrapper });
    expect(screen.getByText('Building not found. It may have been deleted, or you may not have access.')).toBeTruthy();
    expect(client.GET).not.toHaveBeenCalled();
    expect(screen.queryByTestId('building-web')).toBeNull();
  });
  it('a page load error shows the panel\'s own reason text with a retry (like the home 3D screen)', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {}); // PanelWebView logs the failure reason
    const screen = await showScreen();
    await waitFor(() => expect(mockProps.onError).toBeDefined());
    await act(() => { mockProps.onError?.({ nativeEvent: { description: 'net down' } } as Parameters<NonNullable<WebViewProps['onError']>>[0]); });
    expect(screen.getByText(`${i18n.t('panel.loadError')} (hata: net down)`)).toBeTruthy();
    expect(screen.getByText('Retry')).toBeTruthy();
    expect(screen.getByTestId('building-unit-h1')).toBeTruthy(); // the plain list stays usable
  });
  it('a downgraded user reads the building: no quota lookup, no plans redirect', async () => {
    const screen = await showScreen();
    await waitFor(() => expect(screen.getByTestId('building-unit-h1')).toBeTruthy());
    expect(useMe).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: '/plans' }));
  });
  it('Back goes back, or to the buildings list when there is no history', async () => {
    const screen = await showScreen();
    await waitFor(() => expect(screen.getByText('Güneş Apt')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
    await fireEvent.press(screen.getByLabelText('Back'));
    expect(router.replace).toHaveBeenCalledWith('/buildings');
  });
  it('has no edit, create, delete, share or CSV control', async () => {
    const screen = await showScreen();
    await waitFor(() => expect(screen.getByTestId('building-unit-h1')).toBeTruthy());
    expect(screen.queryByText(/edit|create|delete|share|csv|schedule|place|layout/i)).toBeNull();
  });
});

describe('model', () => {
  it('buildingPagePath appends perf=1 for a dev build only', () => {
    expect(buildingPagePath('b1', true)).toBe('/embed/building/b1?perf=1');
    expect(buildingPagePath('b1', false)).toBe('/embed/building/b1');
  });
  it('isSafeId is the id shape of the home screen', () => {
    for (const ok of ['b1', 'a-B_9', 'x'.repeat(64), '3f6c1c52-8a41-4d38-9b64-0d9f5a7b2c10']) expect(isSafeId(ok)).toBe(true);
    for (const bad of ['', 'x'.repeat(65), 'a/b', '../x', 'a b', 'a?b', 'a.b', 5, null, undefined]) expect(isSafeId(bad)).toBe(false);
  });
  it('hasBuildings is true only for a non-empty array', () => {
    expect(hasBuildings([{}])).toBe(true);
    for (const no of [[], undefined, null, {}, 'x', { length: 1 }]) expect(hasBuildings(no)).toBe(false);
  });
});

describe('i18n', () => {
  it.each(['en', 'tr'])('every unit kind and plural of the building copy exists in %s', async (lng) => {
    for (const kind of ['FLAT', 'SHOP', 'OFFICE', 'STORAGE', 'PARKING', 'COMMON', 'TECHNICAL', 'OTHER']) expect(i18n.exists(`buildings.kind.${kind}`, { lng })).toBe(true);
    for (const key of ['entry.summary', 'entry.label', 'levels', 'units', 'unit.warnings']) {
      expect(i18n.t(`buildings.${key}`, { lng, count: 1 })).not.toBe(`buildings.${key}`);
      expect(i18n.t(`buildings.${key}`, { lng, count: 5 })).not.toBe(`buildings.${key}`);
    }
  });
});
