import { act, fireEvent, render } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { DetectorConsentCard } from '../capture/DetectorConsentCard';
import { DetectorConsentSettings } from '../capture/DetectorConsentSettings';
import { DetectorConsentSweep } from '../capture/DetectorConsentSweep';
import { ScanNotice } from '../capture/ScanNotice';
import { LegalText } from '../capture/LegalText';
import { purgeLocalForWithdrawal } from '../capture/detectorConsentPurge';
import i18n from '../i18n';
import { cancelTrackedTimers, trackedTimerCount } from '../ui/pendingTimers';
import { focusAccessibility } from '../ui/announce';

jest.mock('../api/client', () => ({ useMe: jest.fn(() => ({ data: undefined })), client: { POST: jest.fn() } }));
jest.mock('../capture/detectorConsentPurge', () => ({
  purgeLocalForWithdrawal: jest.fn(),
  sweepDetectorData: jest.fn().mockResolvedValue(undefined),
  purgeCropsWithoutConsent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../capture/detectorModel', () => ({ syncDetectorModel: jest.fn() }));

const POST = client.POST as unknown as jest.Mock;
const requirements = { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const row = (type: string) => ({ type, grantedAt: '2026-11-10T10:00:00Z', withdrawnAt: null, textVersion: 1 });
const me = { features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consents: [row('DETECTOR')], consentRequirements: requirements };
const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true, status: 202 } });

const originalOS = Platform.OS;
// RNTL's render/unmount schedule a few fake timers of their own (3 per call, whatever is rendered). Measure them with a bare <View/>
// under the same conditions, so what is left above that is a timer the component under test started.
let harness = 0;
const harnessTimers = async () => {
  jest.clearAllTimers();
  const bare = await render(<View />);
  await act(async () => { jest.advanceTimersByTime(10); });
  await bare.unmount();
  const count = jest.getTimerCount();
  jest.clearAllTimers();
  return count;
};
beforeEach(async () => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  await i18n.changeLanguage('en');
  queryClient.setQueryData(['me'], me);
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'c@test.local' } });
  (purgeLocalForWithdrawal as jest.Mock).mockResolvedValue(true);
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
  harness = await harnessTimers();
});
afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  jest.useRealTimers();
});

describe('the consent components leave no timer behind', () => {
  it.each([
    ['DetectorConsentCard', () => <DetectorConsentCard type="DETECTOR" me={me as never} focusOnMount onDismiss={() => {}} />],
    ['DetectorConsentSettings', () => <DetectorConsentSettings me={me as never} />],
    ['ScanNotice', () => <ScanNotice visible photos onContinue={() => {}} onCancel={() => {}} />],
    ['DetectorConsentSweep', () => <DetectorConsentSweep />],
    ['LegalText', () => <LegalText markdown={'# Title\n\n- item'} language="tr" />],
  ])('%s: mount and unmount leave no pending timer', async (_name, element) => {
    const screen = await render(element());
    await act(async () => { jest.advanceTimersByTime(10); });
    await screen.unmount();
    expect(jest.getTimerCount()).toBeLessThanOrEqual(harness);
    expect(trackedTimerCount()).toBe(0);
  });

  describe('the Settings result announcement (700 ms after the withdrawal dialog closes)', () => {
    const withdraw = async () => {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
      const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
      POST.mockReturnValue(ok({ purge: 'done' }));
      const screen = await render(<DetectorConsentSettings me={me as never} />);
      await fireEvent.press(screen.getByLabelText(/Object recognition\./));
      await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
      await act(async () => { await jest.advanceTimersByTimeAsync(10); });
      expect(screen.getByTestId('consent-withdraw-result')).toBeTruthy();
      return { screen, speak };
    };
    it('fires while the screen is mounted', async () => {
      const { speak } = await withdraw();
      expect(speak).not.toHaveBeenCalled();
      await act(async () => { await jest.advanceTimersByTimeAsync(700); });
      expect(speak).toHaveBeenCalledTimes(1);
    });
    it('is cleared when the screen unmounts before it fires', async () => {
      const { screen, speak } = await withdraw();
      await screen.unmount();
      expect(jest.getTimerCount()).toBeLessThanOrEqual(harness);
      await act(async () => { jest.runAllTimers(); });
      expect(speak).not.toHaveBeenCalled();
    });
  });

  it('a spoken "saved" confirmation survives its card (by design) but is tracked and cancellable', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
    POST.mockReturnValue(ok({ type: 'DETECTOR', textVersion: 1, grantedAt: '2026-11-14T10:00:00Z', created: true }));
    const screen = await render(<DetectorConsentCard testID="card" type="DETECTOR" me={{ ...me, consents: [] } as never} onDismiss={() => {}} />);
    await fireEvent.press(screen.getByTestId('card-allow'));
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    await screen.unmount();
    expect(trackedTimerCount()).toBe(1);
    cancelTrackedTimers();
    expect(trackedTimerCount()).toBe(0);
    expect(jest.getTimerCount()).toBeLessThanOrEqual(harness);
    await act(async () => { jest.runAllTimers(); });
    expect(speak).not.toHaveBeenCalled();
  });
});

describe('focusAccessibility', () => {
  it('never throws when the native helpers are missing or fail', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => { throw new Error('native gone'); });
    expect(() => focusAccessibility({})).not.toThrow();
    expect(() => focusAccessibility(null)).not.toThrow();
  });
});
