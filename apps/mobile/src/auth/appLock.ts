import { Platform } from 'react-native';
import { create } from 'zustand';
import { isDeviceBound } from './deviceKey';
import type * as LocalAuthenticationTypes from 'expo-local-authentication';
import type { Principal } from './session';

/**
 * M5 (docs/architecture/mobile-admin-vendor-access.md O9): Face ID, fingerprint or the phone's passcode before an admin or vendor
 * account is shown again: when the app was in the background for LOCK_AFTER_MS or more, and when it starts with a stored session.
 * A fresh sign-in is not locked (the password was just typed).
 *
 * Active only while the session is bound to a device key, i.e. while the server's DEVICE_BINDING is not off: switching the flag
 * on turns the lock on with it, and `off` leaves the app as it was. Not on the web, and not on a phone without any passcode (there
 * is nothing to ask for; the founder's guidance asks admins to set one). Customers are never locked.
 */
export const LOCK_AFTER_MS = 3 * 60_000;

interface LockState {
  locked: boolean;
  /** A prompt is open (no second one on top). */
  prompting: boolean;
  /** The last prompt was cancelled or failed: the lock screen offers a retry. */
  failed: boolean;
}

export const useAppLock = create<LockState>(() => ({ locked: false, prompting: false, failed: false }));

let backgroundAt: number | null = null;
let now: () => number = Date.now;

/** Tests move the clock. */
export function setLockClockForTests(clock: () => number) {
  now = clock;
  backgroundAt = null;
  useAppLock.setState({ locked: false, prompting: false, failed: false });
}

export function lockApplies(role: Principal['role'] | undefined): boolean {
  if (Platform.OS === 'web') return false;
  if (role !== 'ADMIN' && role !== 'VENDOR_USER') return false;
  return isDeviceBound();
}

type LocalAuthenticationModule = typeof LocalAuthenticationTypes;

/**
 * Loaded on first use, never at start: a build made before this package was added has no native side, and importing it there
 * would throw at launch. Without it there is no lock (the build cannot bind a key either).
 */
let loadedModule: LocalAuthenticationModule | null | undefined;
async function localAuthentication(): Promise<LocalAuthenticationModule | null> {
  if (loadedModule !== undefined) return loadedModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loadedModule = require('expo-local-authentication') as LocalAuthenticationModule;
  } catch {
    loadedModule = null;
  }
  return loadedModule;
}

/** Can this phone ask for anything at all (biometrics or at least a passcode)? */
async function canAsk(): Promise<boolean> {
  try {
    const auth = await localAuthentication();
    if (!auth) return false;
    return (await auth.getEnrolledLevelAsync()) !== auth.SecurityLevel.NONE;
  } catch {
    return false;
  }
}

/** Locks when the account is one that locks and the phone can ask. */
export async function lockNow(role: Principal['role'] | undefined): Promise<void> {
  if (!lockApplies(role)) return;
  if (!(await canAsk())) return;
  useAppLock.setState({ locked: true, failed: false });
}

/** AppState changes: remember when the app went to the background; lock on return after LOCK_AFTER_MS. */
export async function onAppStateForLock(state: string, role: Principal['role'] | undefined): Promise<void> {
  if (state === 'background') {
    backgroundAt ??= now();
    return;
  }
  if (state !== 'active') return;
  const since = backgroundAt;
  backgroundAt = null;
  if (since !== null && now() - since >= LOCK_AFTER_MS) await lockNow(role);
}

/** The prompt itself; resolves true when unlocked. The passcode is allowed as a fallback. */
export async function unlock(prompt: { promptMessage: string; cancelLabel: string }): Promise<boolean> {
  if (useAppLock.getState().prompting) return false;
  useAppLock.setState({ prompting: true });
  try {
    const auth = await localAuthentication();
    if (!auth) {
      useAppLock.setState({ locked: false, prompting: false, failed: false });
      return true;
    }
    const result = await auth.authenticateAsync({ ...prompt, disableDeviceFallback: false });
    useAppLock.setState(result.success ? { locked: false, prompting: false, failed: false } : { prompting: false, failed: true });
    return result.success;
  } catch {
    useAppLock.setState({ prompting: false, failed: true });
    return false;
  }
}

/** Sign-out or another account: no lock left behind. */
export function clearLock() {
  backgroundAt = null;
  useAppLock.setState({ locked: false, prompting: false, failed: false });
}
