import { act, renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';
import { usePanelBridge } from '../panel/usePanelBridge';
import i18n from '../i18n';

const mockSession = { status: 'authenticated', getValidAccessToken: jest.fn(), refresh: jest.fn(), logout: jest.fn() };
const mockToast = jest.fn();
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => mockSession } }));
jest.mock('../ui', () => ({ toast: { show: (message: string) => mockToast(message) } }));
beforeEach(async () => {
  jest.clearAllMocks();
  mockSession.status = 'authenticated';
  mockSession.getValidAccessToken.mockResolvedValue('valid');
  mockSession.refresh.mockResolvedValue('refreshed');
  mockSession.logout.mockResolvedValue(undefined);
  await i18n.changeLanguage('en');
});
afterEach(() => jest.useRealTimers());
async function setup() {
  const send = jest.fn();
  const options = { reload: jest.fn(), close: jest.fn(), fail: jest.fn() };
  const hook = await renderHook(() => usePanelBridge('/vendor', send, options));
  return { send, options, hook };
}

it('wires nav to close/native password, leaves prefix navigation inside the panel, and reports errors', async () => {
  const { hook, options } = await setup();
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/vendor/products?filter=a/b#details' }); });
  expect(options.close).not.toHaveBeenCalled();
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/' }); });
  expect(options.close).toHaveBeenCalledTimes(1);
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/vendor/settings/password' }); });
  expect(options.close).toHaveBeenCalledTimes(2);
  expect(router.push).toHaveBeenCalledWith('/settings/password');
  await act(async () => { hook.result.current.onMessage({ type: 'error', message: 'page failed' }); });
  expect(options.fail).toHaveBeenCalledTimes(1);
  await hook.unmount();
});
it('login refresh sends the token then reloads; a repeated session end signs out and shows expiry', async () => {
  const { hook, options, send } = await setup();
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/login' }); });
  expect(mockSession.refresh).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ type: 'auth/token', accessToken: 'refreshed' });
  expect(send.mock.invocationCallOrder[0]).toBeLessThan(options.reload.mock.invocationCallOrder[0]!);
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/login' }); });
  expect(mockSession.refresh).toHaveBeenCalledTimes(1);
  expect(mockSession.logout).toHaveBeenCalledTimes(1);
  expect(mockToast).toHaveBeenCalledWith(i18n.t('login.sessionExpired'));
  await hook.unmount();
});
it.each(['null', 'throw'])('failed login recovery (%s) signs out via native logout', async (failure) => {
  if (failure === 'null') mockSession.refresh.mockResolvedValue(null);
  else mockSession.refresh.mockRejectedValue(new Error('offline'));
  const { hook, options } = await setup();
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/login' }); });
  expect(mockSession.logout).toHaveBeenCalledTimes(1);
  expect(mockToast).toHaveBeenCalledTimes(1);
  expect(options.reload).not.toHaveBeenCalled();
  await hook.unmount();
});
it('does not log out again when refresh already ended the native session', async () => {
  mockSession.refresh.mockImplementation(async () => { mockSession.status = 'guest'; return null; });
  const { hook } = await setup();
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/login' }); });
  expect(mockSession.logout).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
  await hook.unmount();
});
it('closes after unanswered Back but cancels the timeout on nav or load start', async () => {
  const { hook, options, send } = await setup();
  jest.useFakeTimers();
  await act(() => hook.result.current.back());
  expect(send).toHaveBeenCalledWith({ type: 'host/back' });
  await act(() => { jest.advanceTimersByTime(1499); });
  expect(options.close).not.toHaveBeenCalled();
  await act(() => { jest.advanceTimersByTime(1); });
  expect(options.close).toHaveBeenCalledTimes(1);
  await act(() => { hook.result.current.back(); hook.result.current.onMessage({ type: 'nav', path: '/vendor/products#back' }); jest.advanceTimersByTime(1500); });
  expect(options.close).toHaveBeenCalledTimes(1);
  await act(() => { hook.result.current.back(); hook.result.current.onLoadStart(); jest.advanceTimersByTime(1500); });
  expect(options.close).toHaveBeenCalledTimes(1);
  await act(() => hook.result.current.back());
  await hook.unmount();
  jest.advanceTimersByTime(1500);
  expect(options.close).toHaveBeenCalledTimes(1);
});
it('home overview Back: a nav to the embed own path (query included) within the timer keeps the screen; no nav closes it', async () => {
  const send = jest.fn();
  const options = { reload: jest.fn(), close: jest.fn(), fail: jest.fn() };
  const hook = await renderHook(() => usePanelBridge('/embed/home/h1', send, options));
  jest.useFakeTimers();
  // The page went one stage up and answers with its own path: no close, whatever the delay below the timer.
  await act(() => { hook.result.current.back(); });
  expect(send).toHaveBeenLastCalledWith({ type: 'host/back' });
  await act(() => { jest.advanceTimersByTime(300); hook.result.current.onMessage({ type: 'nav', path: '/embed/home/h1?v=2026-11-09T10%3A00%3A00Z' }); jest.advanceTimersByTime(5_000); });
  expect(options.close).not.toHaveBeenCalled();
  // The next Back is a new timer: the page at the top stage answers `nav /` and the host closes at once.
  await act(() => { hook.result.current.back(); });
  await act(() => { hook.result.current.onMessage({ type: 'nav', path: '/' }); });
  expect(options.close).toHaveBeenCalledTimes(1);
  // A page that does not answer at all is closed after 1.5 s.
  await act(() => { hook.result.current.back(); jest.advanceTimersByTime(1_500); });
  expect(options.close).toHaveBeenCalledTimes(2);
  await hook.unmount();
});
it('locale changes preserve an in-flight refresh and deliver the new locale separately', async () => {
  let resolve!: (token: string) => void;
  mockSession.refresh.mockImplementation(() => new Promise<string>((done) => { resolve = done; }));
  const { hook, send } = await setup();
  await act(() => hook.result.current.onMessage({ type: 'auth/refresh', requestId: 'pending' }));
  await act(async () => { await i18n.changeLanguage('tr'); });
  expect(send).toHaveBeenCalledWith({ type: 'locale', lng: 'tr' });
  await act(async () => { resolve('after-language-change'); });
  expect(mockSession.refresh).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ type: 'auth/token', accessToken: 'after-language-change' });
  await hook.unmount();
});

it('passes the homeRoom/selected action to homeRoomSelected; a message without action means menu', async () => {
  const send = jest.fn();
  const homeRoomSelected = jest.fn();
  const hook = await renderHook(() => usePanelBridge('/embed/home/h1', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn(), homeRoomSelected }));
  await act(async () => { hook.result.current.onMessage({ type: 'homeRoom/selected', spaceId: 's1', action: 'design' }); });
  expect(homeRoomSelected).toHaveBeenLastCalledWith('s1', 'design');
  await act(async () => { hook.result.current.onMessage({ type: 'homeRoom/selected', spaceId: 's2', action: 'menu' }); });
  expect(homeRoomSelected).toHaveBeenLastCalledWith('s2', 'menu');
  await act(async () => { hook.result.current.onMessage({ type: 'homeRoom/selected', spaceId: 's3' }); });
  expect(homeRoomSelected).toHaveBeenLastCalledWith('s3', 'menu');
  await hook.unmount();
});
it('passes homeRoom/cleared to homeRoomCleared and ignores it when unset', async () => {
  const send = jest.fn();
  const homeRoomCleared = jest.fn();
  const hook = await renderHook(() => usePanelBridge('/embed/home/h1', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn(), homeRoomCleared }));
  await act(async () => { hook.result.current.onMessage({ type: 'homeRoom/cleared' }); });
  expect(homeRoomCleared).toHaveBeenCalledTimes(1);
  await hook.unmount();
  const bare = await renderHook(() => usePanelBridge('/embed/home/h1', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn() }));
  await act(async () => { bare.result.current.onMessage({ type: 'homeRoom/cleared' }); });
  await bare.unmount();
});
it('passes buildingUnit/open to buildingUnitOpen once per message, ignores it when unset and ignores a malformed one (R3-8)', async () => {
  const send = jest.fn();
  const buildingUnitOpen = jest.fn();
  const hook = await renderHook(() => usePanelBridge('/embed/building/b1', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn(), buildingUnitOpen }));
  await act(async () => { hook.result.current.onMessage({ type: 'buildingUnit/open', homeId: 'h-1' }); });
  expect(buildingUnitOpen).toHaveBeenCalledTimes(1);
  expect(buildingUnitOpen).toHaveBeenCalledWith('h-1');
  for (const bad of [{ type: 'buildingUnit/open', homeId: 'a/b' }, { type: 'buildingUnit/open', homeId: '' }, { type: 'buildingUnit/open' }, { type: 'buildingUnit/open', homeId: 5 }, '{"type":"buildingUnit/open"', 'buildingUnit/open']) {
    await act(async () => { hook.result.current.onMessage(bad); });
  }
  expect(buildingUnitOpen).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled(); // the bridge only reports; the screen decides what to open
  await hook.unmount();
  const bare = await renderHook(() => usePanelBridge('/embed/building/b1', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn() }));
  await act(async () => { bare.result.current.onMessage({ type: 'buildingUnit/open', homeId: 'h-1' }); });
  await bare.unmount();
});
it('reports homeStair/draftApplied to onDraftApplied and ignores it when unset', async () => {
  const send = jest.fn();
  const onDraftApplied = jest.fn();
  const hook = await renderHook(() => usePanelBridge('/vendor', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn(), onDraftApplied }));
  await act(async () => { hook.result.current.onMessage({ type: 'homeStair/draftApplied', rev: 4 }); });
  expect(onDraftApplied).toHaveBeenCalledWith(4);
  await hook.unmount();
  const plain = await setup();
  await act(async () => { plain.hook.result.current.onMessage({ type: 'homeStair/draftApplied', rev: 5 }); });
  expect(plain.options.fail).not.toHaveBeenCalled();
  await plain.hook.unmount();
});

it('reports homeStair/camera to onCameraAzimuth, ignores a bad azimuth and works when unset', async () => {
  const send = jest.fn();
  const onCameraAzimuth = jest.fn();
  const hook = await renderHook(() => usePanelBridge('/vendor', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn(), onCameraAzimuth }));
  await act(async () => { hook.result.current.onMessage({ type: 'homeStair/camera', azimuth: -2.356 }); });
  expect(onCameraAzimuth).toHaveBeenCalledWith(-2.356);
  await act(async () => { hook.result.current.onMessage({ type: 'homeStair/camera', azimuth: 'x' }); });
  expect(onCameraAzimuth).toHaveBeenCalledTimes(1);
  await hook.unmount();
  const plain = await setup();
  await act(async () => { plain.hook.result.current.onMessage({ type: 'homeStair/camera', azimuth: 1 }); });
  expect(plain.options.fail).not.toHaveBeenCalled();
  await plain.hook.unmount();
});

it('reports homeStair/drag to onStairDrag with the point and phase, ignores bad shapes and works when unset', async () => {
  const send = jest.fn();
  const onStairDrag = jest.fn();
  const hook = await renderHook(() => usePanelBridge('/vendor', send, { reload: jest.fn(), close: jest.fn(), fail: jest.fn(), onStairDrag }));
  for (const phase of ['start', 'move', 'end', 'cancel'] as const) await act(async () => { hook.result.current.onMessage({ type: 'homeStair/drag', phase, point: [1.25, -3] }); });
  expect(onStairDrag.mock.calls).toEqual([[[1.25, -3], 'start'], [[1.25, -3], 'move'], [[1.25, -3], 'end'], [[1.25, -3], 'cancel']]);
  await act(async () => { hook.result.current.onMessage({ type: 'homeStair/drag', phase: 'drop', point: [1, 2] }); });
  await act(async () => { hook.result.current.onMessage({ type: 'homeStair/drag', phase: 'move', point: [1] }); });
  expect(onStairDrag).toHaveBeenCalledTimes(4);
  await hook.unmount();
  const plain = await setup();
  await act(async () => { plain.hook.result.current.onMessage({ type: 'homeStair/drag', phase: 'move', point: [1, 2] }); });
  expect(plain.options.fail).not.toHaveBeenCalled();
  await plain.hook.unmount();
});
it('ignores an oversize page message (string or object) without acting on it', async () => {
  const { hook, options, send } = await setup();
  const pad = 'x'.repeat(33 * 1024);
  await act(async () => { hook.result.current.onMessage(JSON.stringify({ type: 'nav', path: '/', state: { pad } })); });
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/', state: { pad } }); });
  await act(async () => { hook.result.current.onMessage(JSON.stringify({ type: 'error', message: 'e'.repeat(2001) })); });
  expect(options.close).not.toHaveBeenCalled();
  expect(options.fail).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  await act(async () => { hook.result.current.onMessage({ type: 'error', message: 'page failed' }); });
  expect(options.fail).toHaveBeenCalledTimes(1);
  await hook.unmount();
});
it('reports in-panel nav paths and hands scan requests to onScanProduct on the vendor panel only', async () => {
  const id = '0f8c3a52-1b2d-4c3e-9f00-a1b2c3d4e5f6';
  const onPanelPath = jest.fn();
  const onScanProduct = jest.fn();
  const options = { reload: jest.fn(), close: jest.fn(), fail: jest.fn(), onPanelPath, onScanProduct };
  const hook = await renderHook(() => usePanelBridge('/vendor', jest.fn(), options));
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: `/vendor/products/${id}` }); });
  expect(onPanelPath).toHaveBeenLastCalledWith(`/vendor/products/${id}`);
  await act(async () => { hook.result.current.onMessage({ type: 'nav', path: '/' }); });
  expect(onPanelPath).toHaveBeenCalledTimes(1);
  await act(async () => { hook.result.current.onMessage({ type: 'scan', productId: id }); });
  expect(onScanProduct).toHaveBeenCalledWith(id);
  await act(async () => { hook.result.current.onMessage({ type: 'scan', productId: 'new' }); });
  expect(onScanProduct).toHaveBeenCalledTimes(1);
  await hook.unmount();
  const admin = await renderHook(() => usePanelBridge('/admin', jest.fn(), options));
  await act(async () => { admin.result.current.onMessage({ type: 'scan', productId: id }); });
  expect(onScanProduct).toHaveBeenCalledTimes(1);
  await admin.unmount();
});
