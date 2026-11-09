#!/usr/bin/env node
/**
 * CV2-16g1a: writes `data/selection-r2-sources/opening-sources-g1a.json` from the Blender generator's receipts. Never hand-edit the file.
 *
 *   node scripts/generate-opening-sources-g1a.mjs --receipts DIR [--out FILE] [--receipts-out FILE] [--check]
 *
 * DIR holds one `<assetId>/receipt.json` per asset (the 15 ids of `G1A_ASSET_IDS`; a hand-suffixed or unknown id is refused). The rows are
 * rebuilt from the receipts' measured dimensions (`g1aSourceRowsFromReceipts` refuses any receipt that disagrees with the reviewed leaf
 * table: `opening_receipt_mismatch`). `--check` writes nothing and exits 1 unless the committed file equals the recomputed bytes
 * (`opening_sources_drift`). Needs `pnpm --filter @keyif/catalog-manifest build` first (imports `../dist/opening-g1a.js`).
 *
 * `--receipts-out FILE` also writes the delta's aggregated receipts file (`g1aOpeningReceipts`, the `fixReceiptsSha256` input) and prints its sha256.
 *
 *   --receipts omitted with --check: checks the committed file against the reviewed leaf table alone (no receipts).
 */
import console from 'node:console';
import process from 'node:process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const lib = await import('../dist/opening-g1a.js');
const { stableJson } = await import('../dist/index.js');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const check = args.includes('--check');
const receiptsDir = flag('--receipts');
const out = resolve(
  flag('--out') ?? resolve(here, '../data/selection-r2-sources/opening-sources-g1a.json'),
);

let bytes;
if (receiptsDir) {
  const receipts = readdirSync(receiptsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('kapi-'))
    .map((d) => JSON.parse(readFileSync(resolve(receiptsDir, d.name, 'receipt.json'), 'utf8')));
  bytes = lib.g1aSourcesBytes(lib.g1aSourceRowsFromReceipts(receipts));
  const receiptsOut = flag('--receipts-out');
  if (receiptsOut && !check) {
    const text = stableJson(lib.g1aOpeningReceipts(receipts));
    writeFileSync(resolve(receiptsOut), text);
    console.log(`wrote ${receiptsOut} sha256=${createHash('sha256').update(text).digest('hex')}`);
  }
} else if (check) {
  bytes = lib.g1aExpectedSourcesBytes();
} else {
  console.error('--receipts DIR is required (or --check alone)');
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
