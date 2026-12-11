import { createHash } from 'node:crypto';
import type { EnrichProduct } from '../../src/ai/enrich/enrich.service';
import { ENRICH_COLOURS, ENRICH_MATERIALS, ENRICH_STYLES } from '../../src/ai/enrich/vocab';
import { DryRunError } from './enrich-dry-run';

export type Confidence = 'low' | 'medium' | 'high';
export const TAG_FIELDS = ['colours', 'materials', 'styleTags'] as const;
export type TagField = typeof TAG_FIELDS[number];
export type Tags = Record<TagField, string[]>;
const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

export interface ApplyOptions { mode: 'dry' | 'write' | 'revert'; results: string | null; revert: string | null; minConfidence: Confidence }
export function applyOptions(args: string[]): ApplyOptions {
  const values = new Map<string, string>(); const switches = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if ((key === '--dry' || key === '--write') && !switches.has(key)) { switches.add(key); continue; }
    if (!['--results', '--revert', '--min-confidence'].includes(key) || values.has(key) || !args[i + 1] || args[i + 1]!.startsWith('--')) throw new DryRunError('Invalid apply arguments');
    values.set(key, args[++i]!);
  }
  const revert = values.get('--revert') ?? null, results = values.get('--results') ?? null;
  if (switches.has('--dry') && switches.has('--write')) throw new DryRunError('--dry and --write conflict');
  if (revert && (switches.has('--write') || switches.has('--dry') || results)) throw new DryRunError('--revert cannot be combined with --results/--dry/--write');
  if (!revert && !results) throw new DryRunError('--results is required');
  const minConfidence = (values.get('--min-confidence') ?? 'medium') as Confidence;
  if (!(minConfidence in RANK)) throw new DryRunError('--min-confidence must be low, medium or high');
  return { mode: revert ? 'revert' : switches.has('--write') ? 'write' : 'dry', results, revert, minConfidence };
}

/** Hash of the vendor-authored content only: tag fields (and the image) are excluded so filling tags never makes a record stale. */
export type HashInput = Pick<EnrichProduct, 'name' | 'description' | 'width' | 'depth' | 'height'> & { category: { id: string } };
export function contentHash(p: HashInput): string {
  return createHash('sha256').update(JSON.stringify({
    name: p.name, description: (p.description ?? '').slice(0, 250), categoryId: p.category.id,
    dimensions: { width: p.width, depth: p.depth, height: p.height },
  })).digest('hex');
}

export interface ApplyRecord {
  input: EnrichProduct; error?: string; skipped?: boolean; pending?: boolean;
  result?: { data: { output: { colours: string[]; materials: string[]; styleTags: string[]; confidence: Confidence } } };
}
export type SkipReason = 'NO_RESULT' | 'LOW_CONFIDENCE' | 'MISSING_OR_NOT_PUBLIC' | 'STALE_INPUT' | 'NOTHING_TO_FILL' | 'DUPLICATE' | 'STALE_AT_WRITE';
const VOCAB: Record<TagField, ReadonlySet<string>> = { colours: new Set(ENRICH_COLOURS), materials: new Set(ENRICH_MATERIALS), styleTags: new Set(ENRICH_STYLES) };
/** Only values of the current vocabulary may ever reach the database. */
export const inVocab = (field: TagField, values: string[]): string[] => [...new Set(values.filter((v) => VOCAB[field].has(v)))];
/** Records are only trustworthy for the prompt/vocabulary they were generated with. */
export function assertProvenance(metadata: { promptVersion?: string } | undefined, expected: string): void {
  if (!metadata || metadata.promptVersion !== expected) throw new DryRunError(`Results were not generated with ${expected}; refusing to apply`);
}
export type FillDecision = { action: 'skip'; reason: SkipReason } | { action: 'fill'; fields: Partial<Tags>; before: Tags };

/** Fill-only: an empty current array plus a non-empty proposal sets the field; anything else is never touched. */
export function decideFill(record: ApplyRecord, current: (Tags & HashInput) | null, min: Confidence): FillDecision {
  const output = record.result?.data.output;
  if (!output || record.error || record.skipped || record.pending) return { action: 'skip', reason: 'NO_RESULT' };
  if (RANK[output.confidence] === undefined || RANK[output.confidence] < RANK[min]) return { action: 'skip', reason: 'LOW_CONFIDENCE' };
  if (!current) return { action: 'skip', reason: 'MISSING_OR_NOT_PUBLIC' };
  if (contentHash(current) !== contentHash(record.input)) return { action: 'skip', reason: 'STALE_INPUT' };
  const fields: Partial<Tags> = {};
  for (const f of TAG_FIELDS) { const proposed = inVocab(f, output[f]); if (current[f].length === 0 && proposed.length > 0) fields[f] = proposed; }
  const before = { colours: [...current.colours], materials: [...current.materials], styleTags: [...current.styleTags] };
  return Object.keys(fields).length ? { action: 'fill', fields, before } : { action: 'skip', reason: 'NOTHING_TO_FILL' };
}

/** `wrote` lists the fields this apply really filled; revert never touches any other field. */
export interface AppliedLine { id: string; before: Tags; after: Tags; wrote: TagField[] }
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
/** Restore `before` only for fields this apply wrote AND whose current value still equals `after`. */
export function decideRevert(line: AppliedLine, current: Tags | null): { restore: Partial<Tags>; conflicts: TagField[] } {
  const restore: Partial<Tags> = {}; const conflicts: TagField[] = [];
  if (!current) return { restore, conflicts };
  for (const f of line.wrote) {
    if (same(line.before[f], line.after[f])) continue;
    if (same(current[f], line.after[f])) restore[f] = [...line.before[f]]; else conflicts.push(f);
  }
  return { restore, conflicts };
}

export function parseAppliedLine(text: string): AppliedLine {
  const v = JSON.parse(text) as Partial<AppliedLine>;
  const ok = (t: unknown): t is Tags => !!t && typeof t === 'object' && TAG_FIELDS.every((f) => Array.isArray((t as Tags)[f]) && (t as Tags)[f].every((s) => typeof s === 'string'));
  if (typeof v.id !== 'string' || !ok(v.before) || !ok(v.after)) throw new DryRunError('Malformed applied file');
  if (!Array.isArray(v.wrote) || !v.wrote.every((f) => (TAG_FIELDS as readonly string[]).includes(f))) throw new DryRunError('Malformed applied file');
  return { id: v.id, before: v.before, after: v.after, wrote: v.wrote };
}
