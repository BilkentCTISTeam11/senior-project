import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import helmet from 'helmet';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  availabilityOf,
  escHtml,
  jsonLdScript,
  offersJsonLd,
  productJsonLd,
  renderNotFoundPage,
  renderProductPage,
  renderSpa,
  renderVendorPage,
  SpaTemplateError,
  type SeoOffer,
  type SeoProductPage,
} from './seo-pages';
import { categoryPath, SEO_PAGE_CACHE_CONTROL, SeoPagesController, SpaShell } from './seo-pages.controller';

const BASE = 'https://renoda.app';
// The shape of the Vite build's index.html (apps/web/index.html after `vite build`).
const SHELL = `<!doctype html>
<html lang="tr">
  <head>
    <meta charset="UTF-8" />
    <title>Renoda</title>
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-abc123.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const product = (over: Partial<SeoProductPage> = {}): SeoProductPage => ({
  slug: 'oslo-koltuk',
  name: 'Oslo Koltuk',
  description: 'Rahat üçlü koltuk.',
  brand: 'Oslo',
  categories: [
    { slug: 'oturma', name: 'Oturma' },
    { slug: 'koltuk', name: 'Koltuk' },
  ],
  images: [{ url: 'https://cdn.renoda.app/p/1.jpg', width: 1200, height: 800 }],
  price: '12999.90',
  currency: 'TRY',
  priceIndicative: false,
  displayOnly: false,
  photoCredit: null,
  availability: 'InStock',
  materials: ['kumaş'],
  colours: ['gri'],
  dimensions: { width: 2.1, depth: 0.9, height: 0.8 },
  rating: null,
  vendor: { slug: 'ev-mobilya', name: 'Ev Mobilya' },
  ...over,
});

/** All JSON-LD blocks of a page, parsed (the \u escapes are valid JSON). */
const jsonLd = (html: string): Record<string, unknown>[] =>
  [...html.matchAll(/<script type="application\/ld\+json" data-seo>([\s\S]*?)<\/script>/g)].flatMap(
    (m) => (JSON.parse(m[1]!) as { '@graph': Record<string, unknown>[] })['@graph'],
  );
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed JSON-LD, navigated freely in assertions
type Json = Record<string, any>;
const node = (html: string, type: string) => jsonLd(html).find((n) => n['@type'] === type) as Json | undefined;

describe('SEO-02 escaping', () => {
  it('JSON-LD can never close its script element, and stays the same JSON', () => {
    const name = '</script><script>alert("x")</script> &  ';
    const tag = jsonLdScript({ name });
    expect(tag.match(/<\/script>/g)).toHaveLength(1);
    expect(tag).not.toContain('<script>alert');
    const json = tag.slice('<script type="application/ld+json" data-seo>'.length, -'</script>'.length);
    expect(JSON.parse(json)).toEqual({ name });
  });

  it('escapes quotes and markup in attributes and text', () => {
    expect(escHtml(`a"b'c<d>&`)).toBe('a&quot;b&#39;c&lt;d&gt;&amp;');
    const html = renderProductPage(SHELL, BASE, product({ name: `Koltuk "Lüks" <b>$&$1</b>`, description: '' }));
    expect(html).toContain('<title>Koltuk &quot;Lüks&quot; &lt;b&gt;$&amp;$1&lt;/b&gt; | Ev Mobilya | Renoda</title>');
    expect(html).toContain('<meta property="og:title" content="Koltuk &quot;Lüks&quot; &lt;b&gt;$&amp;$1&lt;/b&gt; | Ev Mobilya | Renoda" data-seo />');
    expect(html).toContain('<h1>Koltuk &quot;Lüks&quot; &lt;b&gt;$&amp;$1&lt;/b&gt;</h1>');
    expect(html).not.toContain('<b>');
    expect(node(html, 'Product')!.name).toBe(`Koltuk "Lüks" <b>$&$1</b>`);
  });
});

describe('SEO-02 product page', () => {
  const html = renderProductPage(SHELL, BASE, product());

  it('keeps the SPA shell (bundle, stylesheet) and fills head and #root once', () => {
    expect(html).toContain('<script type="module" crossorigin src="/assets/index-abc123.js"></script>');
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).toContain('<title>Oslo Koltuk | Ev Mobilya | Renoda</title>');
    expect(html).toContain('<meta name="description" content="Rahat üçlü koltuk." data-seo />');
    expect(html).toContain('<link rel="canonical" href="https://renoda.app/p/oslo-koltuk" data-seo />');
    expect(html).toContain('<meta property="og:image" content="https://cdn.renoda.app/p/1.jpg" data-seo />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" data-seo />');
    expect(html).toMatch(/<div id="root"><main [^>]*>.*<h1>Oslo Koltuk<\/h1>.*<\/main><\/div>/s);
    expect(html).toContain('Fiyat: ₺12.999,90');
    expect(html).toContain('<a href="/v/ev-mobilya">Ev Mobilya</a>');
    expect(html).toContain('<a href="/search?category=koltuk">Koltuk</a>');
    expect(html).not.toContain('noindex');
  });

  it('Product with one Offer: price string, TRY, availability, the vendor as seller', () => {
    const p = node(html, 'Product')!;
    expect(p.offers).toEqual({
      '@type': 'Offer',
      url: 'https://renoda.app/p/oslo-koltuk',
      price: '12999.90',
      priceCurrency: 'TRY',
      availability: 'https://schema.org/InStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@type': 'Store', '@id': 'https://renoda.app/v/ev-mobilya#store', name: 'Ev Mobilya', url: 'https://renoda.app/v/ev-mobilya' },
    });
    expect(p.image).toEqual(['https://cdn.renoda.app/p/1.jpg']);
    expect(p.brand).toEqual({ '@type': 'Brand', name: 'Oslo' });
    expect(p.category).toBe('Oturma > Koltuk');
    expect(p.width).toEqual({ '@type': 'QuantitativeValue', value: 2.1, unitCode: 'MTR' });
  });

  it('BreadcrumbList follows the category path', () => {
    expect(node(html, 'BreadcrumbList')!.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'Ana sayfa', item: 'https://renoda.app/' },
      { '@type': 'ListItem', position: 2, name: 'Oturma', item: 'https://renoda.app/search?category=oturma' },
      { '@type': 'ListItem', position: 3, name: 'Koltuk', item: 'https://renoda.app/search?category=koltuk' },
      { '@type': 'ListItem', position: 4, name: 'Oslo Koltuk', item: 'https://renoda.app/p/oslo-koltuk' },
    ]);
  });

  it('site-wide Organization and WebSite with a ?q= SearchAction', () => {
    expect(node(html, 'Organization')).toMatchObject({ name: 'Renoda', url: 'https://renoda.app/' });
    expect(node(html, 'WebSite')!.potentialAction).toEqual({
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: 'https://renoda.app/search?q={search_term_string}' },
      'query-input': 'required name=search_term_string',
    });
  });

  it('no AggregateRating without reviews; one from the real numbers when there are', () => {
    expect(JSON.stringify(jsonLd(html))).not.toMatch(/AggregateRating|"Review"/);
    const rated = productJsonLd(BASE, product({ rating: { average: 4.25, count: 8 } }));
    expect(rated.aggregateRating).toEqual({ '@type': 'AggregateRating', ratingValue: 4.25, reviewCount: 8, bestRating: 5, worstRating: 1 });
  });

  it('no Offer for an importer estimate ("Tahmini") or a product without a price', () => {
    const est = renderProductPage(SHELL, BASE, product({ priceIndicative: true }));
    expect(node(est, 'Product')!.offers).toBeUndefined();
    expect(est).toContain('Tahmini fiyat: ₺12.999,90');
    expect(est).not.toContain('product:price:amount');
    expect(productJsonLd(BASE, product({ price: null })).offers).toBeUndefined();
  });

  it('S5: a display product has no Offer and shows the display label instead of a price', () => {
    const shown = renderProductPage(SHELL, BASE, product({ priceIndicative: true, displayOnly: true }));
    expect(node(shown, 'Product')!.offers).toBeUndefined();
    expect(shown).toContain('Gösterim ürünü · satışta değil');
    expect(shown).not.toContain('Tahmini fiyat');
    expect(shown).not.toContain('product:price:amount');
    // The source arm alone (a non-import vendor) never emits an Offer either.
    expect(productJsonLd(BASE, product({ displayOnly: true })).offers).toBeUndefined();
  });

  it('GENEL-16: a display product has no social preview picture and no stock text, and its photo is credited', () => {
    const shown = renderProductPage(SHELL, BASE, product({ priceIndicative: true, displayOnly: true, photoCredit: 'Amazon.com — CC BY 4.0' }));
    expect(shown).not.toMatch(/og:image|twitter:image/);
    expect(shown).toContain('<meta name="twitter:card" content="summary" data-seo />');
    expect(shown).toContain('<meta property="og:type" content="website" data-seo />');
    expect(shown).not.toContain('<p>Stokta</p>');
    expect(shown).toContain('<img src="https://cdn.renoda.app/p/1.jpg"');
    expect(shown).toContain('Fotoğraf: Amazon.com — CC BY 4.0, değiştirildi');
    expect(shown).toContain('<a href="https://creativecommons.org/licenses/by/4.0/">');
    expect(shown).toContain('<a href="/credits">Lisanslar ve katkılar</a>');
    // Every other product keeps its preview picture and stock text and has no credit line.
    expect(html).toContain('og:image');
    expect(html).toContain('<p>Stokta</p>');
    expect(html).not.toContain('/credits');
  });

  it('a surface finish carries its unit price', () => {
    const p = productJsonLd(BASE, product({ unitCode: 'MTK', dimensions: null }));
    expect((p.offers as Json).priceSpecification).toEqual({
      '@type': 'UnitPriceSpecification',
      price: '12999.90',
      priceCurrency: 'TRY',
      referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: 'MTK' },
    });
    expect(p.width).toBeUndefined();
  });

  it('falls back to a Turkish description when the product has none', () => {
    const h = renderProductPage(SHELL, BASE, product({ description: '  ' }));
    expect(h).toContain('content="Oslo Koltuk, Ev Mobilya mağazasından (Fiyat: ₺12.999,90). Renoda&#39;da inceleyin');
    expect(h).not.toContain('<p></p>');
    expect(node(h, 'Product')!.description).toBeUndefined();
  });

  it('refuses a shell without its markers (Caddy then serves the plain SPA)', () => {
    expect(() => renderSpa('<html><body>no root</body></html>', { title: 't', description: 'd', canonical: null, ogType: 'website', image: null }, null)).toThrow(SpaTemplateError);
  });
});

describe('SEO-02 offers and availability', () => {
  const offer = (price: string, seller: string): SeoOffer => ({
    price,
    currency: 'TRY',
    availability: 'InStock',
    url: `${BASE}/p/x`,
    seller: { name: seller, url: `${BASE}/v/${seller}` },
  });

  it('one offer is an Offer; several (future "diğer satıcılar") an AggregateOffer', () => {
    expect(offersJsonLd([])).toBeUndefined();
    expect(offersJsonLd([offer('10.00', 'a')])!['@type']).toBe('Offer');
    const agg = offersJsonLd([offer('120.00', 'a'), offer('99.50', 'b')])!;
    expect(agg).toMatchObject({ '@type': 'AggregateOffer', priceCurrency: 'TRY', lowPrice: '99.50', highPrice: '120.00', offerCount: 2 });
    expect((agg.offers as unknown[]).length).toBe(2);
  });

  it('availability from stock, variants and lead time', () => {
    expect(availabilityOf([{ available: true, stock: null, leadTimeDays: null }])).toBe('InStock');
    expect(availabilityOf([{ available: true, stock: 3, leadTimeDays: null }])).toBe('InStock');
    expect(availabilityOf([{ available: true, stock: 0, leadTimeDays: null }])).toBe('OutOfStock');
    expect(availabilityOf([{ available: true, stock: 0, leadTimeDays: 14 }])).toBe('BackOrder');
    expect(availabilityOf([{ available: false, stock: 5, leadTimeDays: null }, { available: true, stock: 2, leadTimeDays: null }])).toBe('InStock');
    expect(availabilityOf([{ available: false, stock: null, leadTimeDays: null }])).toBe('OutOfStock');
  });

  it('category path stops at the first hidden category', () => {
    const leaf = { slug: 'c', name: 'C', status: 'ACTIVE', parent: { slug: 'b', name: 'B', status: 'HIDDEN', parent: { slug: 'a', name: 'A', status: 'ACTIVE', parent: null } } };
    expect(categoryPath(leaf)).toEqual([{ slug: 'a', name: 'A' }]);
  });
});

describe('SEO-02 vendor and not-found pages', () => {
  it('vendor store: Store JSON-LD, product links, no contact data', () => {
    const html = renderVendorPage(SHELL, BASE, {
      slug: 'ev-mobilya',
      name: 'Ev Mobilya',
      description: 'Ankara mobilya mağazası.',
      logoUrl: 'https://cdn.renoda.app/v/logo.png',
      coverUrl: null,
      rating: null,
      products: [{ slug: 'oslo-koltuk', name: 'Oslo Koltuk' }],
    });
    expect(node(html, 'Store')).toEqual({
      '@type': 'Store',
      '@id': 'https://renoda.app/v/ev-mobilya#store',
      name: 'Ev Mobilya',
      url: 'https://renoda.app/v/ev-mobilya',
      description: 'Ankara mobilya mağazası.',
      logo: 'https://cdn.renoda.app/v/logo.png',
      image: 'https://cdn.renoda.app/v/logo.png',
    });
    expect(html).toContain('<li><a href="/p/oslo-koltuk">Oslo Koltuk</a></li>');
    expect(html).toContain('<link rel="canonical" href="https://renoda.app/v/ev-mobilya" data-seo />');
  });

  it('not found: the untouched #root, noindex, no canonical', () => {
    const html = renderNotFoundPage(SHELL);
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('<meta name="robots" content="noindex" data-seo />');
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain('application/ld+json');
  });
});

describe('SEO-02 SPA shell cache', () => {
  it('fetches once per TTL, keeps the old copy when a refresh fails, and fails without any copy', async () => {
    let t = 0;
    const fetchFn = vi.fn().mockResolvedValue({ status: 200, text: async () => SHELL });
    const shell = new SpaShell('http://web/index.html', fetchFn, 60_000, () => t);
    expect(await shell.get()).toBe(SHELL);
    t = 30_000;
    await shell.get();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    t = 61_000;
    fetchFn.mockRejectedValueOnce(new Error('down'));
    expect(await shell.get()).toBe(SHELL);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });

    const empty = new SpaShell('http://web/index.html', vi.fn().mockResolvedValue({ status: 200, text: async () => '<html></html>' }));
    await expect(empty.get()).rejects.toMatchObject({ status: 503 });
    const redirect = new SpaShell('http://web/index.html', vi.fn().mockResolvedValue({ status: 308, text: async () => '' }));
    await expect(redirect.get()).rejects.toMatchObject({ status: 503 });
  });
});

describe('SEO-02 SeoPagesController over HTTP', () => {
  let app: INestApplication;
  const queryRaw = vi.fn();
  const prisma = {
    $queryRaw: queryRaw,
    product: { findFirst: vi.fn(), findMany: vi.fn() },
    vendorProfile: { findFirst: vi.fn() },
  };
  const env: Record<string, unknown> = { SEO_SPA_INDEX_URL: 'http://web/index.html', RECESS_ENABLED: false };
  const config = { get: (k: string) => env[k], webUrl: `${BASE}/` };
  const fetchMock = vi.fn();

  const row = {
    slug: 'oslo-koltuk',
    name: 'Oslo Koltuk',
    description: 'Rahat üçlü koltuk.',
    brand: null,
    kind: 'OBJECT',
    isBundle: false,
    price: new Prisma.Decimal('12999.9'),
    currency: 'TRY',
    stock: 0,
    leadTimeDays: null,
    width: 2.1,
    depth: 0.9,
    height: 0.8,
    materials: [],
    colours: [],
    averageScore: new Prisma.Decimal(0),
    reviewCount: 0,
    surface: null,
    configTemplate: null,
    images: [{ url: 'https://cdn.renoda.app/p/1.jpg', width: null, height: null }],
    variants: [],
    vendor: { slug: 'ev-mobilya', companyName: 'Ev Mobilya', catalogImportVendor: null },
    catalogSourceProduct: null,
    catalogSourceModel: null,
    category: { slug: 'koltuk', name: 'Koltuk', status: 'ACTIVE', parent: { slug: 'oturma', name: 'Oturma', status: 'ACTIVE', parent: null } },
  };

  beforeAll(async () => {
    vi.stubGlobal('fetch', fetchMock);
    const moduleRef = await Test.createTestingModule({
      controllers: [SeoPagesController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: AppConfigService, useValue: config },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // As main.ts: helmet on every API response (its CSP must not reach the SPA page).
    app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue({ status: 200, text: async () => SHELL });
    queryRaw.mockReset();
    prisma.product.findFirst.mockReset();
  });

  it('serves the product page with the agreed cache header and without helmet headers', async () => {
    queryRaw.mockResolvedValue([{ id: 'p1', slug: 'oslo-koltuk', name: 'Oslo Koltuk' }]);
    prisma.product.findFirst.mockResolvedValue(row);
    const res = await request(app.getHttpServer()).get('/api/seo/pages/p/oslo-koltuk').expect(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['cache-control']).toBe(SEO_PAGE_CACHE_CONTROL);
    expect(res.headers['content-security-policy']).toBeUndefined();
    expect(res.headers['cross-origin-opener-policy']).toBeUndefined();
    expect(res.headers.vary ?? '').not.toMatch(/user-agent/i);
    expect(res.text).toContain('<h1>Oslo Koltuk</h1>');
    expect(node(res.text, 'Product')!.offers.availability).toBe('https://schema.org/OutOfStock');
    expect(node(res.text, 'Product')!.offers.price).toBe('12999.90');
    // Only public fields are asked for: no vendor contact data, no view counter, the public visibility rule.
    const args = prisma.product.findFirst.mock.calls[0]![0];
    expect(Object.keys(args.select.vendor.select).sort()).toEqual(['catalogImportVendor', 'companyName', 'slug']);
    expect(args.where).toMatchObject({ id: 'p1', status: 'ACTIVE', deletedAt: null, takenDownAt: null, isTestListing: false, vendor: { status: 'APPROVED', isTest: false } });
    expect(args.where.NOT).toBeDefined();
  });

  it.each([
    ['its own source', { catalogSourceProduct: { source: 'abo' } }],
    ['the source of its family', { catalogSourceModel: { sourceProduct: { source: 'abo' } } }],
  ])('GENEL-16: an ABO product (by %s) is credited and has no preview picture', async (_by, source) => {
    queryRaw.mockResolvedValue([{ id: 'p1', slug: 'oslo-koltuk', name: 'Oslo Koltuk' }]);
    prisma.product.findFirst.mockResolvedValue({ ...row, ...source });
    const res = await request(app.getHttpServer()).get('/api/seo/pages/p/oslo-koltuk').expect(200);
    expect(res.text).toContain('Fotoğraf: Amazon.com — CC BY 4.0, değiştirildi');
    expect(res.text).not.toContain('og:image');
  });

  it('gives every User-Agent the same bytes', async () => {
    queryRaw.mockResolvedValue([{ id: 'p1', slug: 'oslo-koltuk', name: 'Oslo Koltuk' }]);
    prisma.product.findFirst.mockResolvedValue(row);
    const a = await request(app.getHttpServer()).get('/api/seo/pages/p/oslo-koltuk').set('User-Agent', 'Mozilla/5.0 (Macintosh) Safari/605.1.15');
    const b = await request(app.getHttpServer()).get('/api/seo/pages/p/oslo-koltuk').set('User-Agent', 'Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)');
    expect(a.status).toBe(200);
    expect(b.text).toBe(a.text);
    expect(b.headers['cache-control']).toBe(a.headers['cache-control']);
  });

  it('an unknown or hidden product is a real 404 with the SPA and noindex', async () => {
    queryRaw.mockResolvedValue([]);
    const res = await request(app.getHttpServer()).get('/api/seo/pages/p/yok').expect(404);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.text).toContain('<div id="root"></div>');
    expect(res.text).toContain('<meta name="robots" content="noindex" data-seo />');
    expect(res.text).toContain('/assets/index-abc123.js');
    expect(prisma.product.findFirst).not.toHaveBeenCalled();
  });

  it('a former slug lands on the canonical of the live slug', async () => {
    queryRaw.mockResolvedValue([{ id: 'p1', slug: 'oslo-koltuk', name: 'Oslo Koltuk' }]);
    prisma.product.findFirst.mockResolvedValue(row);
    const res = await request(app.getHttpServer()).get('/api/seo/pages/p/eski-oslo').expect(200);
    expect(res.text).toContain('<link rel="canonical" href="https://renoda.app/p/oslo-koltuk" data-seo />');
  });

  it('an unknown or unapproved vendor is a 404', async () => {
    prisma.vendorProfile.findFirst.mockResolvedValue(null);
    await request(app.getHttpServer()).get('/api/seo/pages/v/yok').expect(404);
    expect(prisma.vendorProfile.findFirst.mock.calls[0]![0].where).toEqual({ slug: 'yok', status: 'APPROVED', isTest: false });
  });

  it('answers 503 (Caddy serves the plain SPA) when the shell cannot be fetched', async () => {
    // A fresh controller instance has no cached copy.
    const moduleRef = await Test.createTestingModule({
      controllers: [SeoPagesController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: AppConfigService, useValue: config },
      ],
    }).compile();
    const fresh = moduleRef.createNestApplication({ logger: false });
    fresh.useGlobalFilters(new HttpExceptionFilter());
    await fresh.init();
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await request(fresh.getHttpServer()).get('/seo/pages/p/oslo-koltuk').expect(503);
    await fresh.close();
  });
});
