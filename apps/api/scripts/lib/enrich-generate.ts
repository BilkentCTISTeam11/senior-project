import type { EnrichProduct } from '../../src/ai/enrich/enrich.service';
import { DryRunError } from './enrich-dry-run';
import type { DryRunRecord } from './enrich-render';

export interface GenerateOptions { runId: string; capMicroUsd: bigint; withImage: boolean; limit: number | null; resume: boolean }
const FLAGS = new Set(['--run-id', '--cap-usd', '--limit']);
const SWITCHES = new Set(['--with-image', '--no-image', '--resume']);

export function assertRunIdValue(runId: string): void {
  if (!/^[a-z0-9._-]+$/.test(runId) || ['.', '..'].includes(runId)) throw new DryRunError('Invalid --run-id');
}
/** Full-catalogue generation: spending cap is mandatory (0 < n <= 10 USD). Image input is on unless --no-image. */
export function generateOptions(args: string[]): GenerateOptions {
  const values = new Map<string, string>(); const switches = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (SWITCHES.has(key) && !switches.has(key)) { switches.add(key); continue; }
    if (!FLAGS.has(key) || values.has(key) || !args[i + 1] || args[i + 1]!.startsWith('--')) throw new DryRunError('Invalid generate arguments');
    values.set(key, args[++i]!);
  }
  if (switches.has('--with-image') && switches.has('--no-image')) throw new DryRunError('--with-image and --no-image conflict');
  const runId = values.get('--run-id') ?? '';
  assertRunIdValue(runId);
  const dollars = values.get('--cap-usd');
  if (dollars === undefined) throw new DryRunError('--cap-usd is required');
  if (!/^\d+(\.\d{1,6})?$/.test(dollars) || Number(dollars) <= 0 || Number(dollars) > 10) throw new DryRunError('--cap-usd must be >0 and <=10');
  const limitText = values.get('--limit');
  let limit: number | null = null;
  if (limitText !== undefined) {
    limit = Number(limitText);
    if (!/^\d+$/.test(limitText) || !Number.isSafeInteger(limit) || limit < 1) throw new DryRunError('--limit must be a positive integer');
  }
  return { runId, capMicroUsd: BigInt(Math.round(Number(dollars) * 1_000_000)), withImage: !switches.has('--no-image'), limit, resume: switches.has('--resume') };
}

/** Fill-only later makes products with all three tag fields filled pointless to enrich. */
export const needsEnrichment = (p: Pick<EnrichProduct, 'colours' | 'materials' | 'styleTags'>): boolean =>
  p.colours.length === 0 || p.materials.length === 0 || p.styleTags.length === 0;

export function selectCandidates<T extends Pick<EnrichProduct, 'id' | 'colours' | 'materials' | 'styleTags'>>(rows: T[], limit: number | null): { candidates: T[]; excluded: number } {
  const ordered = [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const candidates = ordered.filter(needsEnrichment);
  return { candidates: limit === null ? candidates : candidates.slice(0, limit), excluded: ordered.length - candidates.length };
}

export const isSuccessful = (r: Pick<DryRunRecord, 'result' | 'error' | 'skipped' | 'pending'>): boolean => !!r.result && !r.error && !r.skipped && !r.pending;

/** Resume: skip products with a successful previous result for the SAME input hash; everything else is (re)run. */
export function planResume<P extends { id: string }>(products: P[], previous: DryRunRecord[], hashOf: (p: P) => string): { toRun: P[]; reused: DryRunRecord[]; carried: DryRunRecord[] } {
  const done = new Map<string, DryRunRecord>();
  for (const r of previous) if (isSuccessful(r)) done.set(r.input.id, r);
  const toRun: P[] = []; const reusedIds = new Set<string>();
  for (const p of products) {
    const prior = done.get(p.id);
    if (prior && prior.inputHash === hashOf(p)) reusedIds.add(p.id); else toRun.push(p);
  }
  const rerun = new Set(toRun.map((p) => p.id));
  // Previous records stay unless this invocation is about to replace them.
  const carried = previous.filter((r) => !rerun.has(r.input.id));
  return { toRun, reused: carried.filter((r) => reusedIds.has(r.input.id)), carried };
}
