/**
 * OC-12 D2 (paid, approved by the owner 2026-11-26): today's route as the baseline — a stored Apple scan (USDZ) uploaded
 * again to a product on the TEST stack, the existing worker pipeline then runs (conversion, checks, the judge, the refine);
 * the command waits for the asset's final status and saves what the vendor's API shows. One command:
 *
 *   VENDOR_TOKEN=… pnpm --filter @keyif/photo-model exec tsx experiments/oc12/d2-route.ts \
 *     --api http://127.0.0.1:3100/api/v1 --product <productId> --usdz <scan.usdz> --own-scan [--runs 1] [--dry-run]
 *
 * Budget: the route reports no cost to the vendor, so each run reserves an upper bound of 1.5 USD in the one ledger
 * (`budget.ts`; D2 ≤ 6 USD, all ≤ 12 USD) BEFORE the upload and keeps it; at most 4 runs. The bound is an assumption
 * (OC-11's paid re-run was estimated at 0.6–1.0 USD: docs/tasks/capture/OC-11-ai-directed-repair.md:1823). The actual cost
 * is in the API's own AI usage ledger and the provider's invoice: reconcile after the runs (Margin's condition), and set
 * the test stack's AI ceilings (AI_CAPTURE_* budgets) at or below the bound before running. Refuses a URL that is not
 * local (only http://127.0.0.1 / localhost / *.local) — never the live API. The token is read from the environment only,
 * never printed or written. `--own-scan` confirms the scan is the owner's or the team's (CLO).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BudgetError, ledgerPath as defaultLedger, reserve, withLedgerLock } from './budget.js';

export const D2_BOUND_USD = 1.5;
export const D2_MAX_RUNS = 4;
const TERMINAL = new Set(['ADMIN_REVIEW', 'VALIDATED', 'REJECTED', 'FAILED']);

export type D2Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: FormData }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface D2Options {
  api: string; product: string; usdz: string; runs: number; out: string; dryRun: boolean; ownScan?: boolean;
  token?: string; fetch?: D2Fetch; pollMs?: number; maxPolls?: number; log?: (line: string) => void; ledger?: string;
}

/** Only a local test stack: never the live API. */
export function isLocalApi(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname.endsWith('.local'));
  } catch { return false; }
}

export async function runD2(options: D2Options): Promise<{ run: number; assetId: string | null; status: string; usd: number }[]> {
  if (!isLocalApi(options.api)) throw new BudgetError(`--api must be the local test stack (127.0.0.1, localhost or *.local), not ${options.api}`);
  if (!/^[0-9a-f-]{36}$/i.test(options.product)) throw new Error('--product must be a product id (UUID)');
  if (!(Number.isInteger(options.runs) && options.runs >= 1 && options.runs <= D2_MAX_RUNS)) throw new BudgetError(`--runs must be 1–${D2_MAX_RUNS}`);
  if (options.dryRun) return runD2Inner(options);
  if (!options.ownScan) throw new BudgetError('--own-scan is required: only the owner\'s or the team\'s own scan (CLO); nothing was sent');
  if (!options.token) throw new BudgetError('VENDOR_TOKEN is not set; nothing was sent');
  return withLedgerLock(options.ledger ?? defaultLedger(), () => runD2Inner(options));
}

async function runD2Inner(options: D2Options): Promise<{ run: number; assetId: string | null; status: string; usd: number }[]> {
  const log = options.log ?? ((line: string) => console.info(line));
  const doFetch: D2Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const base = options.api.replace(/\/$/, '');
  const usdz = readFileSync(options.usdz);
  const results: { run: number; assetId: string | null; status: string; usd: number }[] = [];
  mkdirSync(join(options.out, 'D2'), { recursive: true });
  for (let run = 1; run <= options.runs; run++) {
    if (options.dryRun) {
      log(`[D2] dry run ${run}/${options.runs}: would upload ${basename(options.usdz)} (${usdz.byteLength} bytes) to ${base}/vendor/products/${options.product}/assets/upload; nothing sent, 0 USD (a real run reserves ${D2_BOUND_USD} USD)`);
      results.push({ run, assetId: null, status: 'DRY_RUN', usd: 0 });
      continue;
    }
    const ledger = options.ledger ?? defaultLedger();
    log(reserve(ledger, 'D2', D2_BOUND_USD, `run ${run}: ${basename(options.usdz)} (bound kept; reconcile with the AI usage ledger and invoice)`).line);
    const headers = { authorization: `Bearer ${options.token!}` };
    const body = new FormData();
    body.append('file', new Blob([usdz], { type: 'model/vnd.usdz+zip' }), 'model.usdz');
    const uploaded = await doFetch(`${base}/vendor/products/${options.product}/assets/upload`, { method: 'POST', headers, body });
    if (!uploaded.ok) throw new Error(`upload answered ${uploaded.status} (the bound stays in the ledger)`);
    const asset = await uploaded.json() as { id?: string };
    let status = 'PENDING';
    let latest: unknown = null;
    for (let poll = 0; poll < (options.maxPolls ?? 360) && !TERMINAL.has(status); poll++) {
      await new Promise((done) => setTimeout(done, options.pollMs ?? 10_000));
      latest = await (await doFetch(`${base}/vendor/products/${options.product}/assets`, { method: 'GET', headers })).json();
      const list = Array.isArray(latest) ? latest as { id: string; status: string }[] : [];
      status = list.find((a) => a.id === asset.id)?.status ?? status;
    }
    writeFileSync(join(options.out, 'D2', `run-${run}.json`), `${JSON.stringify({ run, assetId: asset.id ?? null, status, assets: latest }, null, 2)}\n`);
    log(`[D2] run ${run}: asset ${asset.id ?? '?'} ended ${status}`);
    results.push({ run, assetId: asset.id ?? null, status, usd: D2_BOUND_USD });
  }
  return results;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = resolve(arg('out') ?? resolve(import.meta.dirname, '../../../../oc12-experiments-out'));
  runD2({
    api: arg('api') ?? '', product: arg('product') ?? '', usdz: arg('usdz') ?? '', runs: Number(arg('runs') ?? '1'), out,
    dryRun: process.argv.includes('--dry-run'), ownScan: process.argv.includes('--own-scan'), token: process.env.VENDOR_TOKEN,
  }).then(
    (results) => console.info(`[D2] ${results.length} run(s); output in ${out}`),
    (error: unknown) => { console.error(`[D2] stopped: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); },
  );
}
