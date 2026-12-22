/**
 * CV3 shared shapes of configured modules: option ids, option keys and values, and the size ceiling. Used by the
 * placed-item `config` (index.ts) and by the template revision and line option schemas (configTemplates.ts); kept in
 * their own module so neither imports the other.
 */
import { z } from 'zod';

/** A finish, handle or option id: lowercase, digits, `-` and `_`, 1..40 characters. */
export const ConfigOptionIdSchema = z.string().regex(/^[a-z0-9_-]{1,40}$/);

const RESERVED_OPTION_KEYS = ['__proto__', 'constructor', 'prototype'];
export const ConfigOptionKeySchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/)
  .refine((k) => !RESERVED_OPTION_KEYS.includes(k));

/** A configured option value; a template revision's declared values use the same shape (CV3-01b). */
export const ConfigOptionValueSchema = z.union([z.string().max(64), z.number().finite(), z.boolean()]);

/** zod drops an own `__proto__` key from a record silently, so reserved keys are refused on the raw input first. */
export const noReservedOptionKeys = (raw: unknown): boolean =>
  typeof raw !== 'object' || raw === null || !Object.keys(raw).some((k) => RESERVED_OPTION_KEYS.includes(k));

/** Options per configured module, and declared options per template revision. */
export const CONFIG_OPTIONS_MAX = 32;

/** The largest configured size per axis in metres (a placed `config` and every revision range stay within it). */
export const CONFIG_DIMENSION_MAX = { width: 6, height: 3.2, depth: 1.2 } as const;

/** UTF-8 length of the compact JSON, without depending on a platform encoder. */
export function jsonByteLength(value: unknown): number {
  const text = JSON.stringify(value) ?? '';
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}
