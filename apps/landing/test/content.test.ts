// Acceptance (handoff §5): no "ücretsiz/free", "satın al/buy", competitor/vendor brand or open-data catalogue names in any
// page or VSL text, for every flag combination, in the rendered files and in the real `vite build` output. Vendor pages never
// show a price.
import { execFile } from 'node:child_process';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { type Flags } from '../site/flags.ts';
import { dict } from '../site/i18n.ts';
import { pictureCredit } from '../site/layout.ts';
import { forbiddenTerms, priceMentions, withoutPictureCredit } from './forbidden.ts';
import { PAGE_FILES, PKG_DIR, readTree, renderWith, tempDir, VENDOR_FILES } from './helpers.ts';

const COMBOS: Partial<Flags>[] = [];
for (const showPricing of [false, true])
  for (const ctaMode of ['early-access', 'app'] as const)
    for (const indexing of [false, true]) COMBOS.push({ showPricing, ctaMode, indexing });

describe('forbidden-term guard', () => {
  it('catches the terms it is meant to catch (Turkish suffixes, casing, brands)', () => {
    expect(forbiddenTerms('Hemen ÜCRETSİZ dene')).toContain('ücretsiz');
    expect(forbiddenTerms('Ücretsizdir.')).toContain('ücretsiz');
    expect(forbiddenTerms('Şimdi satın alın')).toContain('satın al');
    expect(forbiddenTerms('Try it FREE today')).toContain('free');
    expect(forbiddenTerms('Buy now')).toContain('buy');
    expect(forbiddenTerms('like IKEA')).toContain('ikea');
    expect(forbiddenTerms('Renoda Açık Katalog')).toContain('açık katalog');
    expect(forbiddenTerms('ABO dataset')).toContain('abo');
    // Not a word match: no false positives inside other words.
    expect(forbiddenTerms('freedom abone buyruk')).toEqual([]);
    // Only the credit line the licence asks for may name the dataset; the same words anywhere else still fail.
    const credit = pictureCredit(dict('tr'));
    expect(forbiddenTerms(withoutPictureCredit(`<p>Merhaba</p>${credit}`))).toEqual([]);
    expect(forbiddenTerms(withoutPictureCredit(`<p>Amazon</p>${credit}`))).toEqual(['amazon']);
    expect(forbiddenTerms(withoutPictureCredit('<p class="credit">Amazon</p>'))).toEqual([
      'amazon',
    ]);
    expect(priceMentions('2.499 TL /ay')).toEqual(['2.499 TL']);
    expect(priceMentions('Ürün başlıkları TLS')).toEqual([]);
  });
});

describe.each(COMBOS)('rendered site with %o', (flags) => {
  let cleanup: (() => Promise<void>) | undefined;
  afterAll(async () => cleanup?.());

  it('has no forbidden term in any page, VTT, robots or sitemap', async () => {
    const r = await renderWith(flags);
    cleanup = r.cleanup;
    for (const f of PAGE_FILES) expect(r.files.has(f), f).toBe(true);
    for (const [file, text] of r.files)
      expect(forbiddenTerms(withoutPictureCredit(text)), file).toEqual([]);
    for (const f of VENDOR_FILES) expect(priceMentions(r.files.get(f)!), f).toEqual([]);
  });
});

describe('VSL scripts', () => {
  it('have no forbidden term and no price', async () => {
    const dir = join(PKG_DIR, 'src', 'vsl');
    const names = (await readdir(dir)).filter((n) => n.endsWith('.json'));
    expect(names).toHaveLength(6);
    for (const n of names) {
      const text = await readFile(join(dir, n), 'utf8');
      expect(forbiddenTerms(text), n).toEqual([]);
      expect(priceMentions(text), n).toEqual([]);
    }
  });
});

describe('real vite build', () => {
  it('emits the six pages with no forbidden term in HTML, JS, CSS or VTT (pricing and app mode on)', async () => {
    const gen = await tempDir('gen');
    const dist = await tempDir('dist');
    try {
      await promisify(execFile)(
        join(PKG_DIR, 'node_modules', '.bin', 'vite'),
        ['build', '--logLevel', 'error'],
        {
          cwd: PKG_DIR,
          env: {
            ...process.env,
            LANDING_GENERATED_DIR: gen,
            LANDING_DIST_DIR: dist,
            LANDING_SHOW_PRICING: 'true',
            LANDING_CTA_MODE: 'app',
          },
        },
      );
      const files = await readTree(dist, /\.(html|js|css|vtt|txt)$/);
      for (const f of PAGE_FILES) expect(files.has(f), f).toBe(true);
      for (const [file, text] of files)
        expect(forbiddenTerms(withoutPictureCredit(text)), file).toEqual([]);
      for (const f of VENDOR_FILES) expect(priceMentions(files.get(f)!), f).toEqual([]);
      // CSP: no inline script other than JSON data, no inline style.
      for (const f of PAGE_FILES) {
        const html = files.get(f)!;
        expect(html, f).not.toMatch(/\sstyle=/);
        expect(html, f).not.toMatch(/<style[\s>]/);
        const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
        for (const [, attrs, body] of scripts) {
          if (body!.trim()) expect(attrs, `${f} inline script`).toMatch(/type="application\/json"/);
        }
      }
    } finally {
      await rm(gen, { recursive: true, force: true });
      await rm(dist, { recursive: true, force: true });
    }
  });
});
