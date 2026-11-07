import { Client } from 'pg';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CATEGORY_TREE } from '../../../src/ai/propose/vocabulary';
import { buildFixture, type PriceSources } from './catalogue-builder';
import { CATEGORY_SPECS } from './fixture-spec';

/**
 * One-off, READ-ONLY price extraction (AI-07 "Price extraction"). It is the only file that names the source catalogue database,
 * and it never writes to it. Read-only is enforced three times, from the outside in:
 *   1. the connection starts with `default_transaction_read_only=on` (libpq `options`), so every transaction is read-only;
 *   2. the work runs in `BEGIN READ ONLY`, which the server enforces even if (1) were removed;
 *   3. the statement list is exactly one SELECT (`EXTRACT_SQL`), asserted by the unit spec.
 * The result is percentiles per category (15 / 50 / 85), written into `catalogue.fixture.json` with their source; no product
 * row, name or id is copied. Surface, door and window prices stay manual.
 *
 *   SOURCE_DATABASE_URL=postgresql://localhost:5432/keyif_catalog pnpm --filter @keyif/api exec tsx test/live/eval/extract-prices.ts
 */
export const SOURCE_DATABASE = 'keyif_catalog';
export const READ_ONLY_OPTIONS = '-c default_transaction_read_only=on';
export const EXTRACT_SQL = `SELECT c.slug AS slug, p.price::float8 AS price
FROM products p
JOIN categories c ON c.id = p.category_id
WHERE p.status = 'ACTIVE' AND p.kind = 'OBJECT' AND p.deleted_at IS NULL AND p.currency = 'TRY' AND p.is_bundle = false`;
/** Leaves that a later migration added to the category tree (`20261024090000_catalog_kirlent_leaf`) but the AI vocabulary does not list: known, never planned, never in the fixture. */
export const MIGRATION_ONLY_SLUGS: ReadonlySet<string> = new Set(['kirlent']);
/** Fewer real rows than this and a category keeps its manual percentiles. */
export const MIN_ROWS = 3;
const MANUAL_ONLY = new Set(CATEGORY_SPECS.filter((s) => s.kind === 'SURFACE' || 'opening' in s).map((s) => s.slug));

export function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Percentiles per category; throws on any slug the branch's category tree does not know. */
export function percentilesOf(rows: readonly { slug: string; price: number }[], at: string): PriceSources {
  const unknown = [...new Set(rows.map((r) => r.slug))].filter((slug) => !(slug in CATEGORY_TREE) && !MIGRATION_ONLY_SLUGS.has(slug));
  if (unknown.length > 0) throw new Error(`price extraction: ${unknown.length} category slug(s) unknown to this branch's tree: ${unknown.sort().join(', ')}`);
  const by = new Map<string, number[]>();
  for (const r of rows) {
    if (!Number.isFinite(r.price) || r.price <= 0) continue;
    by.set(r.slug, [...(by.get(r.slug) ?? []), r.price]);
  }
  const out: PriceSources = {};
  for (const [slug, prices] of by) {
    if (MANUAL_ONLY.has(slug) || prices.length < MIN_ROWS || !CATEGORY_SPECS.some((s) => s.slug === slug)) continue;
    const sorted = [...prices].sort((a, b) => a - b);
    // A flat sample (all rows near one price) would collapse the budget / mid / premium spread: keep the manual triple.
    if (percentile(sorted, 0.85) < 1.3 * percentile(sorted, 0.15)) continue;
    out[slug] = {
      p: [percentile(sorted, 0.15), percentile(sorted, 0.5), percentile(sorted, 0.85)].map((v) => Math.round(v)) as [number, number, number],
      source: { db: SOURCE_DATABASE, at, rowCount: sorted.length },
    };
  }
  return out;
}

async function main(): Promise<void> {
  const raw = process.env.SOURCE_DATABASE_URL;
  if (!raw) throw new Error('extract-prices: set SOURCE_DATABASE_URL (a local source catalogue database)');
  const url = new URL(raw);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname) || decodeURIComponent(url.pathname.slice(1)) !== SOURCE_DATABASE) {
    throw new Error('extract-prices: the source must be the local source catalogue database');
  }
  const client = new Client({ connectionString: raw, options: READ_ONLY_OPTIONS });
  await client.connect();
  let rows: { slug: string; price: number }[];
  try {
    await client.query('BEGIN READ ONLY');
    const ro = await client.query('SHOW transaction_read_only');
    if (ro.rows[0]?.transaction_read_only !== 'on') throw new Error('extract-prices: the session is not read-only');
    rows = (await client.query<{ slug: string; price: number }>(EXTRACT_SQL)).rows;
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
  const fixture = buildFixture(percentilesOf(rows, new Date().toISOString()));
  writeFileSync(resolve(__dirname, 'catalogue.fixture.json'), `${JSON.stringify(fixture, null, 2)}\n`);
  const real = Object.values(fixture.priceSources).filter((s) => s.source !== 'manual').length;
  process.stdout.write(`rows ${rows.length}, categories from the source ${real}, manual ${Object.keys(fixture.priceSources).length - real}, products ${fixture.products.length}, hash ${fixture.hash}\n`);
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  main().catch((error: unknown) => { process.stderr.write(`${error instanceof Error ? error.message : 'failed'}\n`); process.exit(1); });
}
