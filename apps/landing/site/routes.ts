// The six public pages (handoff §2.1). Files are flat (`studio.html`, not `studio/index.html`): `vite dev`/`vite preview`
// resolve `/studio` to `studio.html` but not to a directory index, and Caddy's `try_files {path} {path}.html` serves both.

export type Lang = 'tr' | 'en';
export type PageId = 'homeowner' | 'studio' | 'vendor';

export interface Route {
  page: PageId;
  lang: Lang;
  /** Canonical path, as linked. */
  path: string;
  /** Output file relative to the site root. */
  file: string;
}

export const ROUTES: readonly Route[] = [
  { page: 'homeowner', lang: 'tr', path: '/', file: 'index.html' },
  { page: 'studio', lang: 'tr', path: '/studio', file: 'studio.html' },
  { page: 'vendor', lang: 'tr', path: '/satici', file: 'satici.html' },
  { page: 'homeowner', lang: 'en', path: '/en/', file: 'en/index.html' },
  { page: 'studio', lang: 'en', path: '/en/studio', file: 'en/studio.html' },
  { page: 'vendor', lang: 'en', path: '/en/vendors', file: 'en/vendors.html' },
];

export function routeFor(page: PageId, lang: Lang): Route {
  const route = ROUTES.find((r) => r.page === page && r.lang === lang);
  if (!route) throw new Error(`no route for ${page}/${lang}`);
  return route;
}

export const OTHER_LANG: Record<Lang, Lang> = { tr: 'en', en: 'tr' };
