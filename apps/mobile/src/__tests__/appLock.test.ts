import * as LocalAuthentication from 'expo-local-authentication';
import { LOCK_AFTER_MS, lockApplies, lockNow, onAppStateForLock, setLockClockForTests, unlock, useAppLock } from '../auth/appLock';
import { isDeviceBound } from '../auth/deviceKey';

// M5 (docs/architecture/mobile-admin-vendor-access.md O9): the admin and vendor lock.
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  getEnrolledLevelAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));
jest.mock('../auth/deviceKey', () => ({ isDeviceBound: jest.fn() }));

const auth = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>;
const bound = isDeviceBound as jest.MockedFunction<typeof isDeviceBound>;
let clock = 1_000_000;
const prompt = { promptMessage: 'Unlock', cancelLabel: 'Cancel' };

beforeEach(() => {
  jest.clearAllMocks();
  clock = 1_000_000;
  setLockClockForTests(() => clock);
  bound.mockReturnValue(true);
  auth.getEnrolledLevelAsync.mockResolvedValue(LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG);
});

it('applies to admins and vendors only, and only while the session is bound (DEVICE_BINDING on)', () => {
  expect(lockApplies('ADMIN')).toBe(true);
  expect(lockApplies('VENDOR_USER')).toBe(true);
  expect(lockApplies('END_USER')).toBe(false);
  expect(lockApplies(undefined)).toBe(false);
  bound.mockReturnValue(false);
  expect(lockApplies('ADMIN')).toBe(false);
});

it('locks after LOCK_AFTER_MS in the background, not after a short switch', async () => {
  await onAppStateForLock('background', 'ADMIN');
  clock += LOCK_AFTER_MS - 1000;
  await onAppStateForLock('active', 'ADMIN');
  expect(useAppLock.getState().locked).toBe(false);

  await onAppStateForLock('background', 'ADMIN');
  await onAppStateForLock('inactive', 'ADMIN');
  clock += LOCK_AFTER_MS;
  await onAppStateForLock('active', 'ADMIN');
  expect(useAppLock.getState().locked).toBe(true);
});

it('never locks a customer, and not on a phone with no passcode at all', async () => {
  await lockNow('END_USER');
  expect(useAppLock.getState().locked).toBe(false);
  auth.getEnrolledLevelAsync.mockResolvedValue(LocalAuthentication.SecurityLevel.NONE);
  await lockNow('VENDOR_USER');
  expect(useAppLock.getState().locked).toBe(false);
});

it('a passcode-only phone is locked too (the passcode is the fallback)', async () => {
  auth.getEnrolledLevelAsync.mockResolvedValue(LocalAuthentication.SecurityLevel.SECRET);
  await lockNow('ADMIN');
  expect(useAppLock.getState().locked).toBe(true);
});

it('unlocks on success; a cancel keeps the lock and offers a retry', async () => {
  await lockNow('ADMIN');
  auth.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
  expect(await unlock(prompt)).toBe(false);
  expect(useAppLock.getState()).toMatchObject({ locked: true, failed: true, prompting: false });
  expect(auth.authenticateAsync).toHaveBeenCalledWith({ ...prompt, disableDeviceFallback: false });
  auth.authenticateAsync.mockResolvedValueOnce({ success: true });
  expect(await unlock(prompt)).toBe(true);
  expect(useAppLock.getState()).toMatchObject({ locked: false, failed: false });
});
