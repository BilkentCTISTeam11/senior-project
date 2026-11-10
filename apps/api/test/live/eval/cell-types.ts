import type { LayoutQuality } from '@keyif/scene-engine';
import type { BriefTier, CellSplit, Expect, RoomKey } from './briefs';
import type { NoMatchCause } from './classify';
import type { Coverage, Gates } from './score';

export type EvalMode = 'candidates' | 'propose';

/**
 * AI-07 E6a: what A5 did with the model's relations. The first five are the pipeline's `relationStats` counts (observer port,
 * never derived from the capped `warnings`); `a5Items` counts only the items sent to A5; `bare` counts relations the model sent as
 * a bare `{ item }` (usable by rule, no model intent). `truncated`: a relations stage row with
 * outcome `truncated`; `retried`: two stage rows of one feature.
 */
export interface CellRelations {
  a5Items: number; dropped: number; trimmed: number; forgotten: number; nullItemDrops: number; bare: number; truncated: boolean; retried: boolean;
  /** AI-07 E10c: 1 when only the small-set rule accepted the answer (below the old 50 % floor); absent in older cells. */
  belowFloor?: number;
  /**
   * AI-17b, chunked cells only (absent otherwise, so older cells and aggregates read the same): every chunk (items, outcome, wall
   * ms, last maxTokens, retry/fail reason), the failed and retried chunk counts, the relations wall time (the slowest chunk: they
   * run in parallel), relations for another chunk's item (`foreign`), split pair closures and cross-chunk cycle breaks.
   */
  chunks?: { items: number; others: number; outcome: 'ok' | 'retried' | 'failed'; ms: number; maxTokens: number; retryReason?: string; failReason?: string }[];
  failedChunks?: number;
  retriedChunks?: number;
  maxChunkMs?: number;
  foreign?: number;
  splitClosures?: number;
  cycleBreaks?: number;
}

/**
 * AI-07 E9a: the solve the proposal used (the pipeline's `observe.layout`): its wall time, the solver's search budget used
 * (`LAYOUT_LIMITS.cost` / `.total`), requests, placed items, unplaced reasons and the code-scored `layoutQuality`.
 */
export interface CellLayout {
  solveMs: number;
  search: { cost: number; total: number };
  requests: number;
  placed: number;
  unplaced: Record<string, number>;
  quality: LayoutQuality;
}

/** One evaluated (brief, template, repeat) cell: one JSON line of `cells.jsonl`. Holds numbers and codes only, never text. */
export interface CellResult {
  cellKey: string;
  briefId: string;
  templateKey: RoomKey;
  repeat: number;
  split: CellSplit;
  tier: BriefTier;
  roomHint: string;
  expect: Expect;
  mode: EvalMode;
  /** `OK`, a failure code (`SAVE_RULES:VALIDATION`, `NO_CANDIDATES`, ...) or `STOPPED_AT_SELECTION`. */
  outcome: string;
  /** Aborted or invalid: never enters scores, the failure rate or paired comparisons. */
  excluded: boolean;
  excludedReason?: string;
  /** Whether the composite score counts this cell (`expect: BUDGET_TOO_LOW` cells are reported through `expectMet` only). */
  scored: boolean;
  /** For `BUDGET_TOO_LOW` briefs: did the cell end in that failure? Null for the others. */
  expectMet: boolean | null;
  failure: boolean;
  score: number | null;
  scoreAdj: number | null;
  gates: Gates | null;
  hardGateViolation: boolean;
  coverage: Coverage;
  budgetFit: number;
  utilisation: number | null;
  proposalTotal: number | null;
  unplacedHistogram: Record<string, number>;
  unplacedByCategory: Record<string, Record<string, number>>;
  noMatch: { slots: number; byCategory: Record<string, number>; causes: { category: string; cause: NoMatchCause }[]; causeHistogram: Record<string, number> };
  cheap: { picks: number; cheap: number };
  finishesOnly: boolean;
  costUsd: number;
  tokenCostUsd: number;
  calls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** `issues` since AI-07 E10c: value-free parse diagnostics of an `invalid_output` call. */
  stageCosts: { feature: string; outcome: string; costUsd: number; durationMs: number; issues?: readonly string[] }[];
  latencyMs: number;
  downgrades: number;
  repairUsed: boolean;
  warnCodes: Record<string, number>;
  briefSource: 'cache' | 'live' | null;
  /** AI-07 E6a fields; optional because cells written before E6a lack them (read as zeros). */
  relations?: CellRelations;
  /** `core.unmet?.length ?? 0`. */
  unmetCount?: number;
  /** Surface slots with a colour wish, and those whose chosen product meets it. */
  surfaceWish?: { wished: number; matched: number };
  /** `core.openingResizes?.length ?? 0`. */
  resizeSuggestions?: number;
  /** Histogram of the server-reported `core.unplaced[].cause` (the harness's own `noMatch` classifier is separate). */
  unplacedCauseHistogram?: Record<string, number>;
  /**
   * AI-07 E6d: the candidate phase (A3) from the pipeline's `observe.candidates`: wall time, total `candidatesFor` calls, the slowest
   * slot and the most queries one slot needed, and slots the 5 s phase cut off. Absent on cells written before it.
   */
  candidatePhase?: { phaseMs: number; queries: number; maxSlotMs: number; maxSlotQueries: number; unfinished: number };
  /** AI-07 E8: the server's brief cut from `observe.brief` (slots as `TOO_MANY_SLOTS`, styles, accents). Absent before E8. */
  briefTrim?: { slots: number; style: number; accents: number; /** AI-07 E10e-w: unasked door/window brief slots left out. Absent before. */ openings?: number };
  /** AI-07 E9e: the pipeline's density check (`observe.density`); `dropped` > 0 is a ROOM_FULL cell. Absent before E9e. */
  density?: { before: number; after: number; cap: number; dropped: number };
  /**
   * AI-07 E10e-c (spec 4.6.4.2): the tight-room decision of the cell (`applied`: compact-first A3 was on) and, per compact-eligible
   * floor-object slot of a tight room, the OBJECT candidates A3 offered: count, median and minimum footprint (m²), and the offered
   * catalogue ids in order (fixture ids, for `layout-replay --compact-sim`). Numbers and fixture ids only.
   */
  candidateFootprints?: {
    tight: boolean; applied: boolean; usableFloorM2: number; floorItems: number; plannedFloorItems: number;
    slots: { slotId: string; category: string; count: number; medianM2: number | null; minM2: number | null; offered: { id: string; dimsM: [number, number, number]; price: number }[] }[];
  };
  /** AI-07 E9a: absent on cells written before it and on cells whose pipeline never solved. */
  layout?: CellLayout;
  /** AI-15: the designer notes of an OK cell, as a count and a kind histogram (the text goes only to the judge render). Absent before. */
  notes?: { count: number; kinds: Record<string, number> };
  finishedAt: string;
}
