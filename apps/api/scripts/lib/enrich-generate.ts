import type { EnrichProduct } from '../../src/ai/enrich/enrich.service';
import { DryRunError } from './enrich-dry-run';
import type { DryRunRecord } from './enrich-render';

export interface GenerateOptions { runId: string; capMicroUsd: bigint; totalCapMicroUsd: bigint; planOnly: boolean; withImage: boolean; limit: number | null; resume: boolean }
const FLAGS = new Set(['--run-id', '--cap-usd', '--total-cap-usd', '--limit']);
const SWITCHES = new Set(['--with-image', '--no-image', '--resume', '--plan-only']);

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
  const totalText = values.get('--total-cap-usd');
  if (totalText === undefined) throw new DryRunError('--total-cap-usd is required');
  if (!/^\d+(\.\d{1,6})?$/.test(totalText) || Number(totalText) <= 0 || Number(totalText) > 50) throw new DryRunError('--total-cap-usd must be >0 and <=50');
  const limitText = values.get('--limit');
  let limit: number | null = null;
  if (limitText !== undefined) {
    limit = Number(limitText);
    if (!/^\d+$/.test(limitText) || !Number.isSafeInteger(limit) || limit < 1) throw new DryRunError('--limit must be a positive integer');
  }
  return { runId, capMicroUsd: BigInt(Math.round(Number(dollars) * 1_000_000)), totalCapMicroUsd: BigInt(Math.round(Number(totalText) * 1_000_000)), planOnly: switches.has('--plan-only'), withImage: !switches.has('--no-image'), limit, resume: switches.has('--resume') };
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

/** Resume only continues a run made with the same prompt, model and image mode (a file without promptVersion never matches). */
export function assertResumeProvenance(previous: { promptVersion?: string; model?: string; withImage?: boolean } | undefined, current: { promptVersion: string; model: string; withImage: boolean }): void {
  if (!previous || previous.promptVersion !== current.promptVersion || previous.model !== current.model || previous.withImage !== current.withImage) throw new DryRunError('--resume refused: previous prompt version, model or image mode differs');
}
/** Accounted USD of every earlier record (including ones about to be rerun and pending ones with a ledger). */
export const recordsSpendMicro = (records: DryRunRecord[]): bigint => records.reduce((s, r) => { try { return s + BigInt(r.ledger?.costMicroUsd ?? 0); } catch { return s; } }, 0n);
/** results.jsonl is append-only; the last line for a product wins and keeps the product's first position. */
export function mergeJsonl(lines: string[]): DryRunRecord[] {
  const byId = new Map<string, DryRunRecord>();
  for (const line of lines) { if (!line.trim()) continue; const r = JSON.parse(line) as DryRunRecord; byId.set(r.input.id, r); }
  return [...byId.values()];
}
/** Decides when an in-memory record is worth a new journal line: when it turns pending, and when it is final. */
export const journalKey = (r: DryRunRecord): string => r.pending ? 'pending' : 'final';
