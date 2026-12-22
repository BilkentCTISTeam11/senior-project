import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_FLAGS, readFlags } from '../site/flags.ts';
import { PAGE_FILES, type Rendered, renderWith } from './helpers.ts';

describe('readFlags', () => {
  it('defaults when nothing or empty values are set (Docker passes empty build args)', () => {
    expect(readFlags({})).toEqual(DEFAULT_FLAGS);
    expect(
      readFlags({
        LANDING_SHOW_PRICING: '',
        LANDING_CTA_MODE: '',
        LANDING_INDEXING: '',
        LANDING_ORIGIN: '',
        APP_URL: '',
        PARTNER_URL: '',
      }),
    ).toEqual(DEFAULT_FLAGS);
  });

  it('turns booleans on only for true/1/on', () => {
    for (const v of ['true', '1', 'on', 'TRUE', ' on '])
      expect(readFlags({ LANDING_SHOW_PRICING: v }).showPricing).toBe(true);
    for (const v of ['false', '0', 'off', 'yes', 'x'])
      expect(readFlags({ LANDING_SHOW_PRICING: v }).showPricing).toBe(false);
  });

  it('rejects an unknown CTA mode and non-https URLs', () => {
    expect(() => readFlags({ LANDING_CTA_MODE: 'App' })).toThrow(/LANDING_CTA_MODE/);
    expect(() => readFlags({ APP_URL: 'http://renoda.app' })).toThrow(/APP_URL/);
    expect(() => readFlags({ PARTNER_URL: 'partner.renoda.app' })).toThrow(/PARTNER_URL/);
    expect(readFlags({ LANDING_ORIGIN: 'https://example.test/' }).origin).toBe(
      'https://example.test',
    );
  });
});

describe('flags in the rendered pages', () => {
  const made: Rendered[] = [];
  afterAll(async () => Promise.all(made.map((r) => r.cleanup())));
  const render = async (f: Parameters<typeof renderWith>[0]) => {
    const r = await renderWith(f);
    made.push(r);
    return r;
  };

  it('hides pricing by default and shows 499 / 999 / 2.499 TL with VAT on homeowner and Studio when on', async () => {
    const off = await render({});
    for (const f of PAGE_FILES) expect(off.files.get(f), f).not.toMatch(/\d\s*TL/);
    const on = await render({ showPricing: true });
    for (const f of ['index.html', 'en/index.html']) {
      expect(on.files.get(f)).toContain('499 TL');
      expect(on.files.get(f)).toContain('999 TL');
    }
    for (const f of ['studio.html', 'en/studio.html'])
      expect(on.files.get(f)).toContain('2.499 TL');
    for (const f of ['index.html', 'studio.html'])
      expect(on.files.get(f)).toContain('Fiyatlara KDV dahildir.');
    for (const f of ['en/index.html', 'en/studio.html'])
      expect(on.files.get(f)).toContain('Prices include VAT.');
    for (const f of ['satici.html', 'en/vendors.html']) expect(on.files.get(f)).not.toMatch(/TL/);
  });

  it('uses mailto CTAs in early-access mode and the app URLs in app mode', async () => {
    const early = await render({});
    expect(early.files.get('index.html')).toContain(
      'mailto:info@renoda.app?subject=Erken%20eri%C5%9Fim',
    );
    expect(early.files.get('studio.html')).toContain(
      'mailto:info@renoda.app?subject=Studio%20erken%20eri%C5%9Fim',
    );
    expect(early.files.get('satici.html')).toContain(
      'mailto:info@renoda.app?subject=Sat%C4%B1c%C4%B1%20g%C3%B6r%C3%BC%C5%9Fmesi',
    );
    expect(early.files.get('en/vendors.html')).toContain('subject=Vendor%20call');
    const app = await render({ ctaMode: 'app' });
    for (const f of PAGE_FILES) expect(app.files.get(f), f).not.toContain('mailto:');
    expect(app.files.get('index.html')).toContain('href="https://renoda.app"');
    expect(app.files.get('studio.html')).toContain('href="https://renoda.app"');
    expect(app.files.get('satici.html')).toContain('href="https://partner.renoda.app"');
    expect(app.files.get('satici.html')).not.toContain('href="https://renoda.app"');
  });

  it('noindex + disallow-all robots by default; indexable with a sitemap when on', async () => {
    const off = await render({});
    for (const f of PAGE_FILES)
      expect(off.files.get(f), f).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(off.files.get('public/robots.txt')).toBe('User-agent: *\nDisallow: /\n');
    expect(off.files.has('public/sitemap.xml')).toBe(false);
    const on = await render({ indexing: true });
    for (const f of PAGE_FILES) expect(on.files.get(f), f).not.toContain('name="robots"');
    expect(on.files.get('public/robots.txt')).toContain('Allow: /');
    const sitemap = on.files.get('public/sitemap.xml')!;
    for (const p of ['/', '/studio', '/satici', '/en/', '/en/studio', '/en/vendors'])
      expect(sitemap).toContain(`<loc>https://www.renoda.app${p}</loc>`);
  });
});
