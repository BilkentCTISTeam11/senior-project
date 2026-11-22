import { describe, expect, it } from 'vitest';
import { robotsTxt, sitemapXml, SITEMAP_STATIC_PATHS } from './seo.controller';

describe('SEO-01 robots.txt', () => {
  it('keeps every crawler out until launch', () => {
    expect(robotsTxt(false, 'https://renoda.app')).toBe('User-agent: *\nDisallow: /\n');
  });

  it('allows the public site, hides private areas and points to the sitemap after launch', () => {
    const txt = robotsTxt(true, 'https://renoda.app');
    expect(txt).toContain('Allow: /');
    expect(txt).toContain('Disallow: /admin');
    expect(txt).toContain('Disallow: /api/');
    expect(txt).toContain('Sitemap: https://renoda.app/sitemap.xml');
  });
});

describe('SEO-01 sitemap.xml', () => {
  it('is a valid empty urlset when indexing is off', () => {
    const xml = sitemapXml('https://renoda.app', []);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).not.toContain('<url>');
  });

  it('lists absolute, escaped URLs with dates', () => {
    const xml = sitemapXml('https://renoda.app', [
      { path: '/' },
      { path: "/p/a&b'c", lastmod: new Date('2026-11-20T10:00:00Z') },
    ]);
    expect(xml).toContain('<loc>https://renoda.app/</loc>');
    expect(xml).toContain('<loc>https://renoda.app/p/a&amp;b&apos;c</loc><lastmod>2026-11-20</lastmod>');
  });

  it('never lists private areas among the static pages', () => {
    for (const p of SITEMAP_STATIC_PATHS) expect(p).not.toMatch(/^\/(admin|vendor|api|rooms|homes|share|embed)/);
  });
});
