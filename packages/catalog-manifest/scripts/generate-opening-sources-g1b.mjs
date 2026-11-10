#!/usr/bin/env node
/**
 * CV2-16g1b: writes `data/selection-r2-sources/opening-sources-g1b.json` (the 21 sliding door rows: barn, pocket, sürme). Never hand-edit the file.
 *
 *   node scripts/generate-opening-sources-g1b.mjs (--receipts DIR | --from-tables) [--out FILE] [--receipts-out FILE] [--check]
 *
 * DIR holds one `<assetId>/receipt.json` per asset (the 21 ids of `G1B_ASSET_IDS`; an unknown id is refused). A receipt that disagrees with the
 * reviewed tables (outer size, clear size, slide depth, travel, per-node bounds, z layout, triangles, min y) is refused (`opening_receipt_mismatch`). The sources rows carry
 * table values only (the measured numbers stay in the receipts), so `--from-tables` writes the identical bytes without receipts.
 * `--check` writes nothing and exits 1 unless the committed file equals the recomputed bytes (`opening_sources_drift`).
 * Needs `pnpm --filter @keyif/catalog-manifest build` first (imports `../dist/opening-g1b.js`).
 *
 * `--receipts-out FILE` (with --receipts) also writes the delta's aggregated receipts file (`g1bOpeningReceipts`, the `fixReceiptsSha256` input) and
 * prints its sha256; a dry-run receipt is refused (`opening_receipt_dry_run`).
 */
import console from 'node:console';
import process from 'node:process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const lib = await import('../dist/opening-g1b.js');
const { stableJson } = await import('../dist/index.js');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const check = args.includes('--check');
const receiptsDir = flag('--receipts');
const out = resolve(
  flag('--out') ?? resolve(here, '../data/selection-r2-sources/opening-sources-g1b.json'),
);

let bytes;
if (receiptsDir) {
  const receipts = readdirSync(receiptsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^kapi-(barn|cep|surme)-/.test(d.name))
    .map((d) => JSON.parse(readFileSync(resolve(receiptsDir, d.name, 'receipt.json'), 'utf8')));
  bytes = lib.g1bSourcesBytes(lib.g1bSourceRowsFromReceipts(receipts));
  const receiptsOut = flag('--receipts-out');
  if (receiptsOut && !check) {
    const text = stableJson(lib.g1bOpeningReceipts(receipts));
    writeFileSync(resolve(receiptsOut), text);
    console.log(`wrote ${receiptsOut} sha256=${createHash('sha256').update(text).digest('hex')}`);
  }
} else if (args.includes('--from-tables') || check) {
  bytes = lib.g1bExpectedSourcesBytes();
} else {
  console.error('--receipts DIR or --from-tables is required');
  process.exit(2);
}
if (check) {
  const current = readFileSync(out, 'utf8');
  if (current !== bytes) {
    console.error('opening_sources_drift');
    process.exit(1);
  }
  console.log(`ok ${createHash('sha256').update(bytes).digest('hex')}`);
} else {
  writeFileSync(out, bytes);
  console.log(`wrote ${out} sha256=${createHash('sha256').update(bytes).digest('hex')}`);
}
