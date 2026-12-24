// Document shell shared by the six pages: head (meta, hreflang, OG), header (wordmark, badge, language switch, CTA),
// footer. Stylesheet and script are referenced through the `/_src/` alias (vite.config.ts), so Vite bundles them.
import { attrs, esc } from './html.ts';
import { type Flags } from './flags.ts';
import { type Dict } from './i18n.ts';
import { type Lang, OTHER_LANG, type PageId, routeFor } from './routes.ts';
import { ABO_SHOTS } from './shots.ts';

export const CONTACT_EMAIL = 'info@renoda.app';

export interface PageContext {
  page: PageId;
  lang: Lang;
  t: Dict;
  flags: Flags;
  /** Absolute path of the Open Graph image, or null. */
  ogImage: string | null;
  /** Id of the shot the Open Graph image is cut from, or null. */
  ogShot: string | null;
}

export type CtaKind = 'header' | 'primary';

/** The page's call to action: a mailto until launch, the app (or the vendor panel) in `app` mode. */
export function cta(ctx: PageContext, kind: CtaKind): { href: string; label: string } {
  const { t, flags, page } = ctx;
  if (flags.ctaMode === 'app') {
    return page === 'vendor'
      ? { href: flags.partnerUrl, label: t.common.cta.partner }
      : { href: flags.appUrl, label: t.common.cta.app };
  }
  const href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(t.common.mailSubject[page])}`;
  if (page === 'vendor') return { href, label: t.common.cta.call };
  // The design uses "Erken erişime katıl" on the homeowner hero and final card, "Erken erişim iste" everywhere else.
  return {
    href,
    label: page === 'homeowner' && kind === 'primary' ? t.common.cta.join : t.common.cta.early,
  };
}

export function ctaLink(ctx: PageContext, kind: CtaKind, className: string): string {
  const c = cta(ctx, kind);
  return `<a${attrs({ class: className, href: c.href })}>${esc(c.label)}</a>`;
}

const THEME: Record<PageId, { body: string; wordmark: string; themeColor: string }> = {
  homeowner: { body: 'theme-home', wordmark: '/brand/renoda-wordmark.svg', themeColor: '#f7f4ef' },
  studio: {
    body: 'theme-studio',
    wordmark: '/brand/renoda-wordmark-light.svg',
    themeColor: '#1f1b16',
  },
  vendor: { body: 'theme-vendor', wordmark: '/brand/renoda-wordmark.svg', themeColor: '#ece7df' },
};

function head(ctx: PageContext): string {
  const { page, lang, t, flags } = ctx;
  const meta = t[page];
  const self = routeFor(page, lang);
  const tr = routeFor(page, 'tr');
  const en = routeFor(page, 'en');
  const url = (path: string) => `${flags.origin}${path}`;
  const og = ctx.ogImage ? url(ctx.ogImage) : null;
  return [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(meta.title)}</title>`,
    `<meta${attrs({ name: 'description', content: meta.description })}>`,
    flags.indexing ? '' : '<meta name="robots" content="noindex, nofollow">',
    `<link${attrs({ rel: 'canonical', href: url(self.path) })}>`,
    `<link${attrs({ rel: 'alternate', hreflang: 'tr', href: url(tr.path) })}>`,
    `<link${attrs({ rel: 'alternate', hreflang: 'en', href: url(en.path) })}>`,
    `<link${attrs({ rel: 'alternate', hreflang: 'x-default', href: url(tr.path) })}>`,
    `<meta${attrs({ name: 'theme-color', content: THEME[page].themeColor })}>`,
    '<link rel="icon" href="/brand/renoda-icon.svg" type="image/svg+xml">',
    `<meta${attrs({ property: 'og:type', content: 'website' })}>`,
    `<meta${attrs({ property: 'og:site_name', content: 'Renoda' })}>`,
    `<meta${attrs({ property: 'og:title', content: meta.title })}>`,
    `<meta${attrs({ property: 'og:description', content: meta.description })}>`,
    `<meta${attrs({ property: 'og:url', content: url(self.path) })}>`,
    `<meta${attrs({ property: 'og:locale', content: lang === 'tr' ? 'tr_TR' : 'en_US' })}>`,
    `<meta${attrs({ property: 'og:locale:alternate', content: lang === 'tr' ? 'en_US' : 'tr_TR' })}>`,
    og ? `<meta${attrs({ property: 'og:image', content: og })}>` : '',
    og
      ? '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'
      : '',
    `<meta${attrs({ name: 'twitter:card', content: og ? 'summary_large_image' : 'summary' })}>`,
    `<meta${attrs({ name: 'twitter:title', content: meta.title })}>`,
    `<meta${attrs({ name: 'twitter:description', content: meta.description })}>`,
    og ? `<meta${attrs({ name: 'twitter:image', content: og })}>` : '',
    // Preload the fonts the first screen needs; Turkish pages also need the latin-ext subset (ş, ğ, İ).
    ...[
      'inter-latin-wght-normal.woff2',
      'bricolage-grotesque-latin-opsz-normal.woff2',
      ...(lang === 'tr'
        ? ['inter-latin-ext-wght-normal.woff2', 'bricolage-grotesque-latin-ext-opsz-normal.woff2']
        : []),
    ].map(
      (f) =>
        `<link${attrs({ rel: 'preload', href: `/fonts/${f}`, as: 'font', type: 'font/woff2', crossorigin: true })}>`,
    ),
    '<link rel="stylesheet" href="/_src/styles/site.css">',
    '<script type="module" src="/_src/main.ts"></script>',
  ]
    .filter(Boolean)
    .join('\n');
}

function header(ctx: PageContext): string {
  const { page, lang, t } = ctx;
  const other = OTHER_LANG[lang];
  const badge = page === 'studio' ? t.studio.badge : page === 'vendor' ? t.vendor.badge : '';
  return (
    `<a class="skip" href="#main">${esc(t.common.skipLink)}</a>` +
    `<header class="site-header wrap">` +
    `<a class="brand"${attrs({ href: routeFor(page, lang).path, 'aria-label': `${t.common.homeLabel}${badge ? ` · ${badge}` : ''}` })}>` +
    `<img${attrs({ src: THEME[page].wordmark, alt: '', width: 105, height: 30 })}>` +
    (badge ? `<span class="brand__badge" aria-hidden="true">${esc(badge)}</span>` : '') +
    `</a>` +
    `<nav class="site-header__nav"${attrs({ 'aria-label': t.common.headerNav })}>` +
    // Visible "EN"/"TR" plus the language name for screen readers; the accessible name starts with the visible text.
    `<a${attrs({ class: 'lang', href: routeFor(page, other).path, hreflang: other, lang: other })}>${esc(t.common.langSwitch)}<span class="visually-hidden"> · ${esc(t.common.langSwitchLabel)}</span></a>` +
    ctaLink(ctx, 'header', 'btn btn--primary btn--small') +
    `</nav>` +
    `</header>`
  );
}

/** The credit CC BY 4.0 asks for: owner, dataset, licence, what was changed. Says that the furniture is not for sale. */
export function pictureCredit(t: Dict): string {
  const c = t.common.pictureCredit;
  const link = (href: string, text: string, rel?: string) =>
    `<a${attrs({ href, rel })}>${esc(text)}</a>`;
  return (
    `<p class="credit">${esc(c.lead)} Amazon.com, ` +
    `${link('https://amazon-berkeley-objects.s3.amazonaws.com/index.html', 'Amazon Berkeley Objects')} ${esc(c.builders)}, ` +
    `${link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0', 'license')}. ${esc(c.changes)}</p>`
  );
}

/** True when the page shows an ABO shot that exists, in its content or as its social preview. */
function showsAbo(ctx: PageContext, main: string): boolean {
  return [...ABO_SHOTS].some((id) => id === ctx.ogShot || main.includes(`/shots/${id}-`));
}

function footer(ctx: PageContext, main: string): string {
  const { page, lang, t } = ctx;
  const others = (['homeowner', 'studio', 'vendor'] as const).filter((p) => p !== page);
  return (
    `<footer class="site-footer wrap">` +
    `<span>${esc(t.common.copyright)}</span>` +
    `<nav${attrs({ 'aria-label': t.common.footerNav })}><ul>` +
    others
      .map(
        (p) =>
          `<li><a${attrs({ href: routeFor(p, lang).path })}>${esc(t.common.audience[p])}</a></li>`,
      )
      .join('') +
    `</ul></nav>` +
    (showsAbo(ctx, main) ? pictureCredit(t) : '') +
    `</footer>`
  );
}

export function documentHtml(ctx: PageContext, main: string): string {
  return (
    `<!doctype html>\n<html${attrs({ lang: ctx.lang })}>\n<head>\n${head(ctx)}\n</head>\n` +
    `<body${attrs({ class: THEME[ctx.page].body })}>\n${header(ctx)}\n<main id="main" tabindex="-1">\n${main}\n</main>\n${footer(ctx, main)}\n</body>\n</html>\n`
  );
}

/** A section heading id, unique per page. */
export function hid(name: string): string {
  return `h-${name}`;
}
