/**
 * Lives outside `catalog-import/` on purpose: the importer never touches the network (`boundary.test.ts`); this hand-run Mac fetch does.
 * CV2-16b1b §3.1 fetch CLI (run by hand on the Mac through `tools/catalog-cv216/surfaces/fetch.mjs`).
 *   --source ambientcg|polyhaven  [--selection <abs json>] [--out <abs dir>] [--only <key>] [--terms-only]
 * `--terms-only` records the source's terms page (both sources when `--source` is omitted) and fetches nothing else.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  AMBIENTCG_ITEM_GAP_MS,
  fetchSource,
  fetchTerms,
  type FetchDeps,
  type SurfaceSource,
} from './surface-fetch.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const DEFAULT_SELECTION = join(REPO, 'packages/catalog-manifest/data/surface-selection-w1b.json');
const SOURCES: readonly SurfaceSource[] = ['ambientcg', 'polyhaven'];

async function main(): Promise<void> {
  const { values } = parseArgs({
    strict: true,
    allowPositionals: false,
    options: {
      selection: { type: 'string' },
      out: { type: 'string' },
      source: { type: 'string' },
      only: { type: 'string' },
      'terms-only': { type: 'boolean', default: false },
    },
  });
  const source = values.source as SurfaceSource | undefined;
  if (source !== undefined && !SOURCES.includes(source)) throw new Error('source_invalid');
  const out = values.out ?? join(homedir(), 'renoda-cv216/surfaces');
  if (!isAbsolute(out)) throw new Error('out_not_absolute');
  const deps: FetchDeps = {
    // CV2-16b1b §3.1: the one hand-run Mac fetch; every URL is allow-listed and host-checked in surface-fetch.ts.
    // eslint-disable-next-line no-restricted-globals -- reviewed exception, not part of the importer runtime
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  };
  if (values['terms-only']) {
    if (values.only !== undefined || values.selection !== undefined)
      throw new Error('terms_only_takes_source_and_out');
    const list = source ? [source] : SOURCES;
    for (const [i, s] of list.entries()) {
      if (i > 0) await deps.sleep(AMBIENTCG_ITEM_GAP_MS);
      console.log(JSON.stringify(await fetchTerms({ source: s, out, ...deps })));
    }
    return;
  }
  if (!source) throw new Error('source_required');
  const selectionPath = values.selection ?? DEFAULT_SELECTION;
  if (!isAbsolute(selectionPath)) throw new Error('selection_not_absolute');
  if (!existsSync(selectionPath)) throw new Error('surface_selection_missing');
  const selection: unknown = JSON.parse(await readFile(selectionPath, 'utf8'));
  const requests: string[] = [];
  const receipts = await fetchSource({
    selection,
    source,
    only: values.only,
    out,
    requests,
    ...deps,
  });
  console.log(
    JSON.stringify({ source, out, requests, items: receipts.map((r) => r.key) }, null, 2),
  );
}

main().catch((e: unknown) => {
  console.error(`surface-fetch: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
