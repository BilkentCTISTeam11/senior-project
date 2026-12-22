import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * M2: the TOTP secret at rest. AES-256-GCM (authenticated encryption from node:crypto) with a 256-bit key derived by HKDF-SHA-256
 * from MFA_ENCRYPTION_KEY, a fresh 96-bit nonce per seal, and the user id as additional data, so a sealed secret copied onto
 * another account's row does not open. Format: `v1.<nonce>.<tag>.<ciphertext>` (base64url). The key id is stored next to it.
 */
export interface MfaKey {
  id: string;
  key: string;
}

const INFO = Buffer.from('renoda-mfa-totp-secret-v1');

function derive(key: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(key, 'utf8'), Buffer.alloc(0), INFO, 32));
}

export function sealSecret(secret: Buffer, userId: string, key: MfaKey): { secretEnc: string; keyId: string } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(key.key), nonce);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ct = Buffer.concat([cipher.update(secret), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { secretEnc: ['v1', nonce.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.'), keyId: key.id };
}

/** Opens a sealed secret with the key the row names (current or previous); throws when neither matches or the data was altered. */
export function openSecret(secretEnc: string, keyId: string, userId: string, keys: readonly (MfaKey | null)[]): Buffer {
  const key = keys.find((k) => k && k.id === keyId);
  if (!key) throw new Error('MFA key not configured');
  const [version, nonce, tag, ct] = secretEnc.split('.');
  if (version !== 'v1' || !nonce || !tag || !ct) throw new Error('MFA secret malformed');
  const decipher = createDecipheriv('aes-256-gcm', derive(key.key), Buffer.from(nonce, 'base64url'));
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]);
}
