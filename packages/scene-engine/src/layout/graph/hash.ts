/**
 * AI-33 Phase 2, agent C: deterministic hashing for the relation graph (design 3.5 rules 6-7). FNV-1a 32 bit over the UTF-16 code
 * units of a string (no environment, no crypto), rendered as 8 lowercase hex digits, plus a stable JSON encoder (object keys sorted,
 * `undefined` dropped, Sets encoded as sorted arrays) so equal values hash equally regardless of construction order.
 */

const FNV_OFFSET = 0x811c9dc5, FNV_PRIME = 0x01000193;

/** FNV-1a (32 bit) of `text`, as 8 lowercase hex digits. */
export function fnv1a(text: string): string {
  let h = FNV_OFFSET;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * JSON with sorted object keys. `undefined` members are omitted (as `JSON.stringify` does), a Set becomes the sorted array of its
 * (JSON-encoded) values, a non-finite number becomes `null`. Objects with a `toJSON` are encoded through it first.
 */
export function stableJSON(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (value instanceof Set) return `[${[...value].map(stableJSON).sort(lexical).join(',')}]`;
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stableJSON(v))).join(',')}]`;
  if (typeof value === 'object') {
    const withJson = value as { toJSON?: () => unknown };
    if (typeof withJson.toJSON === 'function') return stableJSON(withJson.toJSON());
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && typeof v !== 'function')
      .sort(([a], [b]) => lexical(a, b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJSON(v)}`).join(',')}}`;
  }
  return 'null';
}

/** `fnv1a(stableJSON(value))`. */
export const hashOf = (value: unknown): string => fnv1a(stableJSON(value));
