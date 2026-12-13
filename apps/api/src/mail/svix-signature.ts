import { createHmac, timingSafeEqual } from 'node:crypto';

/** How far a webhook's timestamp may be from our clock (replay window), in seconds. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

export type SignatureVerdict = 'ok' | 'missing-headers' | 'stale' | 'bad-secret' | 'mismatch';

/**
 * Svix-style webhook signature (what Resend sends): HMAC-SHA256 over `${id}.${timestamp}.${rawBody}` with the base64 key
 * after the `whsec_` prefix, base64 output; the `svix-signature` header holds space-separated `v1,<base64>` entries, any of
 * which may match. The raw body must be the exact bytes received (re-serialised JSON breaks the signature).
 */
export function verifySvixSignature(
  secret: string,
  headers: { id?: string; timestamp?: string; signature?: string },
  rawBody: Buffer,
  nowSeconds = Math.floor(Date.now() / 1000),
): SignatureVerdict {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return 'missing-headers';
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return 'stale';
  const encoded = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  const key = Buffer.from(encoded, 'base64');
  if (key.length === 0) return 'bad-secret';
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest();
  for (const entry of signature.split(' ')) {
    const [version, value] = entry.split(',', 2);
    if (version !== 'v1' || !value) continue;
    const given = Buffer.from(value, 'base64');
    if (given.length === expected.length && timingSafeEqual(given, expected)) return 'ok';
  }
  return 'mismatch';
}

/** Test and tooling helper: the `svix-signature` header value for a body (same algorithm). */
export function signSvix(secret: string, id: string, timestamp: string, rawBody: string | Buffer): string {
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret, 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest('base64')}`;
}
