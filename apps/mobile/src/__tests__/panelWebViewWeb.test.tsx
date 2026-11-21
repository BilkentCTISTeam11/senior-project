/** The Expo-web host (PanelWebView.web.tsx) passes every page callback to the shared bridge, like the native host. */
import { act, render } from '@testing-library/react-native';
import type { Ref } from 'react';
import { PanelWebView } from '../panel/PanelWebView.web';
import type { PanelHandle } from '../panel/handle';

interface BridgeOptions {
  reload: () => void; close: () => void; fail: () => void; homeRoomSelected?: (spaceId: string, action: 'design' | 'menu') => void; homeRoomCleared?: () => void; buildingUnitOpen?: (homeId: string) => void; onDraftApplied?: (rev: number) => void;
  onCameraAzimuth?: (azimuth: number) => void; onStairDrag?: (point: [number, number], phase: 'start' | 'move' | 'end' | 'cancel') => void;
}
let mockPrefix: string | null = null;
let mockOptions: BridgeOptions | null = null;
let mockReady = false;
jest.mock('../panel/usePanelBridge', () => ({
  usePanelBridge: (prefix: string, _send: unknown, options: BridgeOptions) => {
    mockPrefix = prefix; mockOptions = options;
    return { ready: mockReady, resetReady: jest.fn(), onMessage: jest.fn(), back: jest.fn(), onLoadStart: jest.fn() };
  },
}));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({}) } }));
beforeEach(() => { mockPrefix = null; mockOptions = null; mockReady = false; });
const add = jest.fn(); const remove = jest.fn();
beforeAll(() => { Object.assign(globalThis, { window: Object.assign(globalThis.window ?? {}, { addEventListener: add, removeEventListener: remove }) }); });

it('wires homeRoomSelected, onDraftApplied, onCameraAzimuth and onStairDrag into the bridge for the home prefix', async () => {
  const onHomeRoomSelected = jest.fn(); const onHomeRoomCleared = jest.fn(); const onDraftApplied = jest.fn(); const onCameraAzimuth = jest.fn(); const onStairDrag = jest.fn();
  const screen = await render(<PanelWebView prefix="/embed/home/h1" path="/embed/home/h1" title="Home" close={jest.fn()} bare
    onHomeRoomSelected={onHomeRoomSelected} onHomeRoomCleared={onHomeRoomCleared} onDraftApplied={onDraftApplied} onCameraAzimuth={onCameraAzimuth} onStairDrag={onStairDrag} />);
  expect(mockPrefix).toBe('/embed/home/h1');
  mockOptions!.homeRoomSelected?.('s1', 'design');
  mockOptions!.homeRoomCleared?.();
  mockOptions!.onDraftApplied?.(3);
  mockOptions!.onCameraAzimuth?.(-1.5);
  mockOptions!.onStairDrag?.([1, 2], 'move');
  expect(onHomeRoomSelected).toHaveBeenCalledWith('s1', 'design');
  expect(onHomeRoomCleared).toHaveBeenCalledTimes(1);
  expect(onDraftApplied).toHaveBeenCalledWith(3);
  expect(onCameraAzimuth).toHaveBeenCalledWith(-1.5);
  expect(onStairDrag).toHaveBeenCalledWith([1, 2], 'move');
  await screen.unmount();
});

it('wires buildingUnitOpen into the bridge for the building prefix (R3-8)', async () => {
  const onBuildingUnitOpen = jest.fn();
  const screen = await render(<PanelWebView prefix="/embed/building/b1" path="/embed/building/b1" title="B" close={jest.fn()} bare onBuildingUnitOpen={onBuildingUnitOpen} />);
  expect(mockPrefix).toBe('/embed/building/b1');
  mockOptions!.buildingUnitOpen?.('h-1');
  expect(onBuildingUnitOpen).toHaveBeenCalledWith('h-1');
  await screen.unmount();
});

it('reports ready and not-ready like the native host', async () => {
  const onReady = jest.fn(); const onNotReady = jest.fn();
  const handle: Ref<PanelHandle> = { current: null };
  const screen = await render(<PanelWebView prefix="/vendor" path="/vendor" title="V" close={jest.fn()} bare onReady={onReady} onNotReady={onNotReady} handleRef={handle} />);
  expect(onNotReady).toHaveBeenCalled();
  expect(onReady).not.toHaveBeenCalled();
  mockReady = true;
  await act(async () => { screen.rerender(<PanelWebView prefix="/vendor" path="/vendor" title="V" close={jest.fn()} bare onReady={onReady} onNotReady={onNotReady} handleRef={handle} />); });
  expect(onReady).toHaveBeenCalledTimes(1);
  expect(handle.current?.sendToPage).toBeInstanceOf(Function);
  await screen.unmount();
});
