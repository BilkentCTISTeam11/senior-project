import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { API_URL } from '../config';
import { fetchWithoutNativeCacheBuster } from '../api/nativeFetch';

/**
 * M5 (docs/architecture/mobile-admin-vendor-access.md O3): the session's device key.
 *
 * Right after a sign-in the phone creates a key in its secure hardware (modules/capabilities: DeviceKey.swift, DeviceKey.kt) and
 * registers the public half for the session (`POST /auth/device`). From then on every refresh carries the key's signature over the
 * refresh token. The server decides what a missing signature means (DEVICE_BINDING off, log or enforce); when it answers 404 the
 * feature is off and the key is deleted again.
 *
 * The strings below must match apps/api/src/auth/device/device-signature.ts.
 */
export const BIND_TAG = 'renoda-device-bind-v1';
export const REFRESH_TAG = 'renoda-device-refresh-v1';
export const bindMessage = (sessionId: string, publicKey: string) => `${BIND_TAG}\n${sessionId}\n${publicKey}`;
export const refreshMessage = (refreshToken: string) => `${REFRESH_TAG}\n${refreshToken}`;

type NativeResult = { ok: true; publicKey?: string; hardwareBacked?: boolean; signature?: string } | { ok: false; code: 'NO_KEY' | 'FAILED' };
interface DeviceKeyModule {
  deviceKeyCreate: () => Promise<NativeResult>;
  deviceKeySign: (message: string) => Promise<NativeResult>;
  deviceKeyDelete: () => Promise<boolean>;
}

/** `bound`: the server accepted the key for this session. `pending`: the key exists, the bind did not reach the server yet. */
export interface DeviceMarker {
  sid: string;
  state: 'bound' | 'pending';
}

const MARKER_KEY = 'keyif.deviceKey';
let marker: DeviceMarker | null = null;
let loaded = false;
let moduleOverride: DeviceKeyModule | null | undefined;
/** The public half of a key whose bind is pending (this run only). */
let pendingKey: { publicKey: string; hardwareBacked: boolean } | null = null;

function nativeModule(): DeviceKeyModule | null {
  if (moduleOverride !== undefined) return moduleOverride;
  if (Platform.OS === 'web') return null;
  try {
    const mod = requireOptionalNativeModule<Partial<DeviceKeyModule>>('KeyifCapabilities');
    return mod?.deviceKeyCreate && mod.deviceKeySign && mod.deviceKeyDelete ? (mod as DeviceKeyModule) : null;
  } catch {
    return null;
  }
}

/** Tests only. `null` = no native module; `undefined` = the real lookup. */
export function setDeviceKeyModuleForTests(mod: DeviceKeyModule | null | undefined) {
  moduleOverride = mod;
  marker = null;
  loaded = false;
  pendingKey = null;
}

function parseMarker(raw: string | null): DeviceMarker | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<DeviceMarker> | null;
    return v && typeof v === 'object' && typeof v.sid === 'string' && (v.state === 'bound' || v.state === 'pending')
      ? { sid: v.sid, state: v.state } : null;
  } catch {
    return null;
  }
}

async function saveMarker(next: DeviceMarker | null) {
  marker = next;
  loaded = true;
  try {
    if (next) await AsyncStorage.setItem(MARKER_KEY, JSON.stringify(next));
    else await AsyncStorage.removeItem(MARKER_KEY);
  } catch {
    // The in-memory marker still holds for this run.
  }
}

/** Reads the stored marker once (bootstrap). Only when the native module exists; nothing to load otherwise. */
export async function loadDeviceMarker(): Promise<void> {
  if (loaded) return;
  loaded = true;
  if (!nativeModule()) return;
  try {
    marker = parseMarker(await AsyncStorage.getItem(MARKER_KEY));
  } catch {
    marker = null;
  }
}

/** Synchronous: is this session's key accepted by the server (the binding is on)? The app lock uses it. */
export const isDeviceBound = () => marker?.state === 'bound';
export const deviceMarker = () => marker;

function claimSid(accessToken: string): string | null {
  try {
    const payload = accessToken.split('.')[1];
    if (!payload) return null;
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sid?: unknown };
    return typeof claims.sid === 'string' ? claims.sid : null;
  } catch {
    return null;
  }
}

async function postDevice(accessToken: string, body: object): Promise<{ status: number; code?: string }> {
  const response = await fetchWithoutNativeCacheBuster(`${API_URL.replace(/\/$/, '')}/auth/device`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    credentials: 'omit',
    cache: 'no-store',
    body: JSON.stringify(body),
  });
  if (response.ok) return { status: response.status };
  const detail = (await response.json().catch(() => null)) as { code?: unknown } | null;
  return { status: response.status, code: typeof detail?.code === 'string' ? detail.code : undefined };
}

/**
 * After tokens are adopted. A new session (another `sid`) gets a new key; the same session (a password change keeps it) does
 * nothing. Never throws: binding is best effort, the server's DEVICE_BINDING decides what an unbound session may do.
 */
export async function bindDeviceKey(accessToken: string): Promise<void> {
  const mod = nativeModule();
  const sid = claimSid(accessToken);
  if (!mod || !sid) return;
  await loadDeviceMarker();
  if (marker?.sid === sid && marker.state === 'bound') return;
  try {
    let publicKey: string | undefined;
    let hardwareBacked = false;
    if (marker?.sid !== sid) {
      const made = await mod.deviceKeyCreate();
      if (!made.ok || !made.publicKey) return;
      publicKey = made.publicKey;
      hardwareBacked = !!made.hardwareBacked;
      await saveMarker({ sid, state: 'pending' });
      pendingKey = { publicKey, hardwareBacked };
    } else if (pendingKey) {
      ({ publicKey, hardwareBacked } = pendingKey);
    }
    if (!publicKey) {
      // A pending marker from an earlier run without the public half in memory: start over with a new key.
      await saveMarker(null);
      return bindDeviceKey(accessToken);
    }
    const proof = await mod.deviceKeySign(bindMessage(sid, publicKey));
    if (!proof.ok || !proof.signature) return;
    const res = await postDevice(accessToken, {
      publicKey,
      proof: proof.signature,
      platform: Platform.OS === 'android' ? 'android' : 'ios',
      hardwareBacked,
    });
    if (res.status === 200) {
      pendingKey = null;
      await saveMarker({ sid, state: 'bound' });
    } else if (res.status === 404 || res.status === 409 || res.status === 400) {
      // Off on this server, too late for this session, or refused: no key for this session.
      await forgetDeviceKey();
    }
    // 401 or 5xx: stay pending; the next refresh tries again (the server allows it shortly after sign-in only).
  } catch {
    // Network: stay pending.
  }
}

/** A pending bind is retried before a refresh while the access token still works. Only runs when a bind is pending. */
export async function retryPendingBind(accessToken: string | null): Promise<void> {
  if (marker?.state !== 'pending' || !accessToken) return;
  await bindDeviceKey(accessToken);
}

export class DeviceKeyUnavailable extends Error {
  constructor() {
    super('The device key could not sign');
    this.name = 'DeviceKeyUnavailable';
  }
}

/**
 * The refresh signature, or undefined when this session has no bound key. Synchronous answer (no await) when nothing is bound, so
 * the refresh path is unchanged without the feature. A key that is gone (NO_KEY) refreshes unsigned and the server decides; any
 * other native failure is transient (throws, the refresh token is kept).
 */
export function deviceSignatureFor(refreshToken: string): undefined | Promise<string | undefined> {
  if (marker?.state !== 'bound') return undefined;
  const mod = nativeModule();
  if (!mod) return undefined;
  return mod.deviceKeySign(refreshMessage(refreshToken)).then(async (result) => {
    if (result.ok && result.signature) return result.signature;
    if (!result.ok && result.code === 'NO_KEY') {
      await saveMarker(null);
      return undefined;
    }
    throw new DeviceKeyUnavailable();
  });
}

/** Sign-out, an ended session, a first install: the key and the marker go. Never throws. */
export async function forgetDeviceKey(): Promise<void> {
  pendingKey = null;
  const mod = nativeModule();
  if (!mod) {
    // Web, tests and builds without the module: nothing was ever stored.
    marker = null;
    return;
  }
  await saveMarker(null);
  await mod.deviceKeyDelete().catch(() => false);
}
