import { ABO_ATTRIBUTION } from '@keyif/catalog-manifest/display-only';
import { Controller, Get, Param, Res, ServiceUnavailableException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { IMPORT_VENDOR_SELECT, isPriceIndicative } from './price-indicative';
import { DISPLAY_ONLY_PRODUCT_SELECT, isDisplayOnly } from './display-only';
import { familyCanonicals, newestGroupIds } from './product-families.query';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_VENDOR_INPUT } from './public-where';
import { NOT_CEILING_RECESS_INPUT } from './recess';
import {
  availabilityOf,
  isSpaShell,
  ratingOf,
  renderNotFoundPage,
  renderProductPage,
  renderVendorPage,
  SpaTemplateError,
  type SeoCategory,
  type SeoProductPage,
  type SeoVendorPage,
} from './seo-pages';
import { resolveVisibleProduct } from './slug-redirect';

/** Owner decision: a few minutes of price staleness is accepted for a cacheable page (Cloudflare and browsers). */
export const SEO_PAGE_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=300';
/** A miss is cached briefly only, so a product published a moment later is not hidden for long. */
export const SEO_NOT_FOUND_CACHE_CONTROL = 'public, max-age=60';

/**
 * Helmet's API headers that the static SPA (Caddy file_server) never sends. A CSP of `default-src 'self'` would block the CDN
 * images, models and map tiles the SPA loads; the Cross-Origin-* and Origin-Agent-Cluster ones change how the page may open
 * popups and share its agent cluster. Caddy adds the site's own security headers to this response like to every other.
 */
const HELMET_ONLY_HEADERS = [
  'Content-Security-Policy',
  'Cross-Origin-Opener-Policy',
  'Cross-Origin-Resource-Policy',
  'Cross-Origin-Embedder-Policy',
  'Origin-Agent-Cluster',
  'Referrer-Policy',
  'X-Frame-Options',
  'X-DNS-Prefetch-Control',
  'X-Download-Options',
  'X-Permitted-Cross-Domain-Policies',
  'X-XSS-Protection',
];

type FetchLike = (url: string, init: { redirect: 'manual'; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

/**
 * The SPA's `index.html`, fetched from the web container and kept for `ttlMs` (it changes only on a deploy). One fetch at a
 * time; a failed refresh keeps serving the previous copy. Without any copy the request fails with 503 and Caddy serves the SPA.
 */
export class SpaShell {
  private cached: { html: string; at: number } | null = null;
  private inflight: Promise<string> | null = null;

  constructor(
    private readonly url: string,
    private readonly fetchFn: FetchLike = fetch as unknown as FetchLike,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
    private readonly timeoutMs = 2_000,
  ) {}

  async get(): Promise<string> {
    if (this.cached && this.now() - this.cached.at < this.ttlMs) return this.cached.html;
    this.inflight ??= this.refresh().finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async refresh(): Promise<string> {
    try {
      const res = await this.fetchFn(this.url, { redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) });
      const html = res.status === 200 ? await res.text() : '';
      if (!isSpaShell(html)) throw new Error(`unexpected SPA shell (status ${res.status})`);
      this.cached = { html, at: this.now() };
      return html;
    } catch (e) {
      if (this.cached) return this.cached.html;
      throw new ServiceUnavailableException({ code: 'SPA_SHELL_UNAVAILABLE', message: (e as Error).message });
    }
  }
}

/** Category path root first, cut at the first HIDDEN category (it and everything under it leave the public tree). */
type CatRow = { slug: string; name: string; status: string; parent?: CatRow | null };
export function categoryPath(leaf: CatRow): SeoCategory[] {
  const chain: CatRow[] = [];
  for (let c: CatRow | null | undefined = leaf; c && chain.length < 3; c = c.parent) chain.unshift(c);
  const out: SeoCategory[] = [];
  for (const c of chain) {
    if (c.status !== 'ACTIVE') break;
    out.push({ slug: c.slug, name: c.name });
  }
  return out;
}

const CATEGORY_SELECT = { slug: true, name: true, status: true } as const;

/**
 * SEO-02: server-rendered `/p/:slug` and `/v/:slug` (Caddy rewrites them to these routes and falls back to the plain SPA when
 * this fails). Public, no viewer input of any kind (no user, cookie or User-Agent): every client gets the same bytes.
 */
@ApiExcludeController()
@Controller('seo/pages')
export class SeoPagesController {
  private readonly shell: SpaShell;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {
    this.shell = new SpaShell(this.config.get('SEO_SPA_INDEX_URL'));
  }

  private base(): string {
    return this.config.webUrl.replace(/\/+$/, '');
  }

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('p/:slug')
  async product(@Param('slug') slug: string, @Res() res: Response): Promise<void> {
    const template = await this.shell.get();
    const page = await this.loadProduct(slug);
    this.send(res, template, page && ((t) => renderProductPage(t, this.base(), page)));
  }

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('v/:slug')
  async vendor(@Param('slug') slug: string, @Res() res: Response): Promise<void> {
    const template = await this.shell.get();
    const page = await this.loadVendor(slug);
    this.send(res, template, page && ((t) => renderVendorPage(t, this.base(), page)));
  }

  private send(res: Response, template: string, render: ((t: string) => string) | null): void {
    let html: string;
    try {
      html = render ? render(template) : renderNotFoundPage(template);
    } catch (e) {
      if (e instanceof SpaTemplateError) throw new ServiceUnavailableException({ code: 'SPA_SHELL_UNAVAILABLE', message: e.message });
      throw e;
    }
    for (const h of HELMET_ONLY_HEADERS) res.removeHeader(h);
    res
      .status(render ? 200 : 404)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', render ? SEO_PAGE_CACHE_CONTROL : SEO_NOT_FOUND_CACHE_CONTROL)
      .send(html);
  }

  /** The product detail's visibility rules (detailBySlug): live or former slug, public, the recess gate. No view is recorded. */
  async loadProduct(slug: string): Promise<SeoProductPage | null> {
    const resolved = await resolveVisibleProduct(this.prisma, slug);
    if (!resolved) return null;
    const visible = { ...PUBLIC_PRODUCT_INPUT, ...(this.config.get('RECESS_ENABLED') ? {} : NOT_CEILING_RECESS_INPUT) };
    const p = await this.prisma.product.findFirst({
      where: { id: resolved.id, ...visible },
      select: {
        slug: true,
        name: true,
        description: true,
        brand: true,
        kind: true,
        isBundle: true,
        price: true,
        currency: true,
        stock: true,
        leadTimeDays: true,
        width: true,
        depth: true,
        height: true,
        materials: true,
        colours: true,
        averageScore: true,
        reviewCount: true,
        surface: { select: { priceUnit: true } },
        configTemplate: { select: { productId: true } },
        images: { orderBy: { sortOrder: 'asc' }, take: 5, select: { url: true, width: true, height: true } },
        variants: { select: { available: true, stock: true, leadTimeDays: true } },
        // Public name and slug only: no contact fields of the vendor ever reach this page.
        vendor: { select: { slug: true, companyName: true, ...IMPORT_VENDOR_SELECT } },
        ...DISPLAY_ONLY_PRODUCT_SELECT,
        category: { select: { ...CATEGORY_SELECT, parent: { select: { ...CATEGORY_SELECT, parent: { select: CATEGORY_SELECT } } } } },
      },
    });
    if (!p) return null;
    const family = await this.prisma.productFamilyMember.findUnique({ where: { productId: resolved.id }, select: { familyId: true } });
    const canonical = family ? (await familyCanonicals(this.prisma, visible, family.familyId)).get(resolved.id) : undefined;
    const price = p.configTemplate || !p.price.greaterThan(0) ? null : p.price.toFixed(2);
    const unit = p.kind === 'SURFACE' ? p.surface?.priceUnit : undefined;
    const units = p.variants.length ? p.variants : [{ available: true, stock: p.stock, leadTimeDays: p.leadTimeDays }];
    return {
      slug: p.slug,
      ...(canonical && canonical.slug !== p.slug ? { canonicalSlug: canonical.slug } : {}),
      name: p.name,
      description: p.description,
      brand: p.brand,
      categories: categoryPath(p.category),
      images: p.images,
      price,
      currency: p.currency,
      priceIndicative: isPriceIndicative(p.vendor),
      displayOnly: isDisplayOnly(p),
      photoCredit: (p.catalogSourceProduct ?? p.catalogSourceModel?.sourceProduct)?.source === 'abo' ? ABO_ATTRIBUTION : null,
      ...(unit === 'M2' ? { unitCode: 'MTK' as const } : unit === 'LITRE' ? { unitCode: 'LTR' as const } : {}),
      availability: availabilityOf(units),
      materials: p.materials,
      colours: p.colours,
      dimensions: p.kind === 'OBJECT' && !p.isBundle ? { width: p.width, depth: p.depth, height: p.height } : null,
      rating: ratingOf(Number(p.averageScore), p.reviewCount),
      vendor: { slug: p.vendor.slug, name: p.vendor.companyName },
    };
  }

  /** The public vendor profile's rules (VendorsPublicController.profile): APPROVED, its 48 newest families. Never contact data. */
  async loadVendor(slug: string): Promise<SeoVendorPage | null> {
    const v = await this.prisma.vendorProfile.findFirst({
      where: { slug, ...PUBLIC_VENDOR_INPUT },
      select: { id: true, slug: true, companyName: true, description: true, logoUrl: true, coverUrl: true, averageRating: true, ratingCount: true },
    });
    if (!v) return null;
    const ids = await newestGroupIds(this.prisma, { extra: Prisma.sql`p.vendor_id = ${v.id}`, limit: 48 });
    const rows = ids.length
      ? await this.prisma.product.findMany({ where: { id: { in: ids }, ...PUBLIC_PRODUCT_INPUT }, select: { id: true, slug: true, name: true } })
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      slug: v.slug,
      name: v.companyName,
      description: v.description,
      logoUrl: v.logoUrl,
      coverUrl: v.coverUrl,
      rating: ratingOf(Number(v.averageRating), v.ratingCount),
      products: ids.flatMap((id) => {
        const r = byId.get(id);
        return r ? [{ slug: r.slug, name: r.name }] : [];
      }),
    };
  }
}
