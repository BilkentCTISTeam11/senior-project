import { Controller, Get, Header } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { familyCanonicals } from './product-families.query';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_VENDOR_INPUT } from './public-where';
import { NOT_CEILING_RECESS_INPUT } from './recess';

/** Public pages of the web client that belong in a sitemap (router.tsx). Private areas are never listed. */
export const SITEMAP_STATIC_PATHS = ['/', '/search', '/map', '/credits', '/privacy'];
const PRIVATE_PREFIXES = ['/api/', '/docs', '/admin', '/vendor', '/share/', '/embed/', '/rooms', '/homes', '/buildings', '/dev/'];

/**
 * SEO-02: AI search and user-initiated retrieval agents (they cite and link the page). Names as their operators document them
 * (checked 2026-11-22): developers.openai.com/api/docs/bots, support.claude.com/en/articles/8896518, docs.perplexity.ai/guides/bots.
 */
export const AI_SEARCH_AGENTS = ['OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User'];

/**
 * SEO-02: crawlers (or robots.txt tokens) that collect content for model training, kept out unless SEO_AI_TRAINING=true.
 * GPTBot (OpenAI), ClaudeBot (Anthropic), Google-Extended (developers.google.com common crawlers), CCBot (commoncrawl.org/ccbot),
 * Applebot-Extended (support.apple.com/en-us/119829), meta-externalagent (developers.facebook.com web-crawlers). Bytespider
 * (ByteDance) has no operator documentation; the token is the one its user agent string carries.
 */
export const AI_TRAINING_AGENTS = ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended', 'Bytespider', 'meta-externalagent'];

/**
 * SEO-01/02: crawl policy. Until launch (SEO_INDEXING=false) every crawler is kept out of the whole site. After launch a crawler
 * obeys only the most specific group naming it (RFC 9309), so the AI search group repeats the private disallows.
 */
export function robotsTxt(indexing: boolean, base: string, aiTraining = false): string {
  if (!indexing) return 'User-agent: *\nDisallow: /\n';
  const open = ['Allow: /', ...PRIVATE_PREFIXES.map((p) => `Disallow: ${p}`)];
  return [
    'User-agent: *',
    ...open,
    '',
    ...AI_SEARCH_AGENTS.map((a) => `User-agent: ${a}`),
    ...open,
    '',
    ...(aiTraining ? [] : [...AI_TRAINING_AGENTS.map((a) => `User-agent: ${a}`), 'Disallow: /', '']),
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export interface SitemapEntry {
  path: string;
  lastmod?: Date | null;
}

/** sitemaps.org 0.9; at most 50,000 URLs per file (the catalogue is far below that). */
export function sitemapXml(base: string, entries: SitemapEntry[]): string {
  const urls = entries
    .slice(0, 50_000)
    .map((e) => `  <url><loc>${esc(base + e.path)}</loc>${e.lastmod ? `<lastmod>${e.lastmod.toISOString().slice(0, 10)}</lastmod>` : ''}</url>`);
  const body = urls.length ? `${urls.join('\n')}\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}</urlset>\n`;
}

/** SEO-01: /robots.txt and /sitemap.xml (Caddy rewrites both to these routes). Public, cacheable, no personal data. */
@ApiExcludeController()
@Controller('seo')
export class SeoController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  private base(): string {
    return this.config.webUrl.replace(/\/+$/, '');
  }

  private indexing(): boolean {
    return Boolean(this.config.get('SEO_INDEXING'));
  }

  @Public()
  @Get('robots.txt')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  robots(): string {
    return robotsTxt(this.indexing(), this.base(), Boolean(this.config.get('SEO_AI_TRAINING')));
  }

  @Public()
  @Get('sitemap.xml')
  @Header('Content-Type', 'application/xml; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  async sitemap(): Promise<string> {
    if (!this.indexing()) return sitemapXml(this.base(), []);
    // The product page's own visibility, so the sitemap never lists a 404.
    const visible = { ...PUBLIC_PRODUCT_INPUT, ...(this.config.get('RECESS_ENABLED') ? {} : NOT_CEILING_RECESS_INPUT) };
    const [products, vendors, canonicals] = await Promise.all([
      this.prisma.product.findMany({
        where: visible,
        select: { id: true, slug: true, updatedAt: true },
        orderBy: { slug: 'asc' },
        take: 45_000,
      }),
      this.prisma.vendorProfile.findMany({
        where: PUBLIC_VENDOR_INPUT,
        select: { slug: true, updatedAt: true },
        orderBy: { slug: 'asc' },
      }),
      familyCanonicals(this.prisma, visible),
    ]);
    return sitemapXml(this.base(), [
      ...SITEMAP_STATIC_PATHS.map((path) => ({ path })),
      ...vendors.filter((v) => v.slug).map((v) => ({ path: `/v/${encodeURIComponent(String(v.slug))}`, lastmod: v.updatedAt })),
      // CV2-05v-8 §3.3: a family is listed once, by its canonical member.
      ...products.flatMap((p) => {
        const family = canonicals.get(p.id);
        if (family && family.slug !== p.slug) return [];
        return [{ path: `/p/${encodeURIComponent(p.slug)}`, lastmod: family?.lastmod ?? p.updatedAt }];
      }),
    ]);
  }
}
