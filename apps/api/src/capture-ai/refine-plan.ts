import { aiCostMicroUsd } from '../ai/ai-pricing';
import { AI_TOKEN_CAPS } from '../ai/ai.types';
import type { JudgeView } from './codes';
import type { RefineAction, RefineAnswer, RefinePart } from './refine-schema';

/**
 * OC-11 slice 2a: the refinement layer's decisions, as pure functions (R5.3 `refinePlan`, R6.3 acceptance, R6.4 the caps and
 * the end), so each rule is tested on its own. The runner (`refine.runner.ts`) only fetches, calls these and writes.
 */
/** plan-v2 (slice 3): T1 or T3, one tier per step; the worker still reads plan-v1 rows of runs made before. */
export const REFINE_PLAN_VERSION = 'plan-v2';

export type RefineMode = 'off' | 'watch' | 'on';
export type RefineTier = 'T1' | 'T3';
export interface RefineSettings {
  mode: RefineMode;
  /** `CAPTURE_REFINE_TIERS`: `T1` (default) or `T1,T3`. */
  tiers: readonly RefineTier[];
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
/** Slice 3: T3, part replacement (R4): a damaged round tube, rod, leg or rail refitted from the scan's own geometry. */
export const REFINE_T3_OPS = ['replace_tube'] as const;
export type RefineT3Op = (typeof REFINE_T3_OPS)[number];
const FLOOR_LIKE: readonly string[] = ['remove_floor', 'remove_wall_slab'];
const SIDES = ['front', 'back', 'left', 'right'] as const;

export interface PlannedRegion { view: JudgeView; box: [number, number, number, number] }
/** One planned operation, as the worker reads it (`apps/worker/src/repair/refine-contracts.ts` `refinePlannedOpSchema`). */
export interface PlannedOp {
  id: string;
  op: RefineT1Op | RefineT3Op;
  findingId: string;
  code: string;
  part: string;
  /** The finding's action: with code and part, the key of an op tried for it (`findingKey`). */
  action: string;
  frames: number[];
  regions: PlannedRegion[];
  side?: (typeof SIDES)[number];
  /** T3 only (rule 33 b): `metal_chrome` from our list when the model says the cited frames show chrome, else the scan's own colour. */
  material?: 'metal_chrome' | 'scan';
}
export interface RefinePlan { version: typeof REFINE_PLAN_VERSION; tier: RefineTier; ops: PlannedOp[] }
/**
 * E (2026-11-26, the owner's partial scan): what the planner made of one INSPECT's findings, kept on that INSPECT step (its
 * `plan` column, which a look does not use otherwise). Written each time the run plans from that look (the last one stays);
 * the worker's FINALISE reads it to tell "nothing found" from "found, but none could be fixed", the admin sees the reasons.
 */
export const REFINE_PLANNING_VERSION = 'planning-v1';
export interface RefinePlanning {
  version: typeof REFINE_PLANNING_VERSION;
  tier: RefineTier | null;
  planned: string[];
  refused: { findingId: string; reason: PlanRefusal }[];
}
export const planningOf = (plan: RefinePlan | null, refused: RefinePlanning['refused']): RefinePlanning =>
  ({ version: REFINE_PLANNING_VERSION, tier: plan?.tier ?? null, planned: plan ? plan.ops.map((op) => op.findingId) : [], refused: [...refused] });

/** Why a finding became no operation (recorded with the step, for the admin). */
export type PlanRefusal = 'NO_OP_FOR_FINDING' | 'NO_FRAME' | 'LOW_CONFIDENCE' | 'TIER_OFF' | 'ON_SUSPECT_SIDE' | 'ALREADY_TRIED' | 'STEP_FULL' | 'NOT_A_SIDE'
  | 'LATER_TIER' | 'NOT_T3_CLASS' | 'NOT_ROUND' | 'NEEDS_TWO_VIEWS' | 'PART_CAP';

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

type AnyRegion = { view: string; box?: readonly number[]; x0?: number; y0?: number; x1?: number; y1?: number };
/**
 * Slice 3 review: which instance of a part a replacement is (a left and a right runner are two): per cited view, the third of
 * the render its box's centre lies in, across and down. Boxes of a later look at the same tube land in the same thirds.
 */
export function partInstance(regions: readonly AnyRegion[]): string {
  const third = (v: number) => Math.min(2, Math.max(0, Math.floor(v * 3)));
  return regions.map((r) => {
    const [x0, y0, x1, y1] = r.box ?? [r.x0 ?? 0, r.y0 ?? 0, r.x1 ?? 0, r.y1 ?? 0];
    return `${r.view}${third((x0! + x1!) / 2)}${third((y0! + y1!) / 2)}`;
  }).sort().join('+');
}

/**
 * A finding's key: an op proposed for it and rejected is not proposed again for the same finding (R6.3). A part replacement's
 * key also names the instance (`partInstance`), so a rejected left runner does not block the right one.
 */
export const findingKey = (f: { code: string; part: string; action: string; regions?: readonly AnyRegion[] }): string =>
  `${f.code}:${f.part}:${f.action}${f.action === 'REPLACE_PART' && f.regions ? `@${partInstance(f.regions)}` : ''}`;

/** The keys of the findings whose operations were tried in a rejected APPLY step, read from the steps' own plans. */
export function triedKeys(steps: readonly { kind: string; verdict: string; plan: unknown }[]): Set<string> {
  const tried = new Set<string>();
  for (const step of steps) {
    if (step.kind !== 'APPLY' || step.verdict !== 'REJECTED') continue;
    const ops = (step.plan as { ops?: Partial<PlannedOp>[] } | null)?.ops ?? [];
    for (const op of ops) if (op.code && op.part && op.action) tried.add(findingKey({ code: op.code, part: op.part, action: op.action, ...(op.regions ? { regions: op.regions } : {}) }));
  }
  return tried;
}

export const MAX_OPS_PER_STEP = 4;

/**
 * Slice 3, the T3 row of R4's mapping: a damaged tube (melted, or a piece missing from it) whose finding asks for its part to
 * be replaced. Only for the T3 classes of R4 (cantilever and sled chairs, four-leg chairs, tables) and their tubular parts,
 * and only round tubes (a square tube is refused for now, `NOT_ROUND`).
 */
const T3_CODES: readonly string[] = ['MELTED_SURFACE', 'MISSING_PART'];
export const T3_PARTS: readonly RefinePart[] = ['LEG', 'SLED_RUNNER', 'CANTILEVER_TUBE', 'STRETCHER', 'RAIL', 'ARM_TUBE'];
export const T3_PRODUCT_KINDS: readonly string[] = ['CANTILEVER_CHAIR', 'FOUR_LEG_CHAIR', 'TABLE'];
/** R4: more than 6 replaced parts in one scan is refused. */
export const MAX_T3_PARTS = 6;
/** Two views look along different axes (front/back share one, left/right one, top/bottom one): their prisms meet in a 3D box. */
const VIEW_AXIS: Record<JudgeView, number> = { front: 2, back: 2, left: 0, right: 0, top: 1, bottom: 1 };
export const regionsPinBox = (regions: readonly { view: JudgeView }[]): boolean => new Set(regions.map((r) => VIEW_AXIS[r.view])).size >= 2;

/**
 * R5.3 `refinePlan` (plan-v2): the operations of the next APPLY step, from the INSPECT answer about the current accepted
 * candidate. One tier per step, T1 first (R5.3: T1 -> T3 -> T2): a T3 finding waits (`LATER_TIER`) while any T1 operation is
 * planned. A T1 finding becomes an operation when its (code, part, action) is a T1 row, its confidence is HIGH or MEDIUM, it
 * cites a frame (except the floor), it was not already tried, and none of its regions is on the suspected closed side (07e;
 * `TURNED`: the side is unknown in this frame, so every regioned op is refused); a floor or wall slab goes alone in its step.
 * A T3 finding (`replace_tube`) needs, in addition, the tier switched on, HIGH or MEDIUM confidence (2026-11-26, owner: on
 * his partial scan the chrome tubes came MEDIUM and were never tried; a LOW one is still refused, and the two votes of R6.3 and
 * tube.py's own checks of the swelling and the sound part guard a MEDIUM one), a T3 product kind and part, a round tube, regions in two views along different axes, and fewer than 6 parts replaced in the run so far (`replaced`). At most 4
 * operations, in the answer's order (most serious first).
 */
export function refinePlan(answer: RefineAnswer, input: {
  tiers: readonly string[]; tried: ReadonlySet<string>; closedSide: string | null; replaced?: number;
}): { plan: RefinePlan | null; refused: { findingId: string; reason: PlanRefusal }[] } {
  const refused: { findingId: string; reason: PlanRefusal }[] = [];
  if (!input.tiers.includes('T1')) {
    return { plan: null, refused: answer.findings.map((f) => ({ findingId: f.id, reason: 'TIER_OFF' as const })) };
  }
  const t1: PlannedOp[] = [];
  const t3: PlannedOp[] = [];
  const t3Waiting: string[] = [];
  const regionsOf = (finding: RefineAnswer['findings'][number]): PlannedRegion[] => finding.regions.map((r) => ({ view: r.view, box: [r.x0, r.y0, r.x1, r.y1] }));
  const onSuspectSide = (regions: readonly PlannedRegion[]) => input.closedSide === 'TURNED' || regions.some((r) => r.view === input.closedSide);
  for (const finding of answer.findings) {
    const refuse = (reason: PlanRefusal) => refused.push({ findingId: finding.id, reason });
    const row = T1_ROWS.find((r) => r.code === finding.code && r.action === finding.action && (r.part === null || r.part === finding.part));
    const isT3 = !row && finding.action === 'REPLACE_PART' && T3_CODES.includes(finding.code);
    if (!row && !isT3) { refuse('NO_OP_FOR_FINDING'); continue; }
    if (isT3) {
      if (!input.tiers.includes('T3')) { refuse('TIER_OFF'); continue; }
      if (finding.confidence === 'LOW') { refuse('LOW_CONFIDENCE'); continue; }
      if (finding.frames.length === 0) { refuse('NO_FRAME'); continue; }
      if (!T3_PRODUCT_KINDS.includes(answer.productKind) || !T3_PARTS.includes(finding.part)) { refuse('NOT_T3_CLASS'); continue; }
      if (finding.shape !== 'ROUND_TUBE') { refuse('NOT_ROUND'); continue; }
      if (input.tried.has(findingKey(finding))) { refuse('ALREADY_TRIED'); continue; }
      const regions = regionsOf(finding);
      if (onSuspectSide(regions)) { refuse('ON_SUSPECT_SIDE'); continue; }
      if (!regionsPinBox(regions)) { refuse('NEEDS_TWO_VIEWS'); continue; }
      if ((input.replaced ?? 0) + t3.length >= MAX_T3_PARTS) { refuse('PART_CAP'); continue; }
      if (t3.length >= MAX_OPS_PER_STEP) { refuse('STEP_FULL'); continue; }
      // Read leniently: an answer stored before the material field (refine-inspect-v1) has none, so the scan's own colour.
      const material = (finding as { material?: string }).material === 'CHROME' ? 'metal_chrome' as const : 'scan' as const;
      t3.push({ id: `o${t3.length + 1}`, op: 'replace_tube', findingId: finding.id, code: finding.code, part: finding.part, action: finding.action,
        frames: [...finding.frames], regions, material });
      t3Waiting.push(finding.id);
      continue;
    }
    if (finding.confidence === 'LOW') { refuse('LOW_CONFIDENCE'); continue; }
    if (row!.frames && finding.frames.length === 0) { refuse('NO_FRAME'); continue; }
    if (input.tried.has(findingKey(finding))) { refuse('ALREADY_TRIED'); continue; }
    const regions = regionsOf(finding);
    if (row!.op !== 'remove_floor' && onSuspectSide(regions)) { refuse('ON_SUSPECT_SIDE'); continue; }
    let side: PlannedOp['side'];
    if (row!.op === 'remove_wall_slab') {
      side = SIDES.find((s) => s === regions[0]?.view);
      if (!side) { refuse('NOT_A_SIDE'); continue; }
    }
    const floorLike = FLOOR_LIKE.includes(row!.op);
    if (t1.length >= MAX_OPS_PER_STEP || (floorLike && t1.length > 0) || t1.some((o) => FLOOR_LIKE.includes(o.op))) { refuse('STEP_FULL'); continue; }
    t1.push({ id: `o${t1.length + 1}`, op: row!.op, findingId: finding.id, code: finding.code, part: finding.part, action: finding.action, frames: [...finding.frames],
      regions: row!.op === 'remove_floor' ? [] : regions, ...(side ? { side } : {}) });
  }
  if (t1.length) {
    for (const findingId of t3Waiting) refused.push({ findingId, reason: 'LATER_TIER' });
    return { plan: { version: REFINE_PLAN_VERSION, tier: 'T1', ops: t1 }, refused };
  }
  return { plan: t3.length ? { version: REFINE_PLAN_VERSION, tier: 'T3', ops: t3 } : null, refused };
}

/** The parts replaced so far in a run: the applied `replace_tube` operations of its accepted T3 steps (R4's 6-part cap). */
export function replacedParts(steps: readonly { kind: string; verdict: string; plan: unknown; result: unknown }[]): number {
  let count = 0;
  for (const step of steps) {
    if (step.kind !== 'APPLY' || step.verdict !== 'ACCEPTED' || (step.plan as RefinePlan | null)?.tier !== 'T3') continue;
    const applied = ((step.result as { operations?: { op?: string; status?: string }[] } | null)?.operations ?? []);
    count += applied.filter((o) => o.op === 'replace_tube' && o.status === 'APPLIED').length;
  }
  return count;
}

/**
 * R6.3 for T3: a replaced part is the largest change and one call's verdict is noisy, so a T3 step is accepted only when two
 * INSPECT calls on its candidate each accept it (two of two). The first INSPECT that accepts it stores `vote: 1` and leaves the
 * step undecided; the run's next hop makes the second call. This is the T3 step that waits for its second vote, or null.
 */
export function pendingSecondVote<S extends { kind: string; n: number; verdict: string; outSha256: string | null; result: unknown; plan: unknown }>(steps: readonly S[]): S | null {
  const last = steps.at(-1);
  if (!last || last.kind !== 'INSPECT') return null;
  const vote = last.result as { vote?: unknown; confirms?: unknown } | null;
  if (vote?.vote !== 1 || typeof vote.confirms !== 'number') return null;
  return steps.find((s) => s.kind === 'APPLY' && s.n === vote.confirms && s.verdict === 'NONE' && s.outSha256 !== null && (s.plan as RefinePlan | null)?.tier === 'T3') ?? null;
}

/** A T3 step needs two accepting INSPECTs (R6.3). */
export const needsTwoVotes = (plan: unknown): boolean => (plan as RefinePlan | null)?.tier === 'T3';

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
 * The worst case of the final judgement of the refined child (feature `capture-judge`: the same 40 000 prompt tokens written to
 * the cache and its whole output cap). Reserved under the scan's 1 USD (rule 33 a) before every refine call, so the layer's
 * calls and that judgement together stay within it. (The gate's confirming judgement near the threshold, rule 31, is not
 * reserved: it is rare and was approved as always allowed; R9.)
 */
export function judgeWorstCaseMicroUsd(model: string): bigint {
  return aiCostMicroUsd(model, { inputTokens: 0, outputTokens: AI_TOKEN_CAPS['capture-judge'], cacheReadTokens: 0, cacheWriteTokens: REFINE_WORST_INPUT_TOKENS });
}

/**
 * What is kept free for the final judgement: the run's own most expensive INSPECT so far (a judgement sends the same frames
 * and renders, R9), or the judgement's worst case before any INSPECT was measured. The worst case itself (0.32 USD on Opus)
 * would leave no room for a T3 step's two looks under 1 USD; the measured figure keeps the total within the cap unless the
 * judgement costs more than the run's dearest look.
 */
export function judgeReserveMicroUsd(steps: readonly { kind: string; costMicroUsd: bigint | null }[], judgeWorstCase: bigint): bigint {
  const measured = steps.filter((s) => s.kind === 'INSPECT' && s.costMicroUsd !== null).map((s) => s.costMicroUsd!);
  return measured.length ? measured.reduce((a, b) => (a > b ? a : b)) : judgeWorstCase;
}

/**
 * Slice 3 review: a T3 step costs two looks (two of two), so it is planned only when both fit under the scan's cap with the
 * judgement's reserve: spent + 2 x the worst case + reserve <= cap. Otherwise its second look would be capped and the step
 * rejected after a paid first look.
 */
export const t3StepAffordable = (input: { spent: bigint; worstCase: bigint; reserve: bigint; scanCapMicroUsd: bigint }): boolean =>
  input.spent + 2n * input.worstCase + input.reserve <= input.scanCapMicroUsd;

/**
 * R6.4 / rule 33 a: which cap stops the next call, checked in this order, or null. `spent`: this run's ledger spend;
 * `monthSpent`: this month's `capture-refine` spend; `captureCeiling`: the capture ceiling (the layer's binds when smaller);
 * `vendorRunsToday`: other runs of the vendor that made a call today (only a run that has made no call yet is counted out).
 */
export function refineCap(input: {
  settings: Pick<RefineSettings, 'scanCapMicroUsd' | 'vendorDaily' | 'monthlyBudgetMicroUsd'>; worstCase: bigint; spent: bigint;
  monthSpent: bigint; captureCeiling: bigint; vendorRunsToday: number; calledBefore: boolean;
  /** Slice 3 review: kept free under the scan's cap for the final judgement (`judgeWorstCaseMicroUsd`), so refine + judge <= 1 USD. */
  reserve?: bigint;
}): 'SCAN_CAP' | 'VENDOR_DAILY_CAP' | 'LAYER_MONTHLY_CAP' | null {
  if (input.spent + input.worstCase + (input.reserve ?? 0n) > input.settings.scanCapMicroUsd) return 'SCAN_CAP';
  if (!input.calledBefore && input.vendorRunsToday >= input.settings.vendorDaily) return 'VENDOR_DAILY_CAP';
  const ceiling = input.settings.monthlyBudgetMicroUsd < input.captureCeiling ? input.settings.monthlyBudgetMicroUsd : input.captureCeiling;
  if (input.monthSpent + input.worstCase > ceiling) return 'LAYER_MONTHLY_CAP';
  return null;
}

/** What FINALISE makes the child from: ENFORCED the newest accepted candidate; WATCH and OFF c0 (no AI-directed change). */
export const finalShaOf = (mode: 'OFF' | 'WATCH' | 'ENFORCED', run: { baseSha256: string; acceptedSha256: string }): string =>
  (mode === 'ENFORCED' ? run.acceptedSha256 : run.baseSha256);

export const runModeOf = (mode: RefineMode): 'OFF' | 'WATCH' | 'ENFORCED' => (mode === 'on' ? 'ENFORCED' : mode === 'watch' ? 'WATCH' : 'OFF');
