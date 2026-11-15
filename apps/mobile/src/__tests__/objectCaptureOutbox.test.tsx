import type * as ReactModule from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { AppState, Text } from 'react-native';
import { evidenceResult, flushEvidence } from '../objectCapture/evidenceUpload';
import { useEvidenceHousekeeping } from '../objectCapture/useEvidenceHousekeeping';
import { useEvidenceOutbox } from '../objectCapture/useEvidenceOutbox';

// OC-06 06c-2: waiting frames are sent while a screen is focused and again whenever the app returns to the foreground.
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void)) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback]),
}));
let mockUser: { status: string; principal: { id: string } | null } = { status: 'authenticated', principal: { id: 'user-a' } };
jest.mock('../auth/session', () => ({ useSession: (selector: (state: typeof mockUser) => unknown) => selector(mockUser) }));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}), evidenceResult: jest.fn(() => null) }));
// The kept leave-check answers follow the same runs; their own suite is objectCaptureLeaveAdvice.
jest.mock('../objectCapture/leaveCheck.api', () => ({ forgetLeaveChecks: jest.fn() }));
jest.mock('../objectCapture/leaveAdvice', () => ({ pruneLeaveAdvice: jest.fn(async () => {}) }));

beforeEach(() => { jest.clearAllMocks(); mockUser = { status: 'authenticated', principal: { id: 'user-a' } }; });

function Probe({ assetId }: { assetId?: string }) {
  return <Text testID="result">{useEvidenceOutbox(assetId) ?? 'none'}</Text>;
}

it('flushes on focus and on every return to the foreground, and reports the asset’s result', async () => {
  let listener: ((state: string) => void) | undefined;
  const remove = jest.fn();
  const subscribe = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_event: string, handler: (state: string) => void) => {
    listener = handler; return { remove };
  }) as never);
  const screen = await render(<Probe assetId="asset" />);
  await waitFor(() => expect(flushEvidence).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId('result').props.children).toBe('none');

  await act(async () => { listener?.('background'); });
  expect(flushEvidence).toHaveBeenCalledTimes(1);
  jest.mocked(evidenceResult).mockReturnValue('failed');
  await act(async () => { listener?.('active'); });
  expect(flushEvidence).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(screen.getByTestId('result').props.children).toBe('failed'));
  expect(evidenceResult).toHaveBeenCalledWith('asset');

  await screen.unmount();
  expect(remove).toHaveBeenCalled();
  subscribe.mockRestore();
});

// OC-06 retention from the app's root: other users' frames, the seven-day limit and the 14-day prune do not wait for a
// vendor to open the scan or the status screen.
function Root() { useEvidenceHousekeeping(); return null; }

it('runs the outbox for whoever signs in, on every change of user and on every return to the foreground', async () => {
  let listener: ((state: string) => void) | undefined;
  const remove = jest.fn(() => { listener = undefined; });
  const subscribe = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_event: string, handler: (state: string) => void) => {
    listener = handler; return { remove };
  }) as never);
  mockUser = { status: 'anonymous', principal: null };
  const screen = await render(<Root />);
  expect(flushEvidence).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();

  mockUser = { status: 'authenticated', principal: { id: 'user-a' } };
  await screen.rerender(<Root />);
  expect(flushEvidence).toHaveBeenCalledTimes(1);
  await act(async () => { listener?.('inactive'); listener?.('active'); });
  expect(flushEvidence).toHaveBeenCalledTimes(2);

  // Another user signs in on the same phone: the outbox runs again and finds the first user's frames.
  mockUser = { status: 'authenticated', principal: { id: 'user-b' } };
  await screen.rerender(<Root />);
  expect(flushEvidence).toHaveBeenCalledTimes(3);
  expect(remove).toHaveBeenCalledTimes(1);

  mockUser = { status: 'anonymous', principal: null };
  await screen.rerender(<Root />);
  await act(async () => { listener?.('active'); });
  expect(flushEvidence).toHaveBeenCalledTimes(3);
  expect(remove).toHaveBeenCalledTimes(2);
  subscribe.mockRestore();
});
