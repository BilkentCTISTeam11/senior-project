/**
 * SEO-02: server-rendered head and a small content block for the product (`/p/:slug`) and vendor store (`/v/:slug`) pages.
 *
 * The web client is a client-rendered SPA, so a crawler that does not run JavaScript saw an empty `#root`. Caddy sends those
 * two paths here; the API takes the SPA's own `index.html` and returns it with a page title, description, canonical link,
 * Open Graph / Twitter tags, JSON-LD and a semantic content block inside `#root`. `createRoot().render()` (apps/web main.tsx)
 * clears the container on its first commit, so React simply replaces the block: no hydration, no mismatch.
 *
 * Every client gets the same HTML (no User-Agent branching: that would be cloaking and would split the CDN cache). Only public
 * catalogue fields are used; never vendor contact data (e-mail, phone, website, store addresses) or anything personal.
 * Everything here is pure, so it is tested without a database.
 */

export const SITE_NAME = 'Renoda';

// ---------------------------------------------------------------------------------------------------------------- escaping

/** Text and attribute values (the five XML specials; enough for both contexts). */
export const escHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * JSON inside `<script type="application/ld+json">`: JSON.stringify, then `<`, `>`, `&` and the JS line separators as \u
 * escapes, so no value (a product named `</script><script>…`) can close the element. The result is still the same JSON.
 */
export const jsonLdScript = (data: unknown): string =>
  `<script type="application/ld+json" data-seo>${JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')}</script>`;

/** Whitespace collapsed; at most `max` characters, cut at a word boundary with an ellipsis. */
export function clip(s: string | null | undefined, max: number): string {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`;
}

/** An http(s) URL as is, a root-relative one on `base`; anything else (javascript:, data:, garbage) is dropped. */
export function absoluteUrl(base: string, url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/') && !url.startsWith('//')) return base + url;
  return null;
}

const pathSlug = (slug: string) => encodeURIComponent(slug);
export const productUrl = (base: string, slug: string) => `${base}/p/${pathSlug(slug)}`;
export const vendorUrl = (base: string, slug: string) => `${base}/v/${pathSlug(slug)}`;
export const categoryUrl = (base: string, slug: string) => `${base}/search?category=${encodeURIComponent(slug)}`;

// ---------------------------------------------------------------------------------------------------------------- offers

export type Availability = 'InStock' | 'OutOfStock' | 'BackOrder';

/** One stock-keeping unit: a variant, or the product itself when it has no variants. */
export interface StockUnit {
  available: boolean;
  /** null = not tracked (V14): the vendor offers it without counting. */
  stock: number | null;
  leadTimeDays: number | null;
}

/**
 * schema.org availability of a published product from its variants (or itself when it has none). A unit is in stock when it
 * is available and its stock is untracked or positive; otherwise a made-to-order unit (lead time) is a back order.
 */
export function availabilityOf(units: readonly StockUnit[]): Availability {
  if (units.some((u) => u.available && (u.stock === null || u.stock > 0))) return 'InStock';
  if (units.some((u) => u.available && (u.leadTimeDays ?? 0) > 0)) return 'BackOrder';
  return 'OutOfStock';
}

export interface SeoSeller {
  name: string;
  url: string;
}

/** One seller's offer for an item. Today a product has exactly one (its vendor); the shape allows several later. */
export interface SeoOffer {
  /** Decimal string with two places ("1299.00"). */
  price: string;
  currency: string;
  availability: Availability;
  url: string;
  seller: SeoSeller;
  /** A SURFACE finish priced per m² or per litre (UN/CEFACT codes MTK / LTR). */
  unitCode?: 'MTK' | 'LTR';
}

const storeId = (sellerUrl: string) => `${sellerUrl}#store`;

function offerJsonLd(o: SeoOffer): Record<string, unknown> {
  return {
    '@type': 'Offer',
    url: o.url,
    price: o.price,
    priceCurrency: o.currency,
    availability: `https://schema.org/${o.availability}`,
    itemCondition: 'https://schema.org/NewCondition',
    seller: { '@type': 'Store', '@id': storeId(o.seller.url), name: o.seller.name, url: o.seller.url },
    ...(o.unitCode
      ? {
          priceSpecification: {
            '@type': 'UnitPriceSpecification',
            price: o.price,
            priceCurrency: o.currency,
            referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: o.unitCode },
          },
        }
      : {}),
  };
}

/**
 * `offers` of a Product: nothing without an offer, a single `Offer` for one seller (today), an `AggregateOffer` with low/high
 * price and the individual offers once the same item is sold by several vendors ("diğer satıcılar"). Mixed currencies never
 * meet here (the catalogue is TRY); low/high are then taken over the first offer's currency only.
 */
export function offersJsonLd(offers: readonly SeoOffer[]): Record<string, unknown> | undefined {
  if (offers.length === 0) return undefined;
  if (offers.length === 1) return offerJsonLd(offers[0]!);
  const currency = offers[0]!.currency;
  const prices = offers.filter((o) => o.currency === currency).map((o) => Number(o.price));
  return {
    '@type': 'AggregateOffer',
    priceCurrency: currency,
    lowPrice: Math.min(...prices).toFixed(2),
    highPrice: Math.max(...prices).toFixed(2),
    offerCount: offers.length,
    offers: offers.map(offerJsonLd),
  };
}

// ---------------------------------------------------------------------------------------------------------------- page data

export interface SeoCategory {
  slug: string;
  name: string;
}

export interface SeoImage {
  url: string;
  width: number | null;
  height: number | null;
}

export interface SeoRating {
  average: number;
  count: number;
}

export interface SeoProductPage {
  slug: string;
  /** CV2-05v-8: the family's default member, when this product is another member of a family; absent = its own page. */
  canonicalSlug?: string;
  name: string;
  description: string;
  brand: string | null;
  /** Root first, leaf last; already cut at the first hidden category. */
  categories: SeoCategory[];
  images: SeoImage[];
  /** Price for display (two places); null when the product has no sellable price (config templates). */
  price: string | null;
  currency: string;
  /** CV2-16b1a: an importer's estimate ("Tahmini"), not the vendor's own quote. */
  priceIndicative: boolean;
  /** S5: a display product (Açık Katalog / ABO, CC BY 4.0): never sold, so never an Offer. */
  displayOnly: boolean;
  /** GENEL-16: the credit of an ABO photo (CC BY 4.0), shown under it; null for every other product. */
  photoCredit: string | null;
  unitCode?: 'MTK' | 'LTR';
  availability: Availability;
  materials: string[];
  colours: string[];
  /** Metres; only for a placeable single object (a SURFACE carries placeholders, a bundle's are informational). */
  dimensions: { width: number; depth: number; height: number } | null;
  rating: SeoRating | null;
  vendor: { slug: string; name: string };
}

export interface SeoVendorPage {
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  rating: SeoRating | null;
  products: { slug: string; name: string }[];
}

/** Only real reviews: nothing (no AggregateRating at all) unless at least one review exists. */
export const ratingOf = (average: number, count: number): SeoRating | null =>
  count > 0 && Number.isFinite(average) && average > 0 ? { average, count } : null;

const aggregateRatingJsonLd = (r: SeoRating) => ({
  '@type': 'AggregateRating',
  ratingValue: Number(r.average.toFixed(2)),
  reviewCount: r.count,
  bestRating: 5,
  worstRating: 1,
});

const formatPrice = (price: string, currency: string): string => {
  try {
    return new Intl.NumberFormat('tr-TR', { style: 'currency', currency }).format(Number(price));
  } catch {
    return `${price} ${currency}`;
  }
};
const UNIT_LABEL = { MTK: 'm²', LTR: 'litre' } as const;
const AVAILABILITY_LABEL: Record<Availability, string> = { InStock: 'Stokta', OutOfStock: 'Stokta yok', BackOrder: 'Siparişe üretim' };

// ---------------------------------------------------------------------------------------------------------------- JSON-LD

const orgId = (base: string) => `${base}/#organization`;

/** Site-wide Organization + WebSite with the sitelinks search box (the SPA's search reads `?q=`). */
export function siteJsonLd(base: string): Record<string, unknown>[] {
  return [
    { '@type': 'Organization', '@id': orgId(base), name: SITE_NAME, url: `${base}/` },
    {
      '@type': 'WebSite',
      '@id': `${base}/#website`,
      name: SITE_NAME,
      url: `${base}/`,
      inLanguage: 'tr-TR',
      publisher: { '@id': orgId(base) },
      potentialAction: {
        '@type': 'SearchAction',
        target: { '@type': 'EntryPoint', urlTemplate: `${base}/search?q={search_term_string}` },
        'query-input': 'required name=search_term_string',
      },
    },
  ];
}

export function breadcrumbJsonLd(items: readonly { name: string; url: string }[]): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: it.url })),
  };
}

export function productBreadcrumb(base: string, p: Pick<SeoProductPage, 'slug' | 'name' | 'categories'>) {
  return [
    { name: 'Ana sayfa', url: `${base}/` },
    ...p.categories.map((c) => ({ name: c.name, url: categoryUrl(base, c.slug) })),
    { name: p.name, url: productUrl(base, p.slug) },
  ];
}

/** The offers of this page's product: one (its vendor) or none (no sellable price, or an importer's estimate). */
export function productOffers(base: string, p: SeoProductPage): SeoOffer[] {
  if (p.price === null || p.priceIndicative || p.displayOnly) return [];
  return [
    {
      price: p.price,
      currency: p.currency,
      availability: p.availability,
      url: productUrl(base, p.slug),
      seller: { name: p.vendor.name, url: vendorUrl(base, p.vendor.slug) },
      ...(p.unitCode ? { unitCode: p.unitCode } : {}),
    },
  ];
}

export function productJsonLd(base: string, p: SeoProductPage): Record<string, unknown> {
  const url = productUrl(base, p.slug);
  const images = p.images.map((i) => absoluteUrl(base, i.url)).filter((u): u is string => u !== null);
  const offers = offersJsonLd(productOffers(base, p));
  const m = (value: number) => ({ '@type': 'QuantitativeValue', value, unitCode: 'MTR' });
  const description = clip(p.description, 5000);
  return {
    '@type': 'Product',
    '@id': `${url}#product`,
    name: p.name,
    url,
    ...(description ? { description } : {}),
    ...(images.length ? { image: images } : {}),
    ...(p.brand ? { brand: { '@type': 'Brand', name: p.brand } } : {}),
    ...(p.categories.length ? { category: p.categories.map((c) => c.name).join(' > ') } : {}),
    ...(p.materials.length ? { material: p.materials.join(', ') } : {}),
    ...(p.colours.length ? { color: p.colours.join(', ') } : {}),
    ...(p.dimensions ? { width: m(p.dimensions.width), depth: m(p.dimensions.depth), height: m(p.dimensions.height) } : {}),
    ...(offers ? { offers } : {}),
    ...(p.rating ? { aggregateRating: aggregateRatingJsonLd(p.rating) } : {}),
  };
}

export function vendorJsonLd(base: string, v: SeoVendorPage): Record<string, unknown> {
  const url = vendorUrl(base, v.slug);
  const logo = absoluteUrl(base, v.logoUrl);
  const cover = absoluteUrl(base, v.coverUrl);
  const description = clip(v.description, 5000);
  return {
    '@type': 'Store',
    '@id': storeId(url),
    name: v.name,
    url,
    ...(description ? { description } : {}),
    ...(logo ? { logo } : {}),
    ...(cover ?? logo ? { image: cover ?? logo } : {}),
    ...(v.rating ? { aggregateRating: aggregateRatingJsonLd(v.rating) } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------- head

export interface SeoHead {
  title: string;
  description: string;
  canonical: string | null;
  ogType: 'product' | 'website';
  image: string | null;
  robots?: string;
  /** Extra `<meta property>` pairs (og product price). */
  extraMeta?: [string, string][];
  jsonLd?: Record<string, unknown>[];
}

export function headTags(h: SeoHead): string {
  const meta = (attr: 'name' | 'property', key: string, value: string) => `<meta ${attr}="${key}" content="${escHtml(value)}" data-seo />`;
  const tags = [
    meta('name', 'description', h.description),
    ...(h.robots ? [meta('name', 'robots', h.robots)] : []),
    ...(h.canonical ? [`<link rel="canonical" href="${escHtml(h.canonical)}" data-seo />`] : []),
    meta('property', 'og:site_name', SITE_NAME),
    meta('property', 'og:locale', 'tr_TR'),
    meta('property', 'og:type', h.ogType),
    meta('property', 'og:title', h.title),
    meta('property', 'og:description', h.description),
    ...(h.canonical ? [meta('property', 'og:url', h.canonical)] : []),
    ...(h.image ? [meta('property', 'og:image', h.image)] : []),
    ...(h.extraMeta ?? []).map(([k, v]) => meta('property', k, v)),
    meta('name', 'twitter:card', h.image ? 'summary_large_image' : 'summary'),
    meta('name', 'twitter:title', h.title),
    meta('name', 'twitter:description', h.description),
    ...(h.image ? [meta('name', 'twitter:image', h.image)] : []),
    ...(h.jsonLd?.length ? [jsonLdScript({ '@context': 'https://schema.org', '@graph': h.jsonLd })] : []),
  ];
  return tags.join('\n    ');
}

// ---------------------------------------------------------------------------------------------------------------- template

/** The SPA shell lacks a marker the injection needs (a changed index.html): the caller answers 503 and Caddy serves the SPA. */
export class SpaTemplateError extends Error {}

const TITLE_RE = /<title>[\s\S]*?<\/title>/i;
const ROOT_RE = /<div id="root">\s*<\/div>/i;

/** Whether `html` looks like the SPA shell this module can fill. */
export const isSpaShell = (html: string): boolean => TITLE_RE.test(html) && ROOT_RE.test(html) && /<\/head>/i.test(html);

/**
 * The SPA shell with this page's head and content block. Function replacers throughout, so `$&`/`$1` in a product name is
 * literal text. A description/canonical the shell might carry itself is removed first, so there is never a second one.
 */
export function renderSpa(template: string, head: SeoHead, body: string | null): string {
  if (!isSpaShell(template)) throw new SpaTemplateError('index.html lacks <title>, </head> or <div id="root"></div>');
  let html = template
    .replace(/<meta\s+name="description"[^>]*>\s*/gi, () => '')
    .replace(/<link\s+rel="canonical"[^>]*>\s*/gi, () => '');
  html = html.replace(TITLE_RE, () => `<title>${escHtml(head.title)}</title>`);
  html = html.replace(/<\/head>/i, () => `  ${headTags(head)}\n  </head>`);
  if (body) html = html.replace(ROOT_RE, () => `<div id="root">${body}</div>`);
  return html;
}

// ---------------------------------------------------------------------------------------------------------------- content

// Minimal inline styles: readable before the bundle runs, never hidden (hidden text would be cloaking). React replaces it.
const MAIN_STYLE = 'max-width:960px;margin:0 auto;padding:16px;font-family:system-ui,sans-serif;line-height:1.5';
const CRUMBS_STYLE = 'list-style:none;padding:0;margin:0 0 12px;display:flex;flex-wrap:wrap;gap:6px;font-size:14px';
const IMG_STYLE = 'display:block;max-width:100%;height:auto';

function crumbsHtml(items: readonly { name: string; url: string }[], base: string): string {
  const rel = (u: string) => (u.startsWith(base) ? u.slice(base.length) || '/' : u);
  const lis = items.map((it, i) =>
    i === items.length - 1
      ? `<li aria-current="page">${escHtml(it.name)}</li>`
      : `<li><a href="${escHtml(rel(it.url))}">${escHtml(it.name)}</a> ›</li>`,
  );
  return `<nav aria-label="Konum"><ol style="${CRUMBS_STYLE}">${lis.join('')}</ol></nav>`;
}

function imgHtml(base: string, img: SeoImage | undefined, alt: string, max: number): string {
  const src = absoluteUrl(base, img?.url);
  if (!src || !img) return '';
  const size = img.width && img.height ? ` width="${Math.min(img.width, max)}" height="${Math.round((img.height * Math.min(img.width, max)) / img.width)}"` : '';
  return `<img src="${escHtml(src)}" alt="${escHtml(alt)}"${size} style="${IMG_STYLE}" />`;
}

/** S5: web `catalog.displayOnly` (tr). */
export const DISPLAY_ONLY_TEXT = 'Gösterim ürünü · satışta değil';

export function priceText(p: Pick<SeoProductPage, 'price' | 'currency' | 'priceIndicative' | 'displayOnly' | 'unitCode'>): string | null {
  // S5: the same label the catalogue card shows; a display product's estimate is never presented as a price to pay.
  if (p.displayOnly) return DISPLAY_ONLY_TEXT;
  if (p.price === null) return null;
  const amount = formatPrice(p.price, p.currency);
  const unit = p.unitCode ? ` / ${UNIT_LABEL[p.unitCode]}` : '';
  return `${p.priceIndicative ? 'Tahmini fiyat: ' : 'Fiyat: '}${amount}${unit}`;
}

/** CC BY 4.0 section 3(a): who, which licence with a link, and a change note that is true for every ABO photo; the exact note is in the app. */
const photoCreditHtml = (credit: string): string =>
  `<p>Fotoğraf: ${escHtml(credit)}; küçültülmüş veya yeniden kaydedilmiş olabilir. <a href="https://creativecommons.org/licenses/by/4.0/">Lisans</a> · <a href="/credits">Lisanslar ve katkılar</a></p>`;

export function productBody(base: string, p: SeoProductPage): string {
  const price = priceText(p);
  const description = clip(p.description, 5000);
  const parts = [
    `<main style="${MAIN_STYLE}">`,
    crumbsHtml(productBreadcrumb(base, p), base),
    '<article>',
    `<h1>${escHtml(p.name)}</h1>`,
    imgHtml(base, p.images[0], p.name, 640),
    p.photoCredit && p.images.length ? photoCreditHtml(p.photoCredit) : '',
    price ? `<p>${escHtml(price)}</p>` : '',
    p.displayOnly ? '' : `<p>${escHtml(AVAILABILITY_LABEL[p.availability])}</p>`,
    `<p>Satıcı: <a href="/v/${escHtml(pathSlug(p.vendor.slug))}">${escHtml(p.vendor.name)}</a></p>`,
    description ? `<p>${escHtml(description)}</p>` : '',
    '</article>',
    '</main>',
  ];
  return parts.filter(Boolean).join('');
}

export function vendorBody(base: string, v: SeoVendorPage): string {
  const items = v.products.map((p) => `<li><a href="/p/${escHtml(pathSlug(p.slug))}">${escHtml(p.name)}</a></li>`);
  const description = clip(v.description, 5000);
  const logo = v.logoUrl ? imgHtml(base, { url: v.logoUrl, width: null, height: null }, v.name, 160) : '';
  return [
    `<main style="${MAIN_STYLE}">`,
    crumbsHtml([{ name: 'Ana sayfa', url: `${base}/` }, { name: v.name, url: vendorUrl(base, v.slug) }], base),
    `<h1>${escHtml(v.name)}</h1>`,
    logo,
    description ? `<p>${escHtml(description)}</p>` : '',
    items.length ? `<h2>Ürünler</h2><ul>${items.join('')}</ul>` : '',
    '</main>',
  ]
    .filter(Boolean)
    .join('');
}

// ---------------------------------------------------------------------------------------------------------------- pages

export function productDescription(p: SeoProductPage): string {
  const own = clip(p.description, 160);
  if (own) return own;
  const price = priceText(p);
  return clip(`${p.name}, ${p.vendor.name} mağazasından${price ? ` (${price})` : ''}. Renoda'da inceleyin ve odanızda 3D olarak deneyin.`, 160);
}

export function renderProductPage(template: string, base: string, p: SeoProductPage): string {
  // Canonical link and og:url only: the JSON-LD block, its offer and the content stay this member's own.
  const canonical = productUrl(base, p.canonicalSlug ?? p.slug);
  const offer = productOffers(base, p)[0];
  return renderSpa(
    template,
    {
      title: `${p.name} | ${p.vendor.name} | ${SITE_NAME}`,
      description: productDescription(p),
      canonical,
      ogType: 'product',
      image: absoluteUrl(base, p.images[0]?.url),
      extraMeta: offer ? [['product:price:amount', offer.price], ['product:price:currency', offer.currency]] : [],
      jsonLd: [...siteJsonLd(base), productJsonLd(base, p), breadcrumbJsonLd(productBreadcrumb(base, p))],
    },
    productBody(base, p),
  );
}

export function renderVendorPage(template: string, base: string, v: SeoVendorPage): string {
  const canonical = vendorUrl(base, v.slug);
  const description =
    clip(v.description, 160) || clip(`${v.name} mağazasının ürünlerini Renoda'da inceleyin ve odanızda 3D olarak deneyin.`, 160);
  return renderSpa(
    template,
    {
      title: `${v.name} | ${SITE_NAME}`,
      description,
      canonical,
      ogType: 'website',
      image: absoluteUrl(base, v.coverUrl) ?? absoluteUrl(base, v.logoUrl),
      jsonLd: [
        ...siteJsonLd(base),
        vendorJsonLd(base, v),
        breadcrumbJsonLd([{ name: 'Ana sayfa', url: `${base}/` }, { name: v.name, url: canonical }]),
      ],
    },
    vendorBody(base, v),
  );
}

/** Unknown, removed or unpublished: the plain SPA (it renders its own not-found page) with noindex; served with status 404. */
export function renderNotFoundPage(template: string): string {
  return renderSpa(
    template,
    { title: `Sayfa bulunamadı | ${SITE_NAME}`, description: 'Aradığınız sayfa bulunamadı.', canonical: null, ogType: 'website', image: null, robots: 'noindex' },
    null,
  );
}
