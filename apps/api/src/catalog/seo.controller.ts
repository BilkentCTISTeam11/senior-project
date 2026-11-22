import { Controller, Get, Header } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';

/** Public pages of the web client that belong in a sitemap (router.tsx). Private areas are never listed. */
export const SITEMAP_STATIC_PATHS = ['/', '/search', '/map', '/credits', '/privacy'];
const PRIVATE_PREFIXES = ['/api/', '/docs', '/admin', '/vendor', '/share/', '/embed/', '/rooms', '/homes', '/buildings', '/dev/'];

/** SEO-01: crawl policy. Until launch (SEO_INDEXING=false) every crawler is kept out of the whole site. */
export function robotsTxt(indexing: boolean, base: string): string {
  if (!indexing) return 'User-agent: *\nDisallow: /\n';
  return ['User-agent: *', 'Allow: /', ...PRIVATE_PREFIXES.map((p) => `Disallow: ${p}`), '', `Sitemap: ${base}/sitemap.xml`, ''].join('\n');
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
    return robotsTxt(this.indexing(), this.base());
  }

  @Public()
  @Get('sitemap.xml')
  @Header('Content-Type', 'application/xml; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  async sitemap(): Promise<string> {
    if (!this.indexing()) return sitemapXml(this.base(), []);
    const [products, vendors] = await Promise.all([
      this.prisma.product.findMany({
        where: { status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' } },
        select: { slug: true, updatedAt: true },
        orderBy: { slug: 'asc' },
        take: 45_000,
      }),
      this.prisma.vendorProfile.findMany({
        where: { status: 'APPROVED' },
        select: { slug: true, updatedAt: true },
        orderBy: { slug: 'asc' },
      }),
    ]);
    return sitemapXml(this.base(), [
      ...SITEMAP_STATIC_PATHS.map((path) => ({ path })),
      ...vendors.filter((v) => v.slug).map((v) => ({ path: `/v/${encodeURIComponent(String(v.slug))}`, lastmod: v.updatedAt })),
      ...products.map((p) => ({ path: `/p/${encodeURIComponent(p.slug)}`, lastmod: p.updatedAt })),
    ]);
  }
}
