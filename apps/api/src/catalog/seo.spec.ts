import { describe, expect, it } from 'vitest';
import { AI_SEARCH_AGENTS, AI_TRAINING_AGENTS, robotsTxt, sitemapXml, SITEMAP_STATIC_PATHS } from './seo.controller';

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

/** robots.txt groups as { agents, rules } (RFC 9309: consecutive User-agent lines open one group). */
function groups(txt: string): { agents: string[]; rules: string[] }[] {
  const out: { agents: string[]; rules: string[] }[] = [];
  let cur: { agents: string[]; rules: string[] } | null = null;
  for (const line of txt.split('\n')) {
    const [k, ...rest] = line.split(':');
    const v = rest.join(':').trim();
    if (k === 'User-agent') {
      if (!cur || cur.rules.length) out.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v);
    } else if (cur && (k === 'Allow' || k === 'Disallow')) cur.rules.push(`${k}: ${v}`);
  }
  return out;
}
const groupOf = (txt: string, agent: string) => groups(txt).find((g) => g.agents.includes(agent));

describe('SEO-02 robots.txt AI policy', () => {
  const base = 'https://renoda.app';

  it('pre-launch output is unchanged whatever SEO_AI_TRAINING says', () => {
    expect(robotsTxt(false, base, true)).toBe('User-agent: *\nDisallow: /\n');
  });

  it('allows AI search/retrieval agents with the same private disallows as everyone', () => {
    const txt = robotsTxt(true, base);
    const all = groupOf(txt, '*')!;
    for (const a of ['OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User']) {
      expect(AI_SEARCH_AGENTS).toContain(a);
      expect(groupOf(txt, a)!.rules).toEqual(all.rules);
    }
    expect(all.rules).toContain('Disallow: /admin');
  });

  it('disallows the training crawlers by default', () => {
    const txt = robotsTxt(true, base);
    for (const a of ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended', 'Bytespider', 'meta-externalagent']) {
      expect(AI_TRAINING_AGENTS).toContain(a);
      expect(groupOf(txt, a)!.rules).toEqual(['Disallow: /']);
    }
    expect(txt).toContain('Sitemap: https://renoda.app/sitemap.xml');
  });

  it('SEO_AI_TRAINING=true drops the training group (they follow User-agent: *)', () => {
    const txt = robotsTxt(true, base, true);
    for (const a of AI_TRAINING_AGENTS) expect(groupOf(txt, a)).toBeUndefined();
    expect(txt).not.toMatch(/^Disallow: \/$/m);
    expect(groupOf(txt, 'OAI-SearchBot')).toBeDefined();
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
