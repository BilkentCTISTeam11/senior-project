import { createHash } from 'node:crypto';

/**
 * Fixed namespace of every seed id (D1). Never changed. Lives here (not in `seed-import.ts`, which re-exports both) so the
 * CV2-16b1a `surface-import` entry can derive its ids without embedding the seed data.
 */
export const SEED_NAMESPACE = '5b8e2c4a-7d31-4f96-a0c5-3e1b9d6f8a24';

/** RFC 4122 UUIDv5 on `node:crypto` (about 12 lines, no dependency). */
export function uuid5(name: string, namespace: string = SEED_NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(ns).update(name, 'utf8').digest();
  const b = Buffer.from(hash.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
