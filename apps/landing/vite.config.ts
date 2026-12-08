// Landing build (spec §2.2): site/render.ts pre-renders the six pages into `.generated/`, which is the Vite root; Vite then
// bundles the shared CSS/TS (referenced as `/_src/…`) and copies the generated public dir. Flags come from the environment.
import { resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin, type UserConfig } from 'vite';
import { readFlags } from './site/flags.ts';
import { renderSite } from './site/render.ts';

const pkgDir = import.meta.dirname;
// Overridable so the content test can build into a temp dir without touching a running dev server's root.
const outDir = resolve(process.env.LANDING_GENERATED_DIR ?? resolve(pkgDir, '.generated'));
const distDir = resolve(process.env.LANDING_DIST_DIR ?? resolve(pkgDir, 'dist'));

export default defineConfig(async ({ mode }): Promise<UserConfig> => {
  // LANDING_* / APP_URL / PARTNER_URL from the shell (Docker build args) or a local .env in this package.
  const env = { ...loadEnv(mode, pkgDir, ['LANDING_', 'APP_URL', 'PARTNER_URL']), ...process.env };
  const flags = readFlags(env);
  const { htmlFiles, publicDir } = await renderSite({ pkgDir, outDir, flags });
  const port = Number(env.LANDING_DEV_PORT ?? 5303);

  // Dev: re-render when VSL scripts or public files change, then reload the browser. Page code (site/**) and the copy
  // (src/i18n/*.json) are imported by this config, so Vite restarts the server (and renders again) on those by itself.
  // Renders run one at a time: two at once would both wipe and write the generated root.
  const rerender: Plugin = {
    name: 'landing-rerender',
    apply: 'serve',
    configureServer(server) {
      const vslDir = resolve(pkgDir, 'src/vsl');
      const publicSrc = resolve(pkgDir, 'public');
      server.watcher.add([vslDir, publicSrc]);
      let queue: Promise<void> = Promise.resolve();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onChange = (file: string) => {
        const relevant =
          (file.startsWith(vslDir) && file.endsWith('.json')) || file.startsWith(publicSrc);
        if (!relevant) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          queue = queue
            .then(() => renderSite({ pkgDir, outDir, flags }))
            .then(() => server.ws.send({ type: 'full-reload' }))
            .catch((err: unknown) => server.config.logger.error(String(err)));
        }, 100);
      };
      server.watcher.on('change', onChange);
      server.watcher.on('add', onChange);
      server.watcher.on('unlink', onChange);
    },
  };

  return {
    root: outDir,
    appType: 'mpa',
    publicDir,
    base: '/',
    resolve: { alias: { '/_src': resolve(pkgDir, 'src') } },
    plugins: [rerender],
    server: { port, strictPort: true, fs: { allow: [pkgDir, resolve(pkgDir, '../..')] } },
    preview: { port, strictPort: true },
    build: {
      outDir: distDir,
      emptyOutDir: true,
      // CSP (default-src 'self'): nothing may be inlined as a data: URL except images, so inline nothing.
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: Object.fromEntries(
          htmlFiles.map((f) => [
            f
              .slice(outDir.length + 1)
              .replace(/\.html$/, '')
              .replace(/\//g, '-'),
            f,
          ]),
        ),
      },
    },
  };
});
