import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openSecret, sealSecret } from './mfa-crypto';
import { base32Decode, base32Encode, hotp, matchTotp, otpauthUri, totpStep } from './totp';

// RFC 4226 appendix D / RFC 6238 appendix B: the ASCII secret "12345678901234567890".
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');

describe('HOTP (RFC 4226 appendix D)', () => {
  it('matches the ten published values', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expect(expected.map((_, i) => hotp(RFC_SECRET, i))).toEqual(expected);
  });
});

describe('TOTP (RFC 6238 appendix B, SHA-1, 8 digits)', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('T=%i gives %s', (t, code) => {
    expect(hotp(RFC_SECRET, totpStep(t * 1000), 8)).toBe(code);
  });
});

describe('matchTotp', () => {
  const now = 1_796_000_000_000;
  const secret = randomBytes(20);
  const at = (offsetSteps: number) => hotp(secret, totpStep(now) + offsetSteps);

  it('accepts the current step and one step either side, and returns the matched step', () => {
    expect(matchTotp(secret, at(0), now)).toBe(totpStep(now));
    expect(matchTotp(secret, at(-1), now)).toBe(totpStep(now) - 1);
    expect(matchTotp(secret, at(1), now)).toBe(totpStep(now) + 1);
  });

  it('refuses codes two steps away, malformed codes and another secret', () => {
    const outside = [at(-2), at(2)].filter((c) => ![at(-1), at(0), at(1)].includes(c));
    for (const code of outside) expect(matchTotp(secret, code, now)).toBeNull();
    expect(matchTotp(secret, '12345', now)).toBeNull();
    expect(matchTotp(secret, '1234567', now)).toBeNull();
    expect(matchTotp(secret, 'abcdef', now)).toBeNull();
    // A fixed other secret (a random one would match by chance three times in a million).
    expect(matchTotp(RFC_SECRET, hotp(Buffer.from('another-secret-of-20b'), totpStep(now)), now)).toBeNull();
  });
});

describe('base32 (RFC 4648 section 10)', () => {
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('%j <-> %s (no padding)', (plain, encoded) => {
    expect(base32Encode(Buffer.from(plain))).toBe(encoded);
    expect(base32Decode(encoded).toString()).toBe(plain);
  });

  it('decodes what it encodes, ignoring case, spaces and dashes', () => {
    const bytes = randomBytes(20);
    const text = base32Encode(bytes);
    expect(base32Decode(text.toLowerCase().replace(/(.{4})/g, '$1 '))).toEqual(bytes);
    expect(() => base32Decode('M1')).toThrow();
  });
});

describe('otpauthUri', () => {
  it('carries the secret, the issuer and the default parameters', () => {
    const raw = otpauthUri(RFC_SECRET, 'Renoda', 'a@b.test');
    expect(raw.startsWith('otpauth://totp/Renoda:a%40b.test?')).toBe(true);
    const uri = new URL(raw);
    expect(uri.searchParams.get('secret')).toBe(base32Encode(RFC_SECRET));
    expect(uri.searchParams.get('issuer')).toBe('Renoda');
    expect(uri.searchParams.get('digits')).toBe('6');
    expect(uri.searchParams.get('period')).toBe('30');
  });
});

describe('sealed secrets (AES-256-GCM)', () => {
  const current = { id: 'aaaaaaaa', key: 'k'.repeat(40) };
  const previous = { id: 'bbbbbbbb', key: 'p'.repeat(40) };
  const secret = randomBytes(20);

  it('opens with the key the row names, the current or the previous one', () => {
    const sealed = sealSecret(secret, 'user-1', current);
    expect(sealed.keyId).toBe('aaaaaaaa');
    expect(sealed.secretEnc).not.toContain(base32Encode(secret));
    expect(openSecret(sealed.secretEnc, sealed.keyId, 'user-1', [current, previous])).toEqual(secret);
    const old = sealSecret(secret, 'user-1', previous);
    expect(openSecret(old.secretEnc, old.keyId, 'user-1', [current, previous])).toEqual(secret);
  });

  it('uses a new nonce every time', () => {
    expect(sealSecret(secret, 'user-1', current).secretEnc).not.toBe(sealSecret(secret, 'user-1', current).secretEnc);
  });

  it('refuses another account, a missing key, the wrong key material and any change to the data', () => {
    const sealed = sealSecret(secret, 'user-1', current);
    expect(() => openSecret(sealed.secretEnc, sealed.keyId, 'user-2', [current])).toThrow();
    expect(() => openSecret(sealed.secretEnc, sealed.keyId, 'user-1', [previous, null])).toThrow(/not configured/);
    expect(() => openSecret(sealed.secretEnc, sealed.keyId, 'user-1', [{ id: 'aaaaaaaa', key: 'x'.repeat(40) }])).toThrow();
    const parts = sealed.secretEnc.split('.');
    const flipped = Buffer.from(parts[3]!, 'base64url');
    flipped[0] = flipped[0]! ^ 1;
    parts[3] = flipped.toString('base64url');
    expect(() => openSecret(parts.join('.'), sealed.keyId, 'user-1', [current])).toThrow();
    expect(() => openSecret('v0.a.b.c', sealed.keyId, 'user-1', [current])).toThrow(/malformed/);
  });
});
