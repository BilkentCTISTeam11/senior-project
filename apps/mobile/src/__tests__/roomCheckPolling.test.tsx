import { act, cleanup, renderHook } from '@testing-library/react-native';
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCaptureRoom } from '../rooms/useCaptureRoom';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useIsFocused } from 'expo-router';
import { room } from '../test-utils/roomCheckFixtures';

let mockFocus: () => void;
let mockAutoFocus = true;
jest.mock('../capabilities', () => ({}));
jest.mock('../api/client', () => ({ client: { GET: jest.fn() } }));
jest.mock('expo-router', () => ({ useIsFocused: jest.fn(() => true), useFocusEffect: (callback: () => void) => {
  mockFocus = callback;
  jest.requireActual('react').useEffect(() => { if (mockAutoFocus) callback(); }, [callback]);
} }));
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
let status: 'PENDING' | 'VALIDATED';
beforeAll(() => {
  jest.useFakeTimers();
  // Native AppState is null in Jest; drive foreground/background explicitly.
  focusManager.setEventListener(() => () => {});
});
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  jest.clearAllMocks(); queryClient.clear(); mockAutoFocus = true;
  queryClient.setDefaultOptions({ queries: { retry: false } }); focusManager.setFocused(true);
  jest.mocked(useIsFocused).mockReturnValue(true);
  status = 'PENDING';
  jest.mocked(client.GET).mockImplementation(async () => ({ data: room([], status), response: new Response(null, { status: 200 }) }) as never);
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.clearAllTimers(); focusManager.setFocused(undefined); });
async function advance(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await act(async () => { await jest.advanceTimersByTimeAsync(Math.min(1000, ms - elapsed)); });
  }
}

test('polls every 3s only while pending, stops at 30s, Retry restarts the window', async () => {
  const hook = await renderHook(() => useCaptureRoom('room', true), { wrapper });
  await advance(1);
  expect(hook.result.current.room.data?.captureStatus).toBe('PENDING');
  expect(client.GET).toHaveBeenCalledTimes(1);
  await advance(2999); expect(client.GET).toHaveBeenCalledTimes(2);
  await advance(27_001);
  expect(hook.result.current.timedOut).toBe(true);
  const count = jest.mocked(client.GET).mock.calls.length;
  await advance(60_000); expect(client.GET).toHaveBeenCalledTimes(count);
  await act(async () => hook.result.current.retry());
  await advance(1); expect(hook.result.current.timedOut).toBe(false);
  expect(client.GET).toHaveBeenCalledTimes(count + 1);
  await advance(3000); expect(client.GET).toHaveBeenCalledTimes(count + 2);
});

test('focus refetches; a pending report after an editor return restarts polling, and validated stops it', async () => {
  status = 'VALIDATED';
  const hook = await renderHook(() => useCaptureRoom('room', true), { wrapper });
  await advance(1); await advance(40_000);
  expect(client.GET).toHaveBeenCalledTimes(1);
  status = 'PENDING';
  await act(async () => mockFocus()); await advance(1);
  expect(hook.result.current.room.data?.captureStatus).toBe('PENDING');
  const count = jest.mocked(client.GET).mock.calls.length;
  await advance(3001); expect(client.GET).toHaveBeenCalledTimes(count + 1);
  status = 'VALIDATED'; await advance(3000);
  expect(hook.result.current.room.data?.captureStatus).toBe('VALIDATED');
  const stopped = jest.mocked(client.GET).mock.calls.length;
  await advance(40_000); expect(client.GET).toHaveBeenCalledTimes(stopped);
});

test('focus restarts a timed out pending window; background intervals do not fetch', async () => {
  const hook = await renderHook(() => useCaptureRoom('room', true), { wrapper });
  await advance(1); await advance(30_001); expect(hook.result.current.timedOut).toBe(true);
  await act(async () => mockFocus()); await advance(1);
  expect(hook.result.current.timedOut).toBe(false);
  focusManager.setFocused(false);
  const count = jest.mocked(client.GET).mock.calls.length;
  await advance(6000); expect(client.GET).toHaveBeenCalledTimes(count);
  focusManager.setFocused(true);
});


test('mount does one GET, editor blur stops polling while the app stays active, and return resumes it', async () => {
  const hook = await renderHook(() => useCaptureRoom('room', true), { wrapper });
  await advance(1);
  expect(client.GET).toHaveBeenCalledTimes(1);
  jest.mocked(useIsFocused).mockReturnValue(false);
  await hook.rerender(undefined);
  expect(focusManager.isFocused()).toBe(true);
  await advance(6000);
  expect(client.GET).toHaveBeenCalledTimes(1);
  jest.mocked(useIsFocused).mockReturnValue(true);
  await hook.rerender(undefined);
  await act(async () => mockFocus());
  await advance(1);
  expect(client.GET).toHaveBeenCalledTimes(2);
  await advance(3000);
  expect(client.GET).toHaveBeenCalledTimes(3);
});


test('first focus after the initial query completes skips a duplicate GET; later focus refreshes', async () => {
  mockAutoFocus = false;
  await renderHook(() => useCaptureRoom('room', true), { wrapper });
  await advance(1);
  expect(client.GET).toHaveBeenCalledTimes(1);
  await act(async () => mockFocus());
  await advance(1);
  expect(client.GET).toHaveBeenCalledTimes(1);
  await act(async () => mockFocus());
  await advance(1);
  expect(client.GET).toHaveBeenCalledTimes(2);
});
