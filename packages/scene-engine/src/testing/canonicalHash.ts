/**
 * Test-only. A stable hash of a canonical JSON stream of any value: object keys sorted, `undefined` members left out, typed arrays and Maps / Sets turned
 * into arrays, every number rounded to 1e-9 (so Node versions and platforms that differ in the last bit of `Math.sin` agree), -0 = 0.
 */
import { createHash } from 'node:crypto';

const round = (n: number): number | string => {
  if (!Number.isFinite(n)) return String(n);
  const r = Math.round(n * 1e9) / 1e9;
  return r === 0 ? 0 : r;
};

/** Streams the canonical JSON of `value` into `sink`. */
function canonical(value: unknown, sink: (s: string) => void, seen = new Set<object>()): void {
  if (value === null) return void sink('null');
  switch (typeof value) {
    case 'number': return void sink(JSON.stringify(round(value)));
    case 'string': return void sink(JSON.stringify(value));
    case 'boolean': return void sink(value ? 'true' : 'false');
    case 'undefined': return void sink('null');
    case 'bigint': return void sink(`"${value}n"`);
    default: break;
  }
  if (typeof value !== 'object') return void sink('null');
  if (seen.has(value)) throw new Error('canonical: a cycle');
  seen.add(value);
  if (ArrayBuffer.isView(value)) {
    const list = Array.from(value as unknown as ArrayLike<number>);
    sink('[');
    list.forEach((v, i) => { if (i > 0) sink(','); sink(JSON.stringify(round(v))); });
    sink(']');
  } else if (Array.isArray(value)) {
    sink('[');
    value.forEach((v, i) => { if (i > 0) sink(','); canonical(v, sink, seen); });
    sink(']');
  } else if (value instanceof Map) {
    const entries = [...value.entries()].map(([k, v]) => [String(k), v] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    sink('{');
    entries.forEach(([k, v], i) => { if (i > 0) sink(','); sink(JSON.stringify(k)); sink(':'); canonical(v, sink, seen); });
    sink('}');
  } else if (value instanceof Set) {
    canonical([...value], sink, seen);
  } else {
    const keys = Object.keys(value).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
    sink('{');
    keys.forEach((k, i) => { if (i > 0) sink(','); sink(JSON.stringify(k)); sink(':'); canonical((value as Record<string, unknown>)[k], sink, seen); });
    sink('}');
  }
  seen.delete(value);
}

export const canonicalHash = (value: unknown): string => {
  const h = createHash('sha256');
  canonical(value, (s) => h.update(s));
  return h.digest('hex').slice(0, 32);
};
export const canonicalText = (value: unknown): string => {
  let out = '';
  canonical(value, (s) => { out += s; });
  return out;
};

