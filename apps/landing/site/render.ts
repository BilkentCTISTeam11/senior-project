// Renders the whole site into a generated Vite root (spec §2.2): pages, 404, robots/sitemap, VTT files, derived shots and
// Open Graph crops. vite.config.ts calls it at config load (and again on changes in dev); tests call it into a temp dir.
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { type Flags } from './flags.ts';
import { esc } from './html.ts';
import { dict } from './i18n.ts';
import { cta, documentHtml, type PageContext } from './layout.ts';
import { homeownerPage, type PageInput, studioPage, vendorPage } from './pages.ts';
import { type PageId, ROUTES } from './routes.ts';
import { deriveOgImage, deriveShots } from './shots.ts';
import { loadScript, renderVsl } from './vsl.ts';

export interface RenderOptions {
  /** apps/landing */
  pkgDir: string;
  /** Generated Vite root; wiped first. */
  outDir: string;
  flags: Flags;
  /** Derived-image cache; defaults to node_modules/.cache/landing-shots in the package. */
  cacheDir?: string;
}

export interface RenderResult {
  /** Absolute paths of the HTML entries (for rollupOptions.input). */
  htmlFiles: string[];
  /** Generated public dir (Vite publicDir). */
  publicDir: string;
}

const PAGE_RENDERERS: Record<PageId, (input: PageInput) => string> = {
  homeowner: homeownerPage,
  studio: studioPage,
  vendor: vendorPage,
};

/** Open Graph source shots per page, first existing wins (spec §2.5). */
const OG_SHOTS: Record<PageId, readonly string[]> = {
  homeowner: ['H1'],
  studio: ['S2', 'S1', 'H1'],
  vendor: ['V2', 'V1', 'H1'],
};

function notFoundPage(): string {
  return (
    `<!doctype html>\n<html lang="tr">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>Sayfa bulunamadı / Page not found</title>\n<meta name="robots" content="noindex, nofollow">\n` +
    `<link rel="icon" href="/brand/renoda-icon.svg" type="image/svg+xml">\n<link rel="stylesheet" href="/_src/styles/site.css">\n</head>\n` +
    `<body class="theme-home">\n<main id="main" class="notfound wrap">\n` +
    `<img src="/brand/renoda-wordmark.svg" alt="Renoda" width="105" height="30">\n` +
    `<h1 class="h2">Sayfa bulunamadı</h1>\n<p lang="en">Page not found</p>\n` +
    `<p><a href="/">Ana sayfa</a> · <a href="/en/" lang="en" hreflang="en">Home</a></p>\n</main>\n</body>\n</html>\n`
  );
}

/** Font files served from /fonts/ under fixed names (preloaded by every page; see src/styles/site.css). */
export const FONT_FILES = [
  ['@fontsource-variable/inter', 'inter-latin-wght-normal.woff2'],
  ['@fontsource-variable/inter', 'inter-latin-ext-wght-normal.woff2'],
  ['@fontsource-variable/bricolage-grotesque', 'bricolage-grotesque-latin-opsz-normal.woff2'],
  ['@fontsource-variable/bricolage-grotesque', 'bricolage-grotesque-latin-ext-opsz-normal.woff2'],
] as const;

async function copyFonts(pkgDir: string, publicDir: string): Promise<void> {
  await mkdir(join(publicDir, 'fonts'), { recursive: true });
  for (const [pkg, file] of FONT_FILES) {
    await cp(join(pkgDir, 'node_modules', pkg, 'files', file), join(publicDir, 'fonts', file));
  }
}

export async function renderSite(opts: RenderOptions): Promise<RenderResult> {
  const { pkgDir, outDir, flags } = opts;
  const publicDir = join(outDir, 'public');
  const srcPublic = join(pkgDir, 'public');
  const shotsSrc = join(srcPublic, 'shots');
  await rm(outDir, { recursive: true, force: true });
  await mkdir(publicDir, { recursive: true });
  // Everything in public/ except the shot originals (only their derived variants ship) and the folder READMEs.
  await cp(srcPublic, publicDir, {
    recursive: true,
    filter: (src) => {
      const rel = relative(srcPublic, src);
      if (rel.split(sep)[0] === 'shots' && rel !== 'shots') return false;
      return !rel.endsWith('README.md');
    },
  });
  await copyFonts(pkgDir, publicDir);
  const shots = await deriveShots({
    shotsDir: shotsSrc,
    outDir: publicDir,
    cacheDir: opts.cacheDir ?? join(pkgDir, 'node_modules', '.cache', 'landing-shots'),
  });

  const ogByPage = new Map<PageId, string | null>();
  for (const page of ['homeowner', 'studio', 'vendor'] as const) {
    ogByPage.set(
      page,
      await deriveOgImage({
        shotsDir: shotsSrc,
        outDir: publicDir,
        ids: OG_SHOTS[page],
        name: page,
      }),
    );
  }

  const htmlFiles: string[] = [];
  for (const route of ROUTES) {
    const t = dict(route.lang);
    const ctx: PageContext = {
      page: route.page,
      lang: route.lang,
      t,
      flags,
      ogImage: ogByPage.get(route.page) ?? null,
      ogShot: OG_SHOTS[route.page].find((id) => shots.has(id)) ?? null,
    };
    const script = await loadScript(pkgDir, route.page, route.lang);
    const vsl = renderVsl(script, {
      page: route.page,
      lang: route.lang,
      t,
      shots,
      publicDir,
      ctaLabel: cta(ctx, 'primary').label,
    });
    await mkdir(join(publicDir, 'vsl'), { recursive: true });
    await writeFile(join(publicDir, vsl.vttPath.slice(1)), vsl.vtt);
    const html = documentHtml(ctx, PAGE_RENDERERS[route.page]({ ...ctx, shots, vsl: vsl.html }));
    const file = join(outDir, route.file);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, html);
    htmlFiles.push(file);
  }

  const notFound = join(outDir, '404.html');
  await writeFile(notFound, notFoundPage());
  htmlFiles.push(notFound);

  if (flags.indexing) {
    await writeFile(
      join(publicDir, 'robots.txt'),
      `User-agent: *\nAllow: /\n\nSitemap: ${flags.origin}/sitemap.xml\n`,
    );
    const urls = ROUTES.map(
      (r) => `  <url><loc>${esc(`${flags.origin}${r.path}`)}</loc></url>`,
    ).join('\n');
    await writeFile(
      join(publicDir, 'sitemap.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    );
  } else {
    await writeFile(join(publicDir, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  }
  return { htmlFiles, publicDir };
}
