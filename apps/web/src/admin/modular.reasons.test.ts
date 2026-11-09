import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { reasonText } from './modular.logic';
// The reason literals live in the API and engine sources; a new one there must get a text here.
import engine from '../../../../packages/scene-engine/src/compositions.ts?raw';
import service from '../../../../apps/api/src/modular-systems/modular-systems.service.ts?raw';

type Tree = { [key: string]: string | Tree };
const lookup = (tree: Tree, path: string): string | undefined => {
  let node: string | Tree | undefined = tree;
  for (const part of path.split('.')) node = typeof node === 'object' ? node[part] : undefined;
  return typeof node === 'string' ? node : undefined;
};
/** A minimal i18next `t`: dotted lookup, `{{x}}` interpolation, `defaultValue`. */
const tOf = (locale: unknown) => (key: string, options: Record<string, unknown> = {}) => {
  const text = lookup(locale as Tree, key);
  if (text === undefined) return typeof options.defaultValue === 'string' ? options.defaultValue : key;
  return text.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(options[name] ?? ''));
};

const CODES = [
  'no-revision', 'schema:modules.0.key', 'duplicate-module:a', 'duplicate-finish:dove', 'duplicate-preset:p', 'duplicate-connector:a:l', 'connector-face:a:l',
  'connector-mates:k:f', 'free:o', 'preset-module:p:zz', 'preset-layout:p:polarity,key', 'preset-overlap:p', 'size', 'anchor', 'chain', 'max-modules', 'key', 'unknown',
  'polarity', 'overlap', 'key_unknown', 'footprint', 'product_shape', 'vendor', 'category', 'variant_owner', 'taken', 'deleted', 'duplicate', 'path:draft->hidden',
  'payload:polarity', 'coverage:straight', 'hidden:a:dove', 'footprint:a:dove',
];

/** Every reason code the server and the engine can produce, read from their sources (the part before the first `:`). */
function sourceCodes(): string[] {
  const codes = new Set<string>();
  const union = /type MappingReason =([^;]+);/.exec(service)?.[1] ?? '';
  for (const m of union.matchAll(/'([\w-]+)'/g)) codes.add(m[1]!);
  for (const m of service.matchAll(/problems\.push\('([\w-]+)'\)/g)) codes.add(m[1]!);
  for (const m of service.matchAll(/statusInvalid\(\[`([\w-]+):/g)) codes.add(m[1]!);
  for (const m of service.matchAll(/payloadInvalid\([^)]*`([\w-]+):/g)) codes.add(m[1]!);
  for (const m of service.matchAll(/reasons\.push\(`([\w-]+):/g)) codes.add(m[1]!);
  for (const m of service.matchAll(/\.map\(\(\w+\) => `([\w-]+):\$\{/g)) codes.add(m[1]!);
  for (const m of service.matchAll(/['`](no-revision)['`]/g)) codes.add(m[1]!);
  const payloadFn = engine.slice(engine.indexOf('export function validateModularRevPayload'));
  for (const m of payloadFn.matchAll(/errors\.push\([`']([\w-]+)/g)) codes.add(m[1]!);
  for (const m of payloadFn.matchAll(/`(schema):\$\{/g)) codes.add(m[1]!);
  for (const m of engine.matchAll(/reasons\.add\('([\w-]+)'\)/g)) codes.add(m[1]!);
  return [...codes].sort();
}

describe('reason codes read from the API and engine sources', () => {
  const codes = sourceCodes();
  it('finds the known codes (the extraction itself works)', () => {
    expect(codes).toEqual(expect.arrayContaining(['footprint', 'taken', 'duplicate', 'path', 'coverage', 'hidden', 'payload', 'no-revision', 'preset-layout', 'polarity', 'schema', 'size']));
  });
  it.each(codes)('%s has a Turkish and an English text', (code) => {
    const key = `admin.modular.reasons.${code}`;
    expect(lookup(tr as unknown as Tree, key), `tr ${key}`).toBeTruthy();
    expect(lookup(en as unknown as Tree, key), `en ${key}`).toBeTruthy();
  });
});

describe('admin.modular.reasons', () => {
  it.each(CODES)('has a Turkish text for %s', (reason) => {
    const text = reasonText(tOf(tr), reason);
    expect(text).not.toBe('');
    expect(text).not.toMatch(/admin\.modular|\{\{/);
    expect(text).not.toMatch(/Bilinmeyen neden/);
  });

  it('fills the arguments', () => {
    expect(reasonText(tOf(tr), 'coverage:straight')).toContain('straight');
    expect(reasonText(tOf(tr), 'preset-module:p:zz')).toMatch(/p.*zz/);
    expect(reasonText(tOf(tr), 'footprint:a:dove')).toContain('(a × dove)');
    expect(reasonText(tOf(tr), 'footprint', { where: ' (Δ +8.2 / 0 cm)' })).toContain('+8.2');
  });

  it('nests payload and preset-layout reasons', () => {
    expect(reasonText(tOf(tr), 'payload:polarity')).toContain(reasonText(tOf(tr), 'polarity'));
    expect(reasonText(tOf(tr), 'preset-layout:p:polarity,key')).toContain(reasonText(tOf(tr), 'polarity'));
    expect(reasonText(tOf(tr), 'path:draft->hidden')).toContain('Taslak');
  });

  it('falls back for an unknown code', () => {
    expect(reasonText(tOf(tr), 'brand-new:x')).toContain('brand-new:x');
  });

  it('tr and en have the same keys for admin.modular and the MODULAR errors', () => {
    const keys = (tree: Tree, prefix = ''): string[] => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [`${prefix}${k}`] : keys(v, `${prefix}${k}.`)));
    const a = tr as unknown as { admin: { modular: Tree; errors: Tree } };
    const b = en as unknown as { admin: { modular: Tree; errors: Tree } };
    expect(keys(a.admin.modular).sort()).toEqual(keys(b.admin.modular).sort());
    const modularErrors = (t: Tree) => Object.keys(t).filter((k) => k.startsWith('MODULAR_')).sort();
    expect(modularErrors(a.admin.errors)).toEqual(modularErrors(b.admin.errors));
    expect(modularErrors(a.admin.errors).length).toBeGreaterThanOrEqual(10);
  });
});
