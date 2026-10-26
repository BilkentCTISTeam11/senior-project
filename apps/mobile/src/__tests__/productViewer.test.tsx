import { act, fireEvent, render } from '@testing-library/react-native';
import type { WebViewProps } from 'react-native-webview';
import { Linking } from 'react-native';
import type * as ReactNative from 'react-native';
import i18n from '../i18n';
import { WEB_URL } from '../config';
import { ProductViewer } from '../product/ProductViewer';

jest.mock('react-native-webview', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { WebView: (props: WebViewProps) => <View testID="product-3d-webview" {...props} /> };
});
beforeAll(async () => {
  await i18n.changeLanguage('en');
});

it('keeps the loading overlay until a trusted ready message and retries after failures or process termination', async () => {
  const screen = await render(<ProductViewer slug="chair" />);
  expect(screen.getByTestId('product-3d-loading')).toBeTruthy();
  const props = () => screen.getByTestId('product-3d-webview').props as WebViewProps;
  expect(props().sharedCookiesEnabled).toBe(false);
  expect(props().thirdPartyCookiesEnabled).toBe(false);
  const send = async (url: string, data: unknown) =>
    act(() =>
      props().onMessage?.({ nativeEvent: { url, data: JSON.stringify(data) } } as Parameters<
        NonNullable<WebViewProps['onMessage']>
      >[0]),
    );
  await send('https://untrusted.test', { type: 'ready' });
  expect(screen.getByTestId('product-3d-loading')).toBeTruthy();
  await send(`${WEB_URL}/embed/product/chair`, { type: 'ready' });
  expect(screen.queryByTestId('product-3d-loading')).toBeNull();
  await act(() =>
    props().onContentProcessDidTerminate?.(
      {} as Parameters<NonNullable<WebViewProps['onContentProcessDidTerminate']>>[0],
    ),
  );
  expect(screen.getByTestId('product-3d-loading')).toBeTruthy();
  await send(`${WEB_URL}/embed/product/chair`, { type: 'ready' });
  await act(() =>
    props().onRenderProcessGone?.(
      {} as Parameters<NonNullable<WebViewProps['onRenderProcessGone']>>[0],
    ),
  );
  expect(screen.getByTestId('product-3d-loading')).toBeTruthy();
  await send(`${WEB_URL}/embed/product/chair`, { type: 'error', message: 'failed' });
  expect(screen.getByTestId('product-3d-error')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('retry-product-3d'));
  expect(screen.getByTestId('product-3d-webview')).toBeTruthy();
  expect(screen.getByTestId('product-3d-loading')).toBeTruthy();
});

it('opens external top-level navigation in the browser while blocking untrusted documents', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const screen = await render(<ProductViewer slug="chair" />);
  const nav = screen.getByTestId('product-3d-webview').props
    .onShouldStartLoadWithRequest as NonNullable<WebViewProps['onShouldStartLoadWithRequest']>;
  expect(nav({ url: 'https://external.test', isTopFrame: true } as Parameters<typeof nav>[0])).toBe(
    false,
  );
  expect(open).toHaveBeenCalledWith('https://external.test');
  expect(nav({ url: 'javascript:alert(1)', isTopFrame: true } as Parameters<typeof nav>[0])).toBe(
    false,
  );
  expect(
    nav({ url: `${WEB_URL}/embed/product/chair`, isTopFrame: true } as Parameters<typeof nav>[0]),
  ).toBe(true);
  open.mockRestore();
});

it('offers retry when a page never reports ready', async () => {
  jest.useFakeTimers();
  const screen = await render(<ProductViewer slug="chair" />);
  await act(() => jest.advanceTimersByTime(30_000));
  expect(screen.getByTestId('product-3d-error')).toBeTruthy();
  await screen.unmount();
  jest.useRealTimers();
});
