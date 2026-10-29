/** Parsing processed control files only; never opens model/image bytes or application clients. */
import type { z } from 'zod';
import { byteCompare, IdSchema, stableJson } from '@keyif/catalog-manifest';
import { parseJson } from './errors.js';

/** Source identities and image names form one portable filename component, never another path. */
export const FileToken = IdSchema.regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/, 'unsafe_file_token');

/** One screen for host-local path forms in copied text: absolute, home, drive, file: or backslash. */
export function unsafeLocalText(value: string): boolean {
  return /(?:^|[\s"'(=])(?:\/|~\/|[A-Za-z]:[\\/]|file:)/i.test(value) || value.includes('\\');
}

/** Recursively rejects copied metadata (keys and values) containing host-local path forms. */
export function assertSafeMetadata(value: unknown): void {
  if (typeof value === 'string' && unsafeLocalText(value))
    throw new Error('unsafe_source_metadata');
  if (Array.isArray(value)) value.forEach(assertSafeMetadata);
  else if (value && typeof value === 'object') {
    for (const [key, field] of Object.entries(value)) {
      assertSafeMetadata(key);
      assertSafeMetadata(field);
    }
  }
}

/** A recorded remote source URL: http(s) only and never a local host or path form. */
export function assertSafeSourceUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('unsafe_source_metadata');
  }
  const host = url.hostname.toLowerCase();
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    unsafeLocalText(value) ||
    url.username ||
    url.password ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.startsWith('[') ||
    /^\d+(\.\d+){3}$/.test(host)
  )
    throw new Error('unsafe_source_metadata');
}

export function manifestRows<T>(
  bytes: Uint8Array,
  schema: z.ZodType<T>,
  identity: (row: T) => string,
): T[] {
  const rows = new Map<string, T>();
  for (const line of Buffer.from(bytes).toString('utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const input = parseJson(line);
    const row = schema.parse(input);
    const key = identity(row);
    const old = rows.get(key);
    if (old && stableJson(old) !== stableJson(row))
      throw new Error('conflicting_manifest_duplicate');
    rows.set(key, row);
  }
  return [...rows.entries()].sort(([a], [b]) => byteCompare(a, b)).map(([, row]) => row);
}

/** Only the two observed, complete ABO error messages count as budget failures. */
export function aboStatus(status: string, error?: string): 'ok' | 'budget_failed' | 'unknown' {
  if (status === 'ok') return 'ok';
  return status === 'error' &&
    error !== undefined &&
    (/^Could not simplify asset to (25000|50000) triangles without losing topology$/.test(error) ||
      /^primary \d+ bytes > budget$/.test(error))
    ? 'budget_failed'
    : 'unknown';
}
