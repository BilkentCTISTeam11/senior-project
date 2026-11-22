import { createHash } from 'node:crypto';
import { worstCaseCost } from '../../src/ai/ai.client';
import { AI_TOKEN_CAPS } from '../../src/ai/ai.types';
export class DryRunError extends Error {}
export function dryRunOptions(args: string[]) {
  const values = new Map<string, string>(); let withImage = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (key === '--with-image' && !withImage) { withImage = true; continue; }
    if (!['--run-id', '--seed', '--sample', '--cap-usd'].includes(key) || values.has(key) || !args[i + 1] || args[i + 1]!.startsWith('--')) throw new DryRunError('Invalid dry-run arguments');
    values.set(key, args[++i]!);
  }
  const runId = values.get('--run-id') ?? '', seed = values.get('--seed') ?? '';
  if (!/^[a-z0-9._-]+$/.test(runId) || ['.', '..'].includes(runId)) throw new DryRunError('Invalid --run-id');
  if (!/^-?\d+$/.test(seed) || !Number.isSafeInteger(Number(seed))) throw new DryRunError('--seed must be a safe integer');
  const sample = Number(values.get('--sample') ?? 50);
  if (!Number.isInteger(sample) || sample < 1 || sample > 50) throw new DryRunError('--sample must be 1..50');
  const dollars = values.get('--cap-usd') ?? '0.25';
  if (!/^\d+(\.\d{1,6})?$/.test(dollars) || Number(dollars) <= 0 || Number(dollars) > 0.25) throw new DryRunError('--cap-usd must be >0 and <=0.25');
  return { runId, seed: String(Number(seed)), sample, withImage, capMicroUsd: BigInt(Math.round(Number(dollars) * 1_000_000)) };
}
export function assertRunCap(spent: bigint, worstCase: bigint, cap: bigint): void {
  if (spent < 0n || worstCase < 0n || spent + worstCase > cap) throw new DryRunError('Per-run cap reached');
}
/** Same pricing helper as the client; reserve the largest prompt it admits, cold cache writes included. */
export const enrichWorstCase = (model: string) => worstCaseCost(model, 80_000, AI_TOKEN_CAPS['catalog-enrich']);
export interface SampleCandidate { id: string; category: { id: string }; vendor: { companyName: string } }
export interface SampleCategory { id: string; parentId: string | null }
/** md5(id || seed) within category/vendor strata; round-robin categories and vendors. */
export function stratifiedSample<T extends SampleCandidate>(rows: T[], categories: SampleCategory[], seed: string, limit: number): T[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const root = (id: string) => { const seen = new Set<string>(); let current = byId.get(id); while (current?.parentId && !seen.has(current.id)) { seen.add(current.id); const parent = byId.get(current.parentId); if (!parent) break; current = parent; } return current?.id ?? id; };
  const rank = (id: string) => createHash('md5').update(id + seed).digest('hex');
  const sorted = rows.map((row) => ({ row, rank: rank(row.id) })).sort((a, b) => a.rank.localeCompare(b.rank) || a.row.id.localeCompare(b.row.id)).map(({ row }) => row);
  const buckets = new Map<string, Map<string, T[]>>();
  for (const row of sorted) {
    const category = root(row.category.id); let vendors = buckets.get(category);
    if (!vendors) { vendors = new Map(); buckets.set(category, vendors); }
    const vendor = row.vendor.companyName; const items = vendors.get(vendor) ?? []; items.push(row); vendors.set(vendor, items);
  }
  const selected: T[] = [], seen = new Set<string>();
  // Guarantee both catalogue sources when present, including small samples that can hold both.
  for (const label of ['Renoda Açık Katalog', 'Stüdyo']) {
    const row = sorted.find((r) => r.vendor.companyName.includes(label) && !seen.has(r.id));
    if (row && selected.length < limit) { selected.push(row); seen.add(row.id); }
  }
  const groups = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, vendors]) => ({ vendors: [...vendors.values()], cursor: 0 }));
  while (selected.length < limit) {
    let added = false;
    for (const group of groups) {
      if (selected.length >= limit) break;
      for (let n = 0; n < group.vendors.length; n++) {
        const items = group.vendors[group.cursor++ % group.vendors.length]!;
        let row = items.shift(); while (row && seen.has(row.id)) row = items.shift();
        if (row) { selected.push(row); seen.add(row.id); added = true; break; }
      }
    }
    if (!added) break;
  }
  return selected.sort((a, b) => rank(a.id).localeCompare(rank(b.id)) || a.id.localeCompare(b.id));
}
