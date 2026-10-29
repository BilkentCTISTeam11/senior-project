import type { BriefTier, Expect, Split, TemplateKey } from './briefs';
import type { NoMatchCause } from './classify';
import type { Coverage, Gates } from './score';

export type EvalMode = 'candidates' | 'propose';

/** One evaluated (brief, template, repeat) cell: one JSON line of `cells.jsonl`. Holds numbers and codes only, never text. */
export interface CellResult {
  cellKey: string;
  briefId: string;
  templateKey: TemplateKey;
  repeat: number;
  split: Split;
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
  stageCosts: { feature: string; outcome: string; costUsd: number; durationMs: number }[];
  latencyMs: number;
  downgrades: number;
  repairUsed: boolean;
  warnCodes: Record<string, number>;
  briefSource: 'cache' | 'live' | null;
  finishedAt: string;
}
