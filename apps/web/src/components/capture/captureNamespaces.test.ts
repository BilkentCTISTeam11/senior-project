import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';

/**
 * OC-09 D8 (review M1): the components of this folder are used on vendor pages too, so their texts are neutral. They
 * read `captureAdvice.*` (the shared package) and `captureReview.*` (the web's own neutral labels), never `admin.*`.
 */
const folder = fileURLToPath(new URL('.', import.meta.url));
const sources = readdirSync(folder)
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => [name, readFileSync(`${folder}/${name}`, 'utf8')] as const);

type Tree = { [key: string]: string | Tree };
const leaves = (tree: Tree, prefix: string): string[] =>
  Object.entries(tree).flatMap(([key, value]) => (typeof value === 'string' ? [`${prefix}.${key}`] : leaves(value, `${prefix}.${key}`)));

describe('components/capture texts', () => {
  it('no source file reads an admin key or imports from the admin area', () => {
    expect(sources.length).toBeGreaterThan(2);
    for (const [name, source] of sources) {
      expect(source, name).not.toMatch(/['"`]admin\./);
      expect(source, name).not.toMatch(/from '[^']*\/admin\//);
    }
  });

  it('captureReview has the same keys in tr and en, none blank', () => {
    const a = leaves((tr as unknown as { captureReview: Tree }).captureReview, 'captureReview').sort();
    const b = leaves((en as unknown as { captureReview: Tree }).captureReview, 'captureReview').sort();
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
  });

  it('every captureReview key a source file names exists in the locale files', () => {
    const known = new Set(leaves((en as unknown as { captureReview: Tree }).captureReview, 'captureReview'));
    for (const [name, source] of sources) {
      for (const [, key] of source.matchAll(/['"`](captureReview\.[A-Za-z.]+)['"`]/g)) expect(known.has(key!), `${name}: ${key}`).toBe(true);
    }
  });
});
