import type * as ReactModule from 'react';
import type * as NativeModule from 'react-native';
import { cleanup, render, waitFor } from '@testing-library/react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { WebViewProps } from 'react-native-webview';
import EditorScreen from '../app/editor/[designId]';
import { WEB_URL } from '../config';
import { originOf } from '../embed/bridge';
import { canShareImage } from '../editor/shareImage';
import '../i18n';

/** GENEL-09: the editor page learns only from the injected `shareImage` flag that this app takes pictures. */
let mockProps: WebViewProps | null = null;
jest.mock('expo-router', () => ({
  Redirect: () => null,
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) }, useLocalSearchParams: jest.fn(),
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback])),
}));
jest.mock('../auth/session', () => {
  const state = { status: 'authenticated', getValidAccessToken: jest.fn().mockResolvedValue('tok'), refresh: jest.fn() };
  return { useSession: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});
jest.mock('../editor/shareImage', () => ({ canShareImage: jest.fn(), shareImage: jest.fn(), sharingImage: jest.fn(() => false) }));
jest.mock('react-native-webview', () => ({ WebView: (props: WebViewProps) => {
  mockProps = props;
  return jest.requireActual<typeof ReactModule>('react').createElement(jest.requireActual<typeof NativeModule>('react-native').View);
} }));

afterEach(async () => { await cleanup(); mockProps = null; });

/** Runs the injected script as the page would, on the editor's own origin. */
async function hostOf() {
  jest.mocked(useLocalSearchParams).mockReturnValue({ designId: '11111111-1111-4111-8111-111111111111' });
  await render(<EditorScreen />, { wrapper: ({ children }: { children: React.ReactNode }) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider> });
  await waitFor(() => expect(mockProps).not.toBeNull());
  const page: { __KEYIF_HOST__?: Record<string, unknown> } = {};
  new Function('window', 'location', mockProps!.injectedJavaScriptBeforeContentLoaded!)(page, { origin: originOf(WEB_URL) });
  return page.__KEYIF_HOST__!;
}

it('is set in a build that can share pictures', async () => {
  jest.mocked(canShareImage).mockReturnValue(true);
  expect(await hostOf()).toMatchObject({ accessToken: 'tok', shareImage: true });
});
it('is missing in a build that cannot', async () => {
  jest.mocked(canShareImage).mockReturnValue(false);
  const host = await hostOf();
  expect(host).toMatchObject({ accessToken: 'tok' });
  expect(host).not.toHaveProperty('shareImage');
});
