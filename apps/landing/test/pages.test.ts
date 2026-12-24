import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ABO_SHOTS, SLOTS } from '../site/shots.ts';
import en from '../src/i18n/en.json' with { type: 'json' };
import tr from '../src/i18n/tr.json' with { type: 'json' };
import {
  PAGE_FILES,
  PKG_DIR,
  type Rendered,
  renderWith,
  tempDir,
  VENDOR_FILES,
} from './helpers.ts';

function keys(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value))
    return [`${prefix}[${value.length}]`, ...value.flatMap((v, i) => keys(v, `${prefix}[${i}]`))];
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
  return [prefix];
}

/** A copy of the package whose public/shots holds no shot originals, so the tests don't depend on the delivered files. */
async function pkgWithoutShots(): Promise<string> {
  const pkg = await tempDir('pkg');
  await symlink(join(PKG_DIR, 'src'), join(pkg, 'src'));
  await symlink(join(PKG_DIR, 'node_modules'), join(pkg, 'node_modules'));
  await cp(join(PKG_DIR, 'public'), join(pkg, 'public'), { recursive: true });
  const shots = join(pkg, 'public', 'shots');
  for (const name of await readdir(shots)) {
    if (name !== 'README.md') await rm(join(shots, name), { recursive: true, force: true });
  }
  return pkg;
}

describe('i18n', () => {
  it('tr.json and en.json have the same keys and array lengths', () => {
    expect(keys(en).sort()).toEqual(keys(tr).sort());
  });
});

describe('brand files', () => {
  it('carry no <style> or style= (the CSP has no unsafe-inline)', async () => {
    for (const n of ['renoda-wordmark.svg', 'renoda-wordmark-light.svg', 'renoda-icon.svg']) {
      const svg = await readFile(join(PKG_DIR, 'public', 'brand', n), 'utf8');
      expect(svg, n).not.toMatch(/<style|style=|<script|href=/i);
    }
  });
});

describe('picture credits', () => {
  it('ABO_SHOTS holds exactly the shots whose licence row names ABO', async () => {
    const readme = await readFile(join(PKG_DIR, 'public', 'shots', 'README.md'), 'utf8');
    const rows = [...readme.matchAll(/^\| (\S+)\.(?:avif|webp|png|jpe?g) \|(.*)$/gm)];
    const files = (await readdir(join(PKG_DIR, 'public', 'shots'))).filter(
      (n) => n !== 'README.md',
    );
    expect(rows).toHaveLength(files.length);
    const abo = rows.filter(([, , row]) => /\bABO\b/.test(row!)).map(([, id]) => id);
    expect([...ABO_SHOTS].sort()).toEqual(abo.sort());
  });
});

describe('pages without any shot', () => {
  let pkg: string;
  let r: Rendered;
  beforeAll(async () => {
    pkg = await pkgWithoutShots();
    r = await renderWith({}, pkg);
  });
  afterAll(async () => {
    await r.cleanup();
    await rm(pkg, { recursive: true, force: true });
  });

  it('link each page to its language pair with canonical, hreflang and the language switch', () => {
    const pairs: [string, string, string, string][] = [
      ['index.html', '/', 'en/index.html', '/en/'],
      ['studio.html', '/studio', 'en/studio.html', '/en/studio'],
      ['satici.html', '/satici', 'en/vendors.html', '/en/vendors'],
    ];
    for (const [trFile, trPath, enFile, enPath] of pairs) {
      for (const [file, self, other, lang] of [
        [trFile, trPath, enPath, 'tr'],
        [enFile, enPath, trPath, 'en'],
      ] as const) {
        const html = r.files.get(file)!;
        expect(html).toContain(`<html lang="${lang}">`);
        expect(html).toContain(`<link rel="canonical" href="https://www.renoda.app${self}">`);
        expect(html).toContain(
          `<link rel="alternate" hreflang="tr" href="https://www.renoda.app${trPath}">`,
        );
        expect(html).toContain(
          `<link rel="alternate" hreflang="en" href="https://www.renoda.app${enPath}">`,
        );
        expect(html).toContain(
          `<link rel="alternate" hreflang="x-default" href="https://www.renoda.app${trPath}">`,
        );
        expect(html).toMatch(new RegExp(`<a class="lang" href="${other.replace(/\//g, '\\/')}"`));
      }
    }
  });

  it('render every slot of its page as a labelled placeholder', () => {
    const byPage: Record<string, string[]> = { index: [], studio: [], satici: [] };
    for (const s of SLOTS)
      byPage[s.id.startsWith('H') ? 'index' : s.id.startsWith('S') ? 'studio' : 'satici']!.push(
        s.id,
      );
    for (const [page, ids] of Object.entries(byPage)) {
      for (const lang of ['', 'en/']) {
        const file = lang ? `en/${page === 'satici' ? 'vendors' : page}.html` : `${page}.html`;
        const html = r.files.get(file)!;
        for (const id of ids) expect(html, `${file} ${id}`).toContain(`<b>${id}</b>`);
        expect(html).toContain('shot--placeholder');
        expect(html).not.toContain('<picture');
      }
    }
  });

  it('render the Day/Night toggle with aria-pressed and the night shot hidden', () => {
    const html = r.files.get('index.html')!;
    expect(html).toMatch(/role="group" aria-label="Işık"/);
    expect(html).toContain(
      '<button type="button" aria-pressed="true" data-light="day">Gündüz</button>',
    );
    expect(html).toContain(
      '<button type="button" aria-pressed="false" data-light="night">Gece</button>',
    );
    // The night *shot* (not the Night button) is hidden until the toggle shows it; the day shot is not.
    expect(html).toMatch(/<div class="[^"]*daynight__shot[^"]*"[^>]*\shidden\sdata-light="night">/);
    expect(html).not.toMatch(
      /<div class="[^"]*daynight__shot[^"]*"[^>]*\shidden\sdata-light="day">/,
    );
  });

  it('render an animatic VSL slot with data, controls, transcript and its VTT file, and no voice-over controls', () => {
    for (const [file, vtt] of [
      ['index.html', 'public/vsl/homeowner.tr.vtt'],
      ['en/studio.html', 'public/vsl/studio.en.vtt'],
      ['satici.html', 'public/vsl/vendor.tr.vtt'],
    ] as const) {
      const html = r.files.get(file)!;
      expect(html).toContain('class="vsl vsl--animatic"');
      expect(html).toContain('<script type="application/json" class="vsl__data">');
      expect(html).toContain('<details class="vsl__transcript">');
      expect(html).not.toContain('data-act="mute"');
      expect(html).not.toContain('<audio');
      expect(r.files.get(vtt)).toMatch(/^WEBVTT\n\n1\n00:00:00\.000 --> /);
    }
  });

  it('preload the fonts the first screen needs and ship them under /fonts/', async () => {
    const { readdir } = await import('node:fs/promises');
    const fonts = await readdir(join(r.dir, 'public', 'fonts'));
    expect(fonts.sort()).toEqual([
      'bricolage-grotesque-latin-ext-opsz-normal.woff2',
      'bricolage-grotesque-latin-opsz-normal.woff2',
      'inter-latin-ext-wght-normal.woff2',
      'inter-latin-wght-normal.woff2',
    ]);
    const preloads = (html: string) =>
      [
        ...html.matchAll(
          /<link rel="preload" href="\/fonts\/([^"]+)" as="font" type="font\/woff2" crossorigin>/g,
        ),
      ].map((m) => m[1]);
    expect(preloads(r.files.get('index.html')!)).toHaveLength(4);
    expect(preloads(r.files.get('en/index.html')!)).toEqual([
      'inter-latin-wght-normal.woff2',
      'bricolage-grotesque-latin-opsz-normal.woff2',
    ]);
  });

  it('write a 404 page', () => {
    expect(r.files.get('404.html')).toContain('Sayfa bulunamadı');
  });

  it('carry no picture credit while no credited shot exists', () => {
    for (const f of PAGE_FILES) expect(r.files.get(f), f).not.toContain('class="credit"');
  });

  it('have no og:image while no shot exists', () => {
    for (const f of PAGE_FILES) expect(r.files.get(f), f).not.toContain('og:image');
  });
});

describe('pages with delivered files', () => {
  let pkg: string;
  let r: Rendered;
  beforeAll(async () => {
    // A copy of the package with fixture shots, a voice-over, a screen clip and one real MP4.
    pkg = await pkgWithoutShots();
    const img = (w: number, h: number) =>
      sharp({ create: { width: w, height: h, channels: 3, background: '#a08060' } }).jpeg();
    await img(3000, 1600).toFile(join(pkg, 'public', 'shots', 'H1.jpg'));
    await img(800, 1000).toFile(join(pkg, 'public', 'shots', 'H3.jpg'));
    await img(1600, 1100)
      .png()
      .toFile(join(pkg, 'public', 'shots', 'V2.png'));
    await mkdir(join(pkg, 'public', 'vsl', 'clips'), { recursive: true });
    await writeFile(join(pkg, 'public', 'vsl', 'homeowner.tr.mp3'), 'fake');
    await mkdir(join(pkg, 'public', 'vsl', 'clips'), { recursive: true });
    await writeFile(join(pkg, 'public', 'vsl', 'clips', 'homeowner-assistant.mp4'), 'fake');
    await writeFile(join(pkg, 'public', 'vsl', 'vendor.tr.mp4'), 'fake');
    r = await renderWith({}, pkg);
  });
  afterAll(async () => {
    await r.cleanup();
    await rm(pkg, { recursive: true, force: true });
  });

  it('emit <picture> with AVIF, WebP and JPEG at half and full width, never upscaled', () => {
    const html = r.files.get('index.html')!;
    expect(html).toContain(
      '<source type="image/avif" srcset="/shots/H1-1200.avif 1200w, /shots/H1-2400.avif 2400w"',
    );
    expect(html).toContain(
      '<source type="image/webp" srcset="/shots/H1-1200.webp 1200w, /shots/H1-2400.webp 2400w"',
    );
    expect(html).toMatch(
      /<img src="\/shots\/H1-2400\.jpg" srcset="[^"]+" sizes="[^"]+" width="2400" height="1275" alt="Döşenmiş salon, gündüz ışığı" loading="eager" decoding="async" fetchpriority="high">/,
    );
    // H3 source is 800 px wide: capped at the source, not the 1200 px slot size.
    expect(html).toContain('/shots/H3-400.avif 400w, /shots/H3-800.avif 800w');
    expect(html).toContain('loading="lazy"');
    expect(html).not.toContain('<b>H1</b>');
    expect(html).toContain('<b>H2</b>');
  });

  it('do not ship the originals, only the derived variants', async () => {
    const { readdir } = await import('node:fs/promises');
    const shots = await readdir(join(r.dir, 'public', 'shots'));
    expect(shots).not.toContain('H1.jpg');
    expect(shots).toContain('H1-2400.avif');
    expect(shots).not.toContain('README.md');
  });

  it('write Open Graph crops and tags', () => {
    expect(r.files.get('index.html')).toContain(
      '<meta property="og:image" content="https://www.renoda.app/og/homeowner.jpg">',
    );
    expect(r.files.get('satici.html')).toContain('content="https://www.renoda.app/og/vendor.jpg"');
    expect(r.files.get('index.html')).toContain(
      '<meta name="twitter:card" content="summary_large_image">',
    );
  });

  it('credit the ABO models on every page that shows them, also when only the social preview does', () => {
    // Here the vendor page and its preview use V2, which is not an ABO shot; the Studio page has H1 as its preview only.
    for (const f of VENDOR_FILES) expect(r.files.get(f), f).not.toContain('class="credit"');
    expect(r.files.get('studio.html')).not.toContain('/shots/');
    for (const f of ['index.html', 'en/index.html', 'studio.html', 'en/studio.html']) {
      const html = r.files.get(f)!;
      const [credit] = html.match(/<p class="credit">.*?<\/p>/) ?? [];
      expect(credit, f).toBeDefined();
      expect(credit, f).toContain('Amazon.com');
      expect(credit, f).toContain(
        '<a href="https://amazon-berkeley-objects.s3.amazonaws.com/index.html">Amazon Berkeley Objects</a>',
      );
      expect(credit, f).toMatch(
        /<a href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/" rel="license">CC BY 4\.0<\/a>/,
      );
      // The change note, and never as something to buy.
      expect(credit, f).toContain(f.startsWith('en/') ? 'simplified' : 'sadeleştirildi');
      expect(credit, f).toContain(f.startsWith('en/') ? 'not for sale' : 'satışta değildir');
    }
  });

  it('play the voice-over and screen clips when delivered', () => {
    const html = r.files.get('index.html')!;
    expect(html).toContain(
      '<audio class="vsl__audio" src="/vsl/homeowner.tr.mp3" preload="none"></audio>',
    );
    expect(html).toContain('data-act="mute"');
    expect(html).toContain(
      '<video class="vsl__media" src="/vsl/clips/homeowner-assistant.mp4" muted playsinline preload="none">',
    );
    expect(r.files.get('en/index.html')).not.toContain('<audio');
  });

  it('swap the slot to a plain <video> with captions when the real MP4 exists, without the animatic', () => {
    const html = r.files.get('satici.html')!;
    // The vendor script opens on a lifestyle placeholder, so there is no poster image.
    expect(html).toContain(
      '<video class="vsl__video" controls preload="none" playsinline aria-label="Tanıtım videosu">',
    );
    expect(html).toContain('<source src="/vsl/vendor.tr.mp4" type="video/mp4">');
    expect(html).toContain(
      '<track kind="captions" src="/vsl/vendor.tr.vtt" srclang="tr" label="Türkçe" default>',
    );
    expect(html).not.toContain('vsl--animatic');
    expect(html).not.toContain('vsl__data');
    expect(r.files.get('en/vendors.html')).toContain('vsl--animatic');
  });
});
