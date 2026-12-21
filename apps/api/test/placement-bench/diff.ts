import { readFileSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';

/**
 * AI-31 section 8: which scenes changed their final layout between two bench runs, so the owner re-rates only those.
 *
 * `benchDiff(prev, next)` reads two `results.json` files (the `{ meta, summary, results }` the runner writes; a bare results array
 * also works) and compares `finalScene.items` pose by pose: item id, product, x, y, z and rotationY (tolerance 1e-4, i.e. 0.1 mm).
 * An item present on one side only, or a changed product, also counts as a change. Scenes on one side only are `added` / `removed`.
 * Held-out rows are listed, flagged, but never need a re-rating decision from tuning.
 * CLI: `pnpm --filter @keyif/api bench:placement --diff <prev/results.json> [--next <next/results.json>]`
 * (without `--next` the run executes first and is diffed against `out/placement-bench/<run-id>/results.json`).
 */
export interface BenchDiff { changed: string[]; unchanged: string[]; added: string[]; removed: string[]; details: Record<string, string[]> }
type Row = { id: string; heldout?: boolean; finalScene?: Pick<SceneDocument, 'items'> };
export const POSE_TOLERANCE = 1e-4;

export function readRows(path: string): Row[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { results?: Row[] } | Row[];
  const rows = Array.isArray(raw) ? raw : raw.results;
  if (!Array.isArray(rows)) throw new Error(`Not a bench results file: ${path}`);
  return rows;
}

export function poseChanges(prev: Row, next: Row): string[] {
  const a = new Map((prev.finalScene?.items ?? []).map((i) => [i.id, i])), b = new Map((next.finalScene?.items ?? []).map((i) => [i.id, i]));
  const out: string[] = [];
  for (const [id, x] of a) {
    const y = b.get(id);
    if (!y) { out.push(`${id}: removed`); continue; }
    if (x.productId !== y.productId) { out.push(`${id}: product ${x.productId} -> ${y.productId}`); continue; }
    const delta = Math.max(Math.abs(x.position.x - y.position.x), Math.abs(x.position.y - y.position.y), Math.abs(x.position.z - y.position.z), Math.abs(x.rotationY - y.rotationY));
    if (!(delta <= POSE_TOLERANCE)) out.push(`${id}: moved ${delta.toFixed(3)}`);
  }
  for (const id of b.keys()) if (!a.has(id)) out.push(`${id}: added`);
  return out;
}

export function benchDiff(prevResultsPath: string, nextResultsPath: string): BenchDiff {
  const prev = new Map(readRows(prevResultsPath).map((r) => [r.id, r])), next = new Map(readRows(nextResultsPath).map((r) => [r.id, r]));
  const out: BenchDiff = { changed: [], unchanged: [], added: [], removed: [], details: {} };
  for (const [id, row] of next) {
    const before = prev.get(id);
    if (!before) { out.added.push(id); continue; }
    const changes = poseChanges(before, row);
    if (changes.length) { out.changed.push(id); out.details[id] = changes; } else out.unchanged.push(id);
  }
  for (const id of prev.keys()) if (!next.has(id)) out.removed.push(id);
  return out;
}
