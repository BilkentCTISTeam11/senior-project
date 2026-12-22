import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bindMessage, parseP256PublicKey, refreshMessage, verifyDeviceSignature } from './device-signature';

const p256 = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { privateKey, spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
};
const signDer = (key: ReturnType<typeof p256>['privateKey'], message: string) =>
  sign('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'der' }).toString('base64');

describe('M5 device signatures', () => {
  it('accepts a P-256 SPKI and refuses other curves, RSA and junk', () => {
    expect(parseP256PublicKey(p256().spki)).not.toBeNull();
    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    expect(parseP256PublicKey(p384)).toBeNull();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    expect(parseP256PublicKey(rsa)).toBeNull();
    expect(parseP256PublicKey('not base64 !')).toBeNull();
    expect(parseP256PublicKey('AAAA')).toBeNull();
    // A raw X9.63 point (what iOS exports before the app wraps it) is not an SPKI.
    expect(parseP256PublicKey(Buffer.alloc(65, 4).toString('base64'))).toBeNull();
  });

  it('verifies a DER ECDSA-SHA256 signature over the exact message', () => {
    const k = p256();
    const message = refreshMessage('header.payload.sig');
    const signature = signDer(k.privateKey, message);
    expect(verifyDeviceSignature(k.spki, message, signature)).toBe(true);
    expect(verifyDeviceSignature(k.spki, refreshMessage('header.payload.other'), signature)).toBe(false);
    expect(verifyDeviceSignature(p256().spki, message, signature)).toBe(false);
    expect(verifyDeviceSignature(k.spki, message, undefined)).toBe(false);
    expect(verifyDeviceSignature(k.spki, message, 'AAAA')).toBe(false);
  });

  it('keeps bind proofs and refresh signatures apart', () => {
    const k = p256();
    const proof = signDer(k.privateKey, bindMessage('sid-1', k.spki));
    expect(verifyDeviceSignature(k.spki, bindMessage('sid-1', k.spki), proof)).toBe(true);
    expect(verifyDeviceSignature(k.spki, bindMessage('sid-2', k.spki), proof)).toBe(false);
    expect(verifyDeviceSignature(k.spki, refreshMessage(`sid-1\n${k.spki}`), proof)).toBe(false);
  });
});
