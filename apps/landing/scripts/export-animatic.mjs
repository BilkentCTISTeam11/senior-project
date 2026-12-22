// Dev only (handoff §3.2, spec §3.5): records a page's VSL animatic to a video file for sharing. Not part of the build.
//
//   pnpm --filter @keyif/landing build
//   pnpm --filter @keyif/landing export:animatic <homeowner|studio|vendor> <tr|en>
//
// Serves dist/ with a tiny static server on a free local port, opens the page with `?vsl-export=1` in Playwright
// Chromium (recordVideo 1920×1080), waits for the animatic to end, and writes out/animatic-<page>-<lang>.webm; with ffmpeg
// on PATH it also writes an H.264 .mp4. Voice-over audio is not captured by Playwright's recorder; mux it with ffmpeg.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const PATHS = {
  homeowner: { tr: '/', en: '/en/' },
  studio: { tr: '/studio', en: '/en/studio' },
  vendor: { tr: '/satici', en: '/en/vendors' },
};
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.avif': 'image/avif',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.vtt': 'text/vtt',
};

const [page, lang] = process.argv.slice(2);
if (!PATHS[page] || !['tr', 'en'].includes(lang)) {
  console.error('usage: export:animatic <homeowner|studio|vendor> <tr|en>');
  process.exit(2);
}
const pkgDir = resolve(import.meta.dirname, '..');
const dist = join(pkgDir, 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/ is missing: run `pnpm --filter @keyif/landing build` first.');
  process.exit(1);
}

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error('playwright is not installed in this package (pnpm install).');
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let rel;
  try {
    rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const candidates = [join(dist, rel), join(dist, `${rel}.html`)];
  for (const file of candidates) {
    if (!file.startsWith(dist) || !existsSync(file) || extname(file) === '') continue;
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
      return;
    } catch {
      break;
    }
  }
  res.writeHead(404).end();
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;

const outDir = join(pkgDir, 'out');
await mkdir(outDir, { recursive: true });
const tmpVideoDir = join(outDir, '.rec');
let browser;
try {
  browser = await chromium.launch();
} catch (err) {
  server.close();
  console.error(
    `Chromium could not start: ${err.message}\nInstall it with: pnpm --filter @keyif/landing exec playwright install chromium`,
  );
  process.exit(1);
}
const size = { width: 1920, height: 1080 };
let video;
try {
  const context = await browser.newContext({
    viewport: size,
    recordVideo: { dir: tmpVideoDir, size },
  });
  const tab = await context.newPage();
  const target = `http://127.0.0.1:${port}${PATHS[page][lang]}?vsl-export=1`;
  console.log(`recording ${target}`);
  await tab.goto(target);
  if ((await tab.locator('.vsl--animatic').count()) === 0) {
    throw new Error('this page has no animatic (the real MP4 is in place): nothing to export');
  }
  await tab.waitForFunction("document.documentElement.dataset.vslDone === '1'", null, {
    timeout: 5 * 60_000,
    polling: 250,
  });
  await tab.waitForTimeout(500);
  video = tab.video();
  await context.close();
} catch (err) {
  console.error(`export failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
if (!video) {
  await rm(tmpVideoDir, { recursive: true, force: true });
  process.exit(process.exitCode ?? 1);
}

const webm = join(outDir, `animatic-${page}-${lang}.webm`);
await rename(await video.path(), webm);
await rm(tmpVideoDir, { recursive: true, force: true });
console.log(`wrote ${webm}`);

const ffmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
if (ffmpeg.status === 0) {
  const mp4 = webm.replace(/\.webm$/, '.mp4');
  const run = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-i',
      webm,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      mp4,
    ],
    {
      stdio: 'inherit',
    },
  );
  if (run.status === 0) console.log(`wrote ${mp4}`);
  else console.error('ffmpeg conversion failed; the .webm is still there.');
} else {
  console.log('ffmpeg not found: only the .webm was written.');
}
