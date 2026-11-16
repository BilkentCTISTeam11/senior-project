import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import tr from './locales/tr.json';

/** P3-9: the "Dış görünüm" copy exists in both locales with the same keys and placeholders, and every roof refusal the engine can name has a text. */
type Tree = { [key: string]: string | Tree };
function leaves(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>((out, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? { ...out, [path]: value } : { ...out, ...leaves(value, path) };
  }, {});
}
const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();
const pick = (l: unknown) => ((l as { homes: { exterior: Tree } }).homes.exterior);

describe('homes.exterior locale parity', () => {
  const a = leaves(pick(en)), b = leaves(pick(tr));
  it('has the same keys in tr and en', () => {
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    expect(Object.keys(a).length).toBeGreaterThan(20);
  });
  it('has no empty text and the same placeholders per key', () => {
    for (const [key, text] of Object.entries(a)) {
      expect(text.trim(), `en ${key}`).not.toBe('');
      expect(b[key]?.trim() ?? '', `tr ${key}`).not.toBe('');
      expect(placeholders(b[key] ?? ''), key).toEqual(placeholders(text));
    }
  });
  it('names every reason the engine gives for refusing a roof, and every roof type and door answer', () => {
    const t = pick(tr);
    for (const code of ['NOT_RECTILINEAR', 'HOLES', 'TOO_MANY_WINGS', 'WING_TOO_NARROW', 'DEGENERATE', 'OTHER']) expect((t.roofRefusal as Tree)[code], code).toBeTypeOf('string');
    for (const type of ['GABLE', 'HIP', 'SHED', 'FLAT']) expect((t.roofTypes as Tree)[type], type).toBeTypeOf('string');
    for (const answer of ['BALCONY', 'UNSCANNED_ROOM', 'EXTERIOR_DOOR']) expect((t.doorAnswer as Tree)[answer], answer).toBeTypeOf('string');
  });
});
