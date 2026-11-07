import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sha256 } from './hash';
import { outRoot } from './out-dir';

/**
 * AI-07 E10a2 (spec 4.3.1, review finding 7): the frozen brief index. `BriefIndex` (`density-sim.ts`) rebuilds slot priority and
 * must-have of a captured cell from the brief cache (`out/brief-cache`). Paid runs add briefs to that cache (E10e buys every
 * brief again), and a brief with the same category set would silently change an earlier `--density` / `--importance` replay. The
 * committed manifest lists the cache files the E9e/E10 replays are defined over (sorted names, each with its sha256) and the
 * sha256 of that list; `--density` and `--importance` load only those files and refuse a listed file that is missing or changed.
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/brief-index.ts [--check | --write]
 *
 * `--check` (default) verifies the cache against the committed manifest; `--write` writes the manifest of the current cache
 * (only to (re)create it deliberately: the committed one is the frozen reference).
 */

export const BRIEF_INDEX_MANIFEST = resolve(__dirname, 'brief-index.manifest.json');

export interface BriefIndexManifest {
  version: 1;
  /** Where the files live, relative to the eval out root. */
  dir: 'brief-cache';
  count: number;
  /** sha256 of `listText(files)`. */
  listSha256: string;
  files: { name: string; sha256: string }[];
}

/** The canonical text of a file list: one `<name> <sha256>` line per file, sorted by name. */
export const listText = (files: readonly { name: string; sha256: string }[]): string =>
  [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((f) => `${f.name} ${f.sha256}\n`).join('');

/**
 * The sha256 of a cache file taken over its **UTF-8-decoded text** (the same value `BriefIndex` checks), not over raw bytes
 * (E10a2 review finding 10). For the valid-UTF-8 JSON the eval writes the two are equal; the definition is kept so the committed
 * manifest stays valid.
 */
export const fileSha256 = (file: string): string => sha256(readFileSync(file, 'utf8'));

/** The manifest of every `.json` file in `dir` (sorted). */
export function buildBriefManifest(dir: string): BriefIndexManifest {
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
  const files = names.map((name) => ({ name, sha256: fileSha256(join(dir, name)) }));
  return { version: 1, dir: 'brief-cache', count: files.length, listSha256: sha256(listText(files)), files };
}

/** Reads a manifest and checks its own consistency (count, sorted unique names, list hash). */
export function readBriefManifest(file: string = BRIEF_INDEX_MANIFEST): BriefIndexManifest {
  const m = JSON.parse(readFileSync(file, 'utf8')) as BriefIndexManifest;
  if (m.version !== 1 || !Array.isArray(m.files)) throw new Error(`brief index: ${file} is not a version 1 manifest`);
  // E10a2 review finding 3: a manifest only ever names cache files directly inside `out/brief-cache` (no path can leave it).
  if (m.dir !== 'brief-cache') throw new Error(`brief index: ${file} dir must be brief-cache`);
  if (m.files.some((f) => !/^[0-9a-f]{64}\.json$/.test(f.name) || !/^[0-9a-f]{64}$/.test(f.sha256))) {
    throw new Error(`brief index: ${file} has an invalid file entry (name must be <64 hex>.json, sha256 64 hex)`);
  }
  const names = m.files.map((f) => f.name);
  const sorted = [...names].sort();
  if (names.some((n, i) => n !== sorted[i]) || new Set(names).size !== names.length) throw new Error(`brief index: ${file} names are not sorted and unique`);
  if (m.count !== m.files.length) throw new Error(`brief index: ${file} count ${m.count}, files ${m.files.length}`);
  if (sha256(listText(m.files)) !== m.listSha256) throw new Error(`brief index: ${file} list hash does not match its files`);
  return m;
}

/** The allow list of a manifest: file name -> sha256. */
export const allowOf = (m: BriefIndexManifest): Map<string, string> => new Map(m.files.map((f) => [f.name, f.sha256]));

/** The cache directory a manifest describes, under the eval out root. */
export const briefCacheDir = (env: NodeJS.ProcessEnv = process.env): string => join(outRoot(env), 'brief-cache');

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const args = process.argv.slice(2);
  const dir = briefCacheDir();
  if (args.includes('--write')) {
    const m = buildBriefManifest(dir);
    // One file per line (readable diffs, about half the size of an indented dump).
    const head = JSON.stringify({ version: m.version, dir: m.dir, count: m.count, listSha256: m.listSha256 }, null, 2).replace(/\n}$/, '');
    writeFileSync(BRIEF_INDEX_MANIFEST, `${head},\n  "files": [\n${m.files.map((f) => `    ${JSON.stringify(f)}`).join(',\n')}\n  ]\n}\n`);
    process.stdout.write(`brief index: wrote ${m.count} files, list sha256 ${m.listSha256}\n`);
  } else {
    const m = readBriefManifest();
    const now = new Map(buildBriefManifest(dir).files.map((f) => [f.name, f.sha256]));
    const missing = m.files.filter((f) => !now.has(f.name)).length;
    const changed = m.files.filter((f) => now.has(f.name) && now.get(f.name) !== f.sha256).length;
    const added = [...now.keys()].filter((n) => !m.files.some((f) => f.name === n)).length;
    process.stdout.write(`brief index: manifest ${m.count} files, list sha256 ${m.listSha256}; cache now ${now.size} files; missing ${missing}, changed ${changed}, unlisted ${added}\n`);
    if (missing || changed) process.exit(2);
  }
}
