import type { CandidateContext, CandidateResult, CandidateSlot } from '../../../src/ai/candidate-query.types';

export interface CandidatesPort { candidatesFor(slot: CandidateSlot, ctx: CandidateContext): Promise<CandidateResult> }

export interface RecordedCall {
  slot: CandidateSlot;
  /** Everything of the context except the room (kept out of the log; the room is known from the cell). */
  ctx: Omit<CandidateContext, 'room'>;
  result: CandidateResult;
}

/**
 * Seam S2: a decorator around `ports.candidates`. It records every `(CandidateSlot, CandidateContext, CandidateResult)` the
 * pipeline asks for, strict and relaxed, and changes nothing. Nothing is re-composed from `candidateSlotFor`, so a lever applied
 * to the pipeline needs no second implementation in the harness.
 */
export class CandidateRecorder implements CandidatesPort {
  readonly calls: RecordedCall[] = [];

  constructor(private readonly inner: CandidatesPort) {}

  candidatesFor = async (slot: CandidateSlot, ctx: CandidateContext): Promise<CandidateResult> => {
    const result = await this.inner.candidatesFor(slot, ctx);
    const { room: _room, ...rest } = ctx;
    this.calls.push({ slot: { ...slot }, ctx: { ...rest }, result });
    return result;
  };

  forSlot(slotId: string): RecordedCall[] { return this.calls.filter((c) => c.slot.slotId === slotId); }
}

/** The counts the pipeline hands to its optional `observe.relations` port after a successful A5 parse (AI-07 E6b `relationStats`). */
export interface RelationStatsView {
  a5Items: number; dropped: number; trimmed: number; forgotten: number; nullItemDrops: number; bare?: number; belowFloor?: number;
  /** AI-17b: the relations chunks (absent when A5 ran as one request) and the chunk-only counters. */
  chunks?: RelationChunkView[]; foreign?: number; splitClosures?: number; cycleBreaks?: number;
}

/** AI-17b: one relations chunk as the pipeline's observer reports it (`RelationChunkStats`). */
export interface RelationChunkView { items: number; others: number; outcome: 'ok' | 'retried' | 'failed'; ms: number; maxTokens: number; retryReason?: string; failReason?: string }

/** Seam next to S2: records the pipeline's `relationStats` (the last A5 parse of the proposal); changes nothing. */
export class RelationsRecorder {
  last: RelationStatsView | null = null;
  /** AI-07 E6d: the candidate phase timing the pipeline reports through `observe.candidates`. */
  candidatePhase: CandidatePhaseView | null = null;

  /** AI-07 E8: what the server cut from the brief (`observe.brief`, counts only). */
  briefTrim: BriefTrimView | null = null;

  relations = (stats: RelationStatsView): void => { this.last = { ...stats, ...(stats.chunks ? { chunks: stats.chunks.map((c) => ({ ...c })) } : {}) }; };
  brief = (stats: BriefTrimView): void => { this.briefTrim = { ...stats }; };
  candidates = (stats: CandidatePhaseView): void => { this.candidatePhase = { ...stats, slots: stats.slots.map((s) => ({ ...s })) }; };
}

/** The pipeline's `BriefTrimStats` (AI-07 E8): slots cut as `TOO_MANY_SLOTS`, styles and accents cut; typed here like the others. */
export interface BriefTrimView {
  slots: number; style: number; accents: number;
  /** AI-07 E10e-w: unasked door/window brief slots left out silently. Optional: the pipeline before E10e-w did not send it. */
  openings?: number;
}

/** The pipeline's `CandidatePhaseStats` (AI-07 E6d), typed here so the harness does not depend on its declaration. */
export interface CandidatePhaseView { phaseMs: number; slots: { slotId: string; queries: number; ms: number }[]; unfinished: number }

/** The per-cell summary written to the results (`CellResult.candidatePhase`). */
export function cellCandidatePhase(view: CandidatePhaseView | null): { phaseMs: number; queries: number; maxSlotMs: number; maxSlotQueries: number; unfinished: number } | undefined {
  if (!view) return undefined;
  return {
    phaseMs: view.phaseMs, queries: view.slots.reduce((n, s) => n + s.queries, 0),
    maxSlotMs: Math.max(0, ...view.slots.map((s) => s.ms)), maxSlotQueries: Math.max(0, ...view.slots.map((s) => s.queries)), unfinished: view.unfinished,
  };
}
