import type * as ReactModule from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { AppState, Text } from 'react-native';
import { evidenceResult, flushEvidence } from '../objectCapture/evidenceUpload';
import { useEvidenceOutbox } from '../objectCapture/useEvidenceOutbox';

// OC-06 06c-2: waiting frames are sent while a screen is focused and again whenever the app returns to the foreground.
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void)) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback]),
}));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}), evidenceResult: jest.fn(() => null) }));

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
