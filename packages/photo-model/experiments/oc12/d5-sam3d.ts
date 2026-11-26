/**
 * OC-12 D5 (paid, approved by the owner 2026-11-26; rule 39b: a COMPARISON ONLY, never shipped): fal.ai
 * `fal-ai/sam-3/3d-objects` (the only fal model the owner named) on one product photo each. One command:
 *
 *   FAL_KEY=… pnpm --filter @keyif/photo-model exec tsx experiments/oc12/d5-sam3d.ts \
 *     --images <file.jpg>[,<file.jpg>…] --prompt "chair" [--out <repo>/oc12-experiments-out] [--dry-run]
 *
 * Price: 0.02 USD per generation (docs/tasks/catalog/CV2-00-catalog-plan.md:197). Each call reserves twice that (0.04)
 * in the shared ledger (D5 ≤ 2 USD, all ≤ 12 USD) and at most 10 images are taken per run. Input as the catalog plan
 * records it: `image_url` (a data URI of the photo resized to 1568 px) and `prompt` (the object's label). Assumption, not
 * verified here: fal accepts a data URI as `image_url`. The answer JSON is saved whole; no file it links is downloaded
 * (the comparison is done by hand). The key is read from the environment only, never printed or written.
 * CLO condition (docs/tasks/capture/OC-12-clo-opinion.md): only the owner's or the team's own photos, never a vendor's;
 * a paid run needs `--own-photos` (the operator confirms it).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { BudgetError, ledgerPath as defaultLedger, reserve, withLedgerLock } from './budget.js';
import type { Fetch } from './d4b-structure.js';

export const D5_ENDPOINT = 'fal-ai/sam-3/3d-objects';
export const D5_LISTED_USD = 0.02;
export const D5_BOUND_USD = 2 * D5_LISTED_USD;
export const D5_MAX_IMAGES = 10;
const QUEUE = 'https://queue.fal.run';

type D5Options = { images: string[]; prompt: string; out: string; dryRun: boolean; ownPhotos?: boolean; key?: string; fetch?: Fetch; pollMs?: number; log?: (line: string) => void; ledger?: string };

export async function runD5(options: D5Options): Promise<{ image: string; response: unknown; usd: number }[]> {
  if (options.dryRun) return runD5Inner(options);
  return withLedgerLock(options.ledger ?? defaultLedger(), () => runD5Inner(options));
}

async function runD5Inner(options: D5Options): Promise<{ image: string; response: unknown; usd: number }[]> {
  const log = options.log ?? ((line: string) => console.info(line));
  const doFetch: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  if (options.images.length > D5_MAX_IMAGES) throw new BudgetError(`At most ${D5_MAX_IMAGES} images per run`);
  if (!options.dryRun && !options.ownPhotos) throw new BudgetError('--own-photos is required: only the owner\'s or the team\'s own photos (CLO); nothing was sent');
  if (!options.dryRun && !options.key) throw new BudgetError('FAL_KEY is not set; nothing was sent');
  if (!/^[\p{L}\p{N} -]{1,40}$/u.test(options.prompt)) throw new Error('--prompt must be a short object label');
  const ledgerPath = options.ledger ?? defaultLedger();
  const results: { image: string; response: unknown; usd: number }[] = [];
  mkdirSync(join(options.out, 'D5'), { recursive: true });
  for (const image of options.images) {
    const jpeg = await sharp(readFileSync(image)).rotate().resize({ width: 1568, height: 1568, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    const input = { image_url: `data:image/jpeg;base64,${jpeg.toString('base64')}`, prompt: options.prompt };
    let response: unknown;
    let usd = 0;
    if (options.dryRun) {
      response = { dryRun: true, endpoint: D5_ENDPOINT, inputBytes: jpeg.byteLength };
      log(`[D5] dry run ${basename(image)}: nothing sent, 0 USD`);
    } else {
      // The bound is written as spent before the call and kept (fal reports no price per call; reconcile with the invoice).
      log(reserve(ledgerPath, 'D5', D5_BOUND_USD, `${basename(image)}: queued`).line);
      const headers = { 'content-type': 'application/json', authorization: `Key ${options.key!}` };
      const queued = await doFetch(`${QUEUE}/${D5_ENDPOINT}`, { method: 'POST', headers, body: JSON.stringify(input) });
      usd = D5_BOUND_USD;
      if (!queued.ok) throw new Error(`fal answered ${queued.status}`);
      const { status_url: statusUrl, response_url: responseUrl } = await queued.json() as { status_url: string; response_url: string };
      for (let i = 0; i < 120; i++) {
        const status = await (await doFetch(statusUrl, { method: 'GET', headers, body: '' })).json() as { status?: string };
        if (status.status === 'COMPLETED') break;
        if (i === 119) throw new Error('fal did not finish in time');
        await new Promise((done) => setTimeout(done, options.pollMs ?? 5_000));
      }
      response = await (await doFetch(responseUrl, { method: 'GET', headers, body: '' })).json();
      log(`[D5] ${basename(image)}: done (≤ ${D5_BOUND_USD} USD recorded)`);
    }
    writeFileSync(join(options.out, 'D5', `${basename(image)}${options.dryRun ? '.dry' : ''}.json`), `${JSON.stringify({ image: basename(image), prompt: options.prompt, response, usd }, null, 2)}\n`);
    results.push({ image, response, usd });
  }
  return results;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const images = (arg('images') ?? '').split(',').filter(Boolean);
  const out = resolve(arg('out') ?? resolve(import.meta.dirname, '../../../../oc12-experiments-out'));
  if (images.length === 0) { console.error('--images <file>[,<file>…] is required'); process.exit(2); }
  runD5({ images, prompt: arg('prompt') ?? 'furniture', out, dryRun: process.argv.includes('--dry-run'), ownPhotos: process.argv.includes('--own-photos'), key: process.env.FAL_KEY }).then(
    (results) => console.info(`[D5] ${results.length} image(s); output in ${out}`),
    (error: unknown) => { console.error(`[D5] stopped: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); },
  );
}
