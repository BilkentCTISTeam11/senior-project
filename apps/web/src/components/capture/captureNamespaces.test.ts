import { readdirSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';

/**
 * OC-09 D8 (review M1): the components of this folder are used on vendor pages too, so their texts are neutral. They
 * read `captureAdvice.*` (the shared package) and `captureReview.*` (the web's own neutral labels), never `admin.*`.
 */
const folder = fileURLToPath(new URL('.', import.meta.url));
const src = fileURLToPath(new URL('../..', import.meta.url));
/** Every source file under `dir` (recursively), tests left out, as `[path from src, text]`. */
function sourcesUnder(dir: string): (readonly [string, string])[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourcesUnder(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [[relative(src, path), readFileSync(path, 'utf8')] as const] : [];
  });
}
const sources = sourcesUnder(folder.replace(/\/$/, ''));
/** What a vendor's browser runs: the vendor pages, the vendor area's modules, and the shared capture components. */
const vendorSide = [...sourcesUnder(`${src}pages/vendor`), ...sourcesUnder(`${src}vendor`), ...sources];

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

  it('W6v: no file under pages/vendor, vendor/ or components/capture/ reads an admin key', () => {
    expect(vendorSide.length).toBeGreaterThan(40);
    expect(vendorSide.some(([name]) => name === 'pages/vendor/model/AiAdviceCard.tsx')).toBe(true);
    expect(vendorSide.some(([name]) => name === 'pages/vendor/model/RepairRendersSection.tsx')).toBe(true);
    for (const [name, source] of vendorSide) {
      // A translation key is a quoted string that starts with the namespace; `vendorAdmin.` and paths like '/admin/…' are not.
      expect(source.match(/['"`]admin\.[A-Za-z]/g) ?? [], name).toEqual([]);
    }
    // The cards a vendor sees import nothing from the admin area (its pages or its modules).
    for (const [name, source] of vendorSide.filter(([file]) => file.startsWith('pages/vendor/model/') || file.startsWith('components/capture/'))) {
      expect(source, name).not.toMatch(/from '[^']*\/admin\//);
    }
  });

  it('the vendor cards read only vendorModel.*, captureReview.* and captureAdvice.* keys', () => {
    for (const [name, source] of vendorSide.filter(([file]) => file.startsWith('pages/vendor/model/'))) {
      for (const [, key] of source.matchAll(/t\(['"`]([A-Za-z]+)\./g)) expect(['vendorModel', 'captureReview', 'captureAdvice'], `${name}: ${key}`).toContain(key);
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
