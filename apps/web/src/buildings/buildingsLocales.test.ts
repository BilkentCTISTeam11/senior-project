import { expect, it } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

const leaves = (node: unknown, path = ''): Map<string, string> => {
  const out = new Map<string, string>();
  if (typeof node === 'string') out.set(path, node);
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) for (const [p, s] of leaves(v, path ? `${path}.${k}` : k)) out.set(p, s);
  return out;
};
const base = (key: string) => key.replace(/_(one|other|few|many|zero|two)$/, ''); // plural forms differ per language
const placeholders = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!).sort();

it('the buildings copy has the same keys and placeholders in tr and en', () => {
  const a = leaves((en as Record<string, unknown>).buildings);
  const b = leaves((tr as Record<string, unknown>).buildings);
  expect([...new Set([...a.keys()].map(base))].sort()).toEqual([...new Set([...b.keys()].map(base))].sort());
  for (const [key, text] of a) {
    const other = b.get(key);
    if (other !== undefined) expect(placeholders(other), key).toEqual(placeholders(text));
  }
});

it('explains the north angle convention in both languages', () => {
  for (const [lng, copy] of [['en', en], ['tr', tr]] as const) {
    const hint = (copy as { buildings: { north: { hint: string } } }).buildings.north.hint;
    expect(hint, lng).toMatch(/0/);
    expect(hint, lng).toMatch(/90/);
  }
});
