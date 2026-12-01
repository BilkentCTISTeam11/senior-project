import type * as ReactModule from 'react';
import type * as NativeModule from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { BackHandler, Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { WebViewProps } from 'react-native-webview';
import { PanelWebView } from '../panel/PanelWebView';
import { WEB_URL } from '../config';
import { CLEAR_PANEL_STORAGE } from '../panel/model';
import { originOf } from '../embed/bridge';
import i18n from '../i18n';

let mockProps: WebViewProps;
const mockInject = jest.fn();
const mockReload = jest.fn();
const mockGetToken = jest.fn().mockResolvedValue('fresh');
const mockReceive = jest.fn();
const mockBack = jest.fn();
const mockResetReady = jest.fn();
const mockLoadStart = jest.fn();
let mockMountCount = 0;
let mockReady = true;
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => void) => { jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback]); } }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: mockGetToken }) } }));
jest.mock('../panel/StepUpPrompt', () => ({ useStepUpPrompt: () => ({ ask: jest.fn(), prompt: null }) }));
jest.mock('../panel/usePanelBridge', () => ({ usePanelBridge: () => ({ ready: mockReady, resetReady: mockResetReady, onMessage: mockReceive, back: mockBack, onLoadStart: mockLoadStart }) }));
jest.mock('react-native-webview', () => ({ WebView: jest.requireActual<typeof ReactModule>('react').forwardRef((props: WebViewProps, ref: React.Ref<unknown>) => {
  mockProps = props;
  jest.requireActual<typeof ReactModule>('react').useEffect(() => { mockMountCount += 1; }, []);
  jest.requireActual<typeof ReactModule>('react').useImperativeHandle(ref, () => ({ injectJavaScript: mockInject, reload: mockReload }), []);
  return jest.requireActual<typeof ReactModule>('react').createElement(jest.requireActual<typeof NativeModule>('react-native').View, { testID: 'native-panel' });
}) }));
const wrap = (children: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider>;
const origin = originOf(WEB_URL)!;
beforeEach(async () => { jest.clearAllMocks(); mockReady = true; mockMountCount = 0; await i18n.changeLanguage('en'); });
afterEach(() => jest.restoreAllMocks());

it('uses explicit navigation/window trust, locale-only guarded pre-load injection and no incognito', async () => {
  const external = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={jest.fn()} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  expect(mockProps.originWhitelist).toEqual(['*']);
  expect(mockProps.setSupportMultipleWindows).toBe(true);
  expect(mockProps.incognito).toBeUndefined();
  expect(mockProps.injectedJavaScriptBeforeContentLoaded).not.toContain('fresh');
  expect(mockProps.injectedJavaScriptBeforeContentLoaded).not.toContain('accessToken');
  expect(mockProps.injectedJavaScriptBeforeContentLoaded).toContain(`if (location.origin === ${JSON.stringify(origin)})`);
  expect(mockProps.source).toEqual({ uri: `${WEB_URL}/vendor/products` });
  const request = (url: string, isTopFrame = true) => mockProps.onShouldStartLoadWithRequest?.({ url, isTopFrame } as Parameters<NonNullable<WebViewProps['onShouldStartLoadWithRequest']>>[0]);
  expect(request('keyif://admin-panel')).toBe(false);
  expect(request('https://elsewhere.example/document')).toBe(false);
  expect(external).toHaveBeenCalledWith('https://elsewhere.example/document');
  expect(request('https://elsewhere.example/frame', false)).toBe(false);
  expect(request(`${origin}/vendor/products/new`)).toBe(true);
  await act(() => mockProps.onOpenWindow?.({ nativeEvent: { targetUrl: `${origin}/vendor/products/new` } } as Parameters<NonNullable<WebViewProps['onOpenWindow']>>[0]));
  expect(mockInject).toHaveBeenLastCalledWith(`if (location.origin === ${JSON.stringify(origin)}) { location.assign(${JSON.stringify(`${origin}/vendor/products/new`)}); } true;`);
  const assigned = mockInject.mock.calls.length;
  await act(() => mockProps.onOpenWindow?.({ nativeEvent: { targetUrl: `${origin}/vendor/products/new` } } as Parameters<NonNullable<WebViewProps['onOpenWindow']>>[0]));
  expect(mockInject).toHaveBeenCalledTimes(assigned + 1); // Reopening the same URL still loads.
  await act(() => mockProps.onOpenWindow?.({ nativeEvent: { targetUrl: 'javascript:alert(1)' } } as Parameters<NonNullable<WebViewProps['onOpenWindow']>>[0]));
  expect(mockInject).toHaveBeenLastCalledWith(`if (location.origin === ${JSON.stringify(origin)}) { location.assign(${JSON.stringify(`${origin}/vendor/products/new`)}); } true;`);
  await screen.unmount();
});
it('checks message origins, sends back from the header and hardware, and clears storage on unmount', async () => {
  const subscription = jest.spyOn(BackHandler, 'addEventListener');
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={jest.fn()} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  await act(() => mockProps.onMessage?.({ nativeEvent: { url: 'https://evil.example/vendor', data: '{"type":"ready"}' } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
  expect(mockReceive).not.toHaveBeenCalled();
  await act(() => mockProps.onMessage?.({ nativeEvent: { url: `${origin}/vendor/products`, data: '{"type":"ready"}' } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]));
  expect(mockReceive).toHaveBeenCalledWith('{"type":"ready"}');
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(mockBack).toHaveBeenCalledTimes(1);
  const hardware = subscription.mock.calls.find(([event]) => event === 'hardwareBackPress')![1];
  expect(hardware({} as never)).toBe(true);
  expect(mockBack).toHaveBeenCalledTimes(2);
  await screen.unmount();
  expect(mockInject).toHaveBeenCalledWith(`if (location.origin === ${JSON.stringify(origin)}) { ${CLEAR_PANEL_STORAGE} } true;`);
});
it('shows a recoverable error and reloads after a content process crash', async () => {
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={jest.fn()} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  await act(() => mockProps.onError?.({} as Parameters<NonNullable<WebViewProps['onError']>>[0]));
  expect(screen.getByRole('alert')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(mockGetToken).toHaveBeenCalledTimes(2));
  await act(() => mockProps.onContentProcessDidTerminate?.({} as Parameters<NonNullable<WebViewProps['onContentProcessDidTerminate']>>[0]));
  await waitFor(() => expect(mockGetToken).toHaveBeenCalledTimes(3));
  await screen.unmount();
});

it.each(['header', 'hardware'])('!ready %s Back clears before close', async (source) => {
  mockReady = false;
  const subscription = jest.spyOn(BackHandler, 'addEventListener');
  const close = jest.fn();
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={close} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  await act(() => mockProps.onLoadEnd?.({ nativeEvent: { url: `${origin}/vendor/products` } } as Parameters<NonNullable<WebViewProps['onLoadEnd']>>[0]));
  if (source === 'header') await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  else await act(() => { subscription.mock.calls.find(([event]) => event === 'hardwareBackPress')![1]({} as never); });
  expect(mockBack).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  expect(mockInject.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]!);
  await screen.unmount();
});
it('Android ready waits for a trusted load end and load start clears trust', async () => {
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={jest.fn()} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  const ready = () => mockProps.onMessage?.({ nativeEvent: { url: origin, data: '{"type":"ready"}' } } as Parameters<NonNullable<WebViewProps['onMessage']>>[0]);
  await act(ready);
  expect(mockReceive).not.toHaveBeenCalled();
  await act(() => mockProps.onLoadEnd?.({ nativeEvent: { url: `${origin}/vendor/products?x=a/b#details` } } as Parameters<NonNullable<WebViewProps['onLoadEnd']>>[0]));
  expect(mockReceive).toHaveBeenCalledTimes(1);
  await act(() => mockProps.onLoadStart?.({} as Parameters<NonNullable<WebViewProps['onLoadStart']>>[0]));
  await act(ready);
  expect(mockReceive).toHaveBeenCalledTimes(1);
  expect(mockLoadStart).toHaveBeenCalledTimes(1);
  await screen.unmount();
});
it('language changes do not remount the WebView or fetch another token', async () => {
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={jest.fn()} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  await act(async () => { await i18n.changeLanguage('tr'); });
  expect(mockMountCount).toBe(1);
  expect(mockGetToken).toHaveBeenCalledTimes(1);
  await screen.unmount();
});
it('same-origin full-document exits close instead of silently blocking', async () => {
  const close = jest.fn();
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={close} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  await act(() => mockProps.onLoadEnd?.({ nativeEvent: { url: `${origin}/vendor/products` } } as Parameters<NonNullable<WebViewProps['onLoadEnd']>>[0]));
  await act(() => {
    expect(mockProps.onShouldStartLoadWithRequest?.({ url: `${origin}/admin`, isTopFrame: true } as Parameters<NonNullable<WebViewProps['onShouldStartLoadWithRequest']>>[0])).toBe(false);
  });
  expect(mockReceive).toHaveBeenCalledWith({ type: 'nav', path: '/admin' });
  await screen.unmount();
});

it('a failed best-effort storage clear never prevents close', async () => {
  mockReady = false;
  const close = jest.fn();
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={close} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  await act(() => mockProps.onLoadEnd?.({ nativeEvent: { url: `${origin}/vendor/products` } } as Parameters<NonNullable<WebViewProps['onLoadEnd']>>[0]));
  mockInject.mockImplementationOnce(() => { throw new Error('content process detached'); });
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(close).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

it('exposes sendToPage (guarded by the trusted origin) and reports ready', async () => {
  const handle: { current: { sendToPage: (m: never) => void } | null } = { current: null };
  const onReady = jest.fn();
  const screen = await render(wrap(<PanelWebView prefix="/vendor" path="/vendor/products" title="Products" close={jest.fn()} handleRef={handle as never} onReady={onReady} />));
  await waitFor(() => expect(screen.getByTestId('native-panel')).toBeTruthy());
  expect(onReady).toHaveBeenCalledTimes(1);
  const draft = { type: 'homeStair/draft', rev: 2, connectionId: null, params: { a: 1 }, spaceAId: 'a', spaceBId: 'b' };
  mockInject.mockClear();
  handle.current!.sendToPage(draft as never);
  expect(mockInject).not.toHaveBeenCalled(); // main document not loaded and trusted yet
  await act(() => mockProps.onLoadEnd?.({ nativeEvent: { url: `${origin}/vendor/products` } } as Parameters<NonNullable<WebViewProps['onLoadEnd']>>[0]));
  handle.current!.sendToPage(draft as never);
  expect(mockInject).toHaveBeenCalledTimes(1);
  const script = mockInject.mock.calls[0]![0] as string;
  expect(script).toContain(`location.origin === ${JSON.stringify(origin)}`);
  expect(script).toContain('__keyifHostReceive');
  expect(script).toContain('homeStair/draft');
});
