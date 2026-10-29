import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import tr from './locales/tr.json';

/** CV2-05v-3c: the admin and vendor family copy exists in both locales with the same keys and placeholders. */
type Tree = { [key: string]: string | Tree };

function leaves(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>((out, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? { ...out, [path]: value } : { ...out, ...leaves(value, path) };
  }, {});
}
const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();
// i18next plural forms differ by language: compare keys by their base name.
const base = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, '');

describe.each([
  ['admin.family', (l: Tree) => (l.admin as Tree).family as Tree],
  ['vendor.family', (l: Tree) => (l.vendor as Tree).family as Tree],
])('%s locale parity', (_name, pick) => {
  const a = leaves(pick(en as unknown as Tree));
  const b = leaves(pick(tr as unknown as Tree));

  it('has the same keys in tr and en', () => {
    expect([...new Set(Object.keys(a).map(base))].sort()).toEqual([...new Set(Object.keys(b).map(base))].sort());
  });
  it('has no empty text and the same placeholders per key', () => {
    for (const [key, text] of Object.entries(a)) {
      expect(text.trim(), `en ${key}`).not.toBe('');
      expect(b[key]?.trim() ?? 'x', `tr ${key}`).not.toBe('');
      if (b[key] !== undefined) expect(placeholders(b[key]!), key).toEqual(placeholders(text));
    }
  });
});

describe('admin.family coverage', () => {
  const admin = (en as unknown as { admin: { family: Tree } }).admin.family;
  const adminTr = (tr as unknown as { admin: { family: Tree } }).admin.family;
  const keys = (tree: Tree) => Object.keys(tree).sort();

  it('names every axis and every member status', () => {
    for (const family of [admin, adminTr]) {
      expect(keys(family.axes as Tree)).toEqual(
        ['COLOUR', 'COLOUR_MATERIAL', 'COLOUR_MATERIAL_SIZE', 'COLOUR_SIZE', 'MATERIAL', 'MATERIAL_SIZE', 'OTHER', 'SIZE'],
      );
      expect(keys(family.status as Tree)).toEqual(['ACTIVE', 'DELETED', 'DRAFT', 'INACTIVE']);
    }
  });

  it('has a message for every error code the family PATCH can answer', () => {
    const codes = [
      'FAMILY_LABEL_TAKEN',
      'FAMILY_LABEL_INVALID',
      'FAMILY_COLOUR_INVALID',
      'FAMILY_COLOUR_AXIS',
      'FAMILY_DEFAULT_REQUIRED',
      'FAMILY_DEFAULT_NOT_VISIBLE',
      'FAMILY_DEFAULT_CONFLICT',
      'FAMILY_MEMBER_NOT_FOUND',
      'FAMILY_UPDATE_EMPTY',
      'CONFLICT',
      'VALIDATION_FAILED',
    ];
    for (const family of [admin, adminTr]) expect(keys(family.errors as Tree)).toEqual([...codes].sort());
  });
});
