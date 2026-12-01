import { createPublicKey, type KeyObject, verify } from 'node:crypto';

/**
 * M5 (docs/architecture/mobile-admin-vendor-access.md O3): what the phone signs. The same strings are built by the app
 * (apps/mobile/src/auth/deviceKey.ts); the native code only signs bytes. The tags keep a bind proof from ever being accepted as a
 * refresh signature and the other way round.
 *
 * Replay: a refresh signature covers the refresh token itself. That token is a server-issued, single-use random value (rotation
 * revokes it, and presenting it again is the theft alarm), so a signature cannot be used twice and needs no nonce store or extra
 * round trip for a challenge.
 */
export const BIND_TAG = 'renoda-device-bind-v1';
export const REFRESH_TAG = 'renoda-device-refresh-v1';

export const bindMessage = (sessionId: string, publicKey: string): string => `${BIND_TAG}\n${sessionId}\n${publicKey}`;
export const refreshMessage = (refreshToken: string): string => `${REFRESH_TAG}\n${refreshToken}`;

/** Upper bounds on the base64 fields (a P-256 SPKI is 91 bytes, a DER ECDSA signature at most 72). */
export const MAX_PUBLIC_KEY_B64 = 200;
export const MAX_SIGNATURE_B64 = 200;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The key as a KeyObject when it is an EC P-256 SubjectPublicKeyInfo in base64, else null. */
export function parseP256PublicKey(base64: string): KeyObject | null {
  if (typeof base64 !== 'string' || base64.length > MAX_PUBLIC_KEY_B64 || !BASE64.test(base64)) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return key;
  } catch {
    return null;
  }
}

/** ECDSA P-256 with SHA-256, DER-encoded signature (what both the Secure Enclave and the Android keystore produce). */
export function verifyDeviceSignature(publicKey: string | KeyObject, message: string, signatureB64: string | undefined): boolean {
  if (!signatureB64 || signatureB64.length > MAX_SIGNATURE_B64 || !BASE64.test(signatureB64)) return false;
  const key = typeof publicKey === 'string' ? parseP256PublicKey(publicKey) : publicKey;
  if (!key) return false;
  try {
    return verify('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'der' }, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}
