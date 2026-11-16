import { aiCostMicroUsd } from '../ai/ai-pricing';
import { AI_TOKEN_CAPS } from '../ai/ai.types';
import type { JudgeView } from './codes';
import type { RefineAction, RefineAnswer, RefinePart } from './refine-schema';

/**
 * OC-11 slice 2a: the refinement layer's decisions, as pure functions (R5.3 `refinePlan`, R6.3 acceptance, R6.4 the caps and
 * the end), so each rule is tested on its own. The runner (`refine.runner.ts`) only fetches, calls these and writes.
 */
export const REFINE_PLAN_VERSION = 'plan-v1';

export type RefineMode = 'off' | 'watch' | 'on';
export interface RefineSettings {
  mode: RefineMode;
  tiers: readonly 'T1'[];
  maxSteps: number;
  evidenceWaitMinutes: number;
  scanCapMicroUsd: bigint;
  vendorDaily: number;
  monthlyBudgetMicroUsd: bigint;
}

/** The closed list of why a run ended (the database CHECK of `capture_refine_runs.end_reason`). */
export const REFINE_END_REASONS = [
  'NOTHING_TO_FIX', 'MAX_STEPS', 'SCAN_CAP', 'VENDOR_DAILY_CAP', 'LAYER_MONTHLY_CAP', 'BUDGET_CEILING', 'DEADLINE', 'CALL_FAILED',
  'CONSENT_MISSING', 'EVIDENCE_MISSING', 'AI_OFF', 'ADMIN_DECIDED', 'NOT_REVIEWABLE', 'WORKER_FAILED', 'API_TIMEOUT',
] as const;
export type RefineEndReason = (typeof REFINE_END_REASONS)[number];

export const REFINE_T1_OPS = ['remove_floor', 'remove_wall_slab', 'remove_piece', 'close_hole', 'cap_tube_end'] as const;
export type RefineT1Op = (typeof REFINE_T1_OPS)[number];
const FLOOR_LIKE: readonly RefineT1Op[] = ['remove_floor', 'remove_wall_slab'];
const SIDES = ['front', 'back', 'left', 'right'] as const;

export interface PlannedRegion { view: JudgeView; box: [number, number, number, number] }
/** One planned operation, as the worker reads it (`apps/worker/src/repair/refine-contracts.ts` `refinePlannedOpSchema`). */
export interface PlannedOp {
  id: string;
  op: RefineT1Op;
  findingId: string;
  code: string;
  part: string;
  /** The finding's action: with code and part, the key of an op tried for it (`findingKey`). */
  action: string;
  frames: number[];
  regions: PlannedRegion[];
  side?: (typeof SIDES)[number];
}
export interface RefinePlan { version: typeof REFINE_PLAN_VERSION; tier: 'T1'; ops: PlannedOp[] }

/** Why a finding became no operation (recorded with the step, for the admin). */
export type PlanRefusal = 'NO_OP_FOR_FINDING' | 'NO_FRAME' | 'LOW_CONFIDENCE' | 'TIER_OFF' | 'ON_SUSPECT_SIDE' | 'ALREADY_TRIED' | 'STEP_FULL' | 'NOT_A_SIDE';

/**
 * The T1 rows of R4's mapping (code, part, action -> op). A part of `null` matches any part. `frames: false`: geometry alone
 * decides, so no frame is needed (R5.3: `remove_floor` only; the tiny-debris removal runs without AI in PREPARE).
 */
const T1_ROWS: readonly { code: string; part: RefinePart | null; action: RefineAction; op: RefineT1Op; frames: boolean }[] = [
  { code: 'SURROUNDINGS_FUSED', part: 'FLOOR', action: 'REMOVE_SURROUNDINGS', op: 'remove_floor', frames: false },
  { code: 'SURROUNDINGS_FUSED', part: 'WALL', action: 'REMOVE_SURROUNDINGS', op: 'remove_wall_slab', frames: true },
  { code: 'LEFTOVER_PIECE', part: null, action: 'REMOVE_PIECE', op: 'remove_piece', frames: true },
  { code: 'HOLE', part: null, action: 'CLOSE_OPENING', op: 'close_hole', frames: true },
  { code: 'HOLE', part: null, action: 'CAP_TUBE_END', op: 'cap_tube_end', frames: true },
  { code: 'MISSING_PART', part: null, action: 'CAP_TUBE_END', op: 'cap_tube_end', frames: true },
];

/** A finding's key: an op proposed for it and rejected is not proposed again for the same finding (R6.3). */
export const findingKey = (f: { code: string; part: string; action: string }): string => `${f.code}:${f.part}:${f.action}`;

/** The keys of the findings whose operations were tried in a rejected APPLY step, read from the steps' own plans. */
export function triedKeys(steps: readonly { kind: string; verdict: string; plan: unknown }[]): Set<string> {
  const tried = new Set<string>();
  for (const step of steps) {
    if (step.kind !== 'APPLY' || step.verdict !== 'REJECTED') continue;
    const ops = (step.plan as { ops?: Partial<PlannedOp>[] } | null)?.ops ?? [];
    for (const op of ops) if (op.code && op.part && op.action) tried.add(findingKey({ code: op.code, part: op.part, action: op.action }));
  }
  return tried;
}

export const MAX_OPS_PER_STEP = 4;

/**
 * R5.3 `refinePlan` (plan-v1): the operations of the next APPLY step, from the INSPECT answer about the current accepted
 * candidate. A finding becomes an operation only when its (code, part, action) is a T1 row, its confidence is HIGH or MEDIUM,
 * it cites a frame (except the floor), it was not already tried, and none of its regions is on the suspected closed side
 * (07e; `TURNED`: the side is unknown in this frame, so every regioned op is refused). At most 4 operations, in the answer's
 * order (most serious first); a floor or wall slab goes alone in its step (it moves the whole model).
 */
export function refinePlan(answer: RefineAnswer, input: {
  tiers: readonly string[]; tried: ReadonlySet<string>; closedSide: string | null;
}): { plan: RefinePlan | null; refused: { findingId: string; reason: PlanRefusal }[] } {
  const refused: { findingId: string; reason: PlanRefusal }[] = [];
  const ops: PlannedOp[] = [];
  if (!input.tiers.includes('T1')) {
    return { plan: null, refused: answer.findings.map((f) => ({ findingId: f.id, reason: 'TIER_OFF' as const })) };
  }
  for (const finding of answer.findings) {
    const row = T1_ROWS.find((r) => r.code === finding.code && r.action === finding.action && (r.part === null || r.part === finding.part));
    if (!row) { refused.push({ findingId: finding.id, reason: 'NO_OP_FOR_FINDING' }); continue; }
    if (finding.confidence === 'LOW') { refused.push({ findingId: finding.id, reason: 'LOW_CONFIDENCE' }); continue; }
    if (row.frames && finding.frames.length === 0) { refused.push({ findingId: finding.id, reason: 'NO_FRAME' }); continue; }
    if (input.tried.has(findingKey(finding))) { refused.push({ findingId: finding.id, reason: 'ALREADY_TRIED' }); continue; }
    const regions: PlannedRegion[] = finding.regions.map((r) => ({ view: r.view, box: [r.x0, r.y0, r.x1, r.y1] }));
    if (row.op !== 'remove_floor' && (input.closedSide === 'TURNED' || regions.some((r) => r.view === input.closedSide))) {
      refused.push({ findingId: finding.id, reason: 'ON_SUSPECT_SIDE' }); continue;
    }
    let side: PlannedOp['side'];
    if (row.op === 'remove_wall_slab') {
      side = SIDES.find((s) => s === regions[0]?.view);
      if (!side) { refused.push({ findingId: finding.id, reason: 'NOT_A_SIDE' }); continue; }
    }
    const floorLike = FLOOR_LIKE.includes(row.op);
    if (ops.length >= MAX_OPS_PER_STEP || (floorLike && ops.length > 0) || ops.some((o) => FLOOR_LIKE.includes(o.op))) {
      refused.push({ findingId: finding.id, reason: 'STEP_FULL' }); continue;
    }
    ops.push({ id: `o${ops.length + 1}`, op: row.op, findingId: finding.id, code: finding.code, part: finding.part, action: finding.action, frames: [...finding.frames],
      regions: row.op === 'remove_floor' ? [] : regions, ...(side ? { side } : {}) });
  }
  return { plan: ops.length ? { version: REFINE_PLAN_VERSION, tier: 'T1', ops } : null, refused };
}

/** Two boxes of the same view overlap (the region of a new fault touches an operation's region). */
const overlaps = (a: PlannedRegion, b: { view: string; x0: number; y0: number; x1: number; y1: number }) =>
  a.view === b.view && a.box[0] < b.x1 && b.x0 < a.box[2] && a.box[1] < b.y1 && b.y0 < a.box[3];

/** The largest score drop an accepted step may show (R6.3: one call's noise is about 7 points). */
export const REFINE_SCORE_DROP = 10;

export type StepVerdict = { accepted: true } | { accepted: false; code: 'NOT_FIXED' | 'NEW_FAULT_IN_REGION' | 'SCORE_DROP' | 'CHECKS_FAILED' };

/**
 * R6.3: whether an APPLY step is kept, from the INSPECT of its candidate. Every applied operation must be called FIXED, no
 * new major finding may lie in an operation's region, the worker's step checks passed (it made a candidate), and the score
 * did not fall by more than 10 against the INSPECT the step was planned from. The score never picks between candidates.
 */
export function stepVerdict(input: { appliedOps: readonly PlannedOp[]; answer: RefineAnswer; previousScore: number; madeCandidate: boolean }): StepVerdict {
  if (!input.madeCandidate || input.appliedOps.length === 0) return { accepted: false, code: 'CHECKS_FAILED' };
  for (const op of input.appliedOps) {
    if (input.answer.previous.find((p) => p.op === op.id)?.verdict !== 'FIXED') return { accepted: false, code: 'NOT_FIXED' };
  }
  const regions = input.appliedOps.flatMap((o) => o.regions);
  if (input.answer.findings.some((f) => f.severity === 'major' && f.regions.some((r) => regions.some((region) => overlaps(region, r))))) {
    return { accepted: false, code: 'NEW_FAULT_IN_REGION' };
  }
  if (input.answer.score < input.previousScore - REFINE_SCORE_DROP) return { accepted: false, code: 'SCORE_DROP' };
  return { accepted: true };
}

/**
 * The conservative cost of one INSPECT call, for the caps before it: 40 000 prompt tokens written to the cache (ten frames,
 * seven renders and the prompt are about 25 000, R9) and the whole output cap.
 */
export const REFINE_WORST_INPUT_TOKENS = 40_000;
export function refineWorstCaseMicroUsd(model: string): bigint {
  return aiCostMicroUsd(model, { inputTokens: 0, outputTokens: AI_TOKEN_CAPS['capture-refine'], cacheReadTokens: 0, cacheWriteTokens: REFINE_WORST_INPUT_TOKENS });
}

/**
 * R6.4 / rule 33 a: which cap stops the next call, checked in this order, or null. `spent`: this run's ledger spend;
 * `monthSpent`: this month's `capture-refine` spend; `captureCeiling`: the capture ceiling (the layer's binds when smaller);
 * `vendorRunsToday`: other runs of the vendor that made a call today (only a run that has made no call yet is counted out).
 */
export function refineCap(input: {
  settings: Pick<RefineSettings, 'scanCapMicroUsd' | 'vendorDaily' | 'monthlyBudgetMicroUsd'>; worstCase: bigint; spent: bigint;
  monthSpent: bigint; captureCeiling: bigint; vendorRunsToday: number; calledBefore: boolean;
}): 'SCAN_CAP' | 'VENDOR_DAILY_CAP' | 'LAYER_MONTHLY_CAP' | null {
  if (input.spent + input.worstCase > input.settings.scanCapMicroUsd) return 'SCAN_CAP';
  if (!input.calledBefore && input.vendorRunsToday >= input.settings.vendorDaily) return 'VENDOR_DAILY_CAP';
  const ceiling = input.settings.monthlyBudgetMicroUsd < input.captureCeiling ? input.settings.monthlyBudgetMicroUsd : input.captureCeiling;
  if (input.monthSpent + input.worstCase > ceiling) return 'LAYER_MONTHLY_CAP';
  return null;
}

/** What FINALISE makes the child from: ENFORCED the newest accepted candidate; WATCH and OFF c0 (no AI-directed change). */
export const finalShaOf = (mode: 'OFF' | 'WATCH' | 'ENFORCED', run: { baseSha256: string; acceptedSha256: string }): string =>
  (mode === 'ENFORCED' ? run.acceptedSha256 : run.baseSha256);

export const runModeOf = (mode: RefineMode): 'OFF' | 'WATCH' | 'ENFORCED' => (mode === 'on' ? 'ENFORCED' : mode === 'watch' ? 'WATCH' : 'OFF');
