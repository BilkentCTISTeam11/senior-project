import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { DEFAULT_FLAGS, type Flags } from '../site/flags.ts';
import { renderSite } from '../site/render.ts';

export const PKG_DIR = resolve(import.meta.dirname, '..');

export async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `landing-${prefix}-`));
}

/** Every file under `dir` whose name matches `pattern`, as { rel: text }. */
export async function readTree(dir: string, pattern: RegExp): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  async function walk(d: string): Promise<void> {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (pattern.test(entry.name)) out.set(relative(dir, full), await readFile(full, 'utf8'));
    }
  }
  await walk(dir);
  return out;
}

export interface Rendered {
  dir: string;
  files: Map<string, string>;
  cleanup(): Promise<void>;
}

/** Renders the site into a temp dir with the given flags (and optionally another package dir, for fixture shots). */
export async function renderWith(flags: Partial<Flags> = {}, pkgDir = PKG_DIR): Promise<Rendered> {
  const dir = await tempDir('render');
  await renderSite({
    pkgDir,
    outDir: dir,
    flags: { ...DEFAULT_FLAGS, ...flags },
    cacheDir: join(dir, '.cache'),
  });
  const files = await readTree(dir, /\.(html|vtt|txt|xml)$/);
  return { dir, files, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export const PAGE_FILES = [
  'index.html',
  'studio.html',
  'satici.html',
  'en/index.html',
  'en/studio.html',
  'en/vendors.html',
] as const;
export const VENDOR_FILES = ['satici.html', 'en/vendors.html'] as const;
