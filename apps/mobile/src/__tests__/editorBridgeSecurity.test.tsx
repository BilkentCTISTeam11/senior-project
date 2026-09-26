import { act, renderHook } from '@testing-library/react-native';
import { useSession } from '../auth/session';
import { useEditorBridge } from '../editor/useEditorBridge';
import '../i18n';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(), push: jest.fn(), replace: jest.fn() },
}));

afterEach(() => jest.restoreAllMocks());

it('ignores duplicate page refresh requests while the native refresh is in flight', async () => {
  let resolveRefresh: (token: string | null) => void = () => {};
  const refresh = jest.fn(() => new Promise<string | null>((resolve) => { resolveRefresh = resolve; }));
  useSession.setState({ refresh });
  const send = jest.fn();
  const bridge = await renderHook(() => useEditorBridge(send, { sendTokenOnReady: false }));

  await act(() => {
    bridge.result.current.onMessage({ type: 'auth/refresh', requestId: 'r1' });
    bridge.result.current.onMessage({ type: 'auth/refresh', requestId: 'r2' });
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => { resolveRefresh('fresh-token'); });
  expect(send).toHaveBeenCalledWith({ type: 'auth/token', accessToken: 'fresh-token' });
  await bridge.unmount();
});

it('allows at most three page refreshes in a rolling minute', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const refresh = jest.fn().mockResolvedValue('fresh-token');
  useSession.setState({ refresh });
  const send = jest.fn();
  const bridge = await renderHook(() => useEditorBridge(send, { sendTokenOnReady: false }));

  for (let i = 0; i < 3; i++) {
    await act(async () => { bridge.result.current.onMessage({ type: 'auth/refresh', requestId: `r${i}` }); });
  }
  await act(() => { bridge.result.current.onMessage({ type: 'auth/refresh', requestId: 'r4' }); });
  expect(refresh).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenCalledWith({ type: 'error', message: 'auth/refresh rate limit exceeded' });

  now.mockReturnValue(1_060_001);
  await act(async () => { bridge.result.current.onMessage({ type: 'auth/refresh', requestId: 'r5' }); });
  expect(refresh).toHaveBeenCalledTimes(4);
  await bridge.unmount();
});
