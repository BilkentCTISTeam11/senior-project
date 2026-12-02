import { POPULATION_SETS, BEDROOM_BED, BEDROOM_NIGHTSTAND, BEDROOM_WARDROBE, LONE_ZONE_CLEAR_M, designRulesMode, diningArchetypesWithReasons, evaluateBedroomLayout, evaluateDiningLayout, hasBedroomBed, evaluateSeatingLayout, GLARE_COST_PER_FRACTION, ruleModes, seatingArchetypesWithReasons, type DiningOptions, type LayoutContext, type LayoutInput, type LayoutRequest, type ProductDims, type SeatingCandidate, type SeatingOptions, type AccentTrace } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';

/**
 * AI-29 step 1c: flag-gated seating-group placement for a rearrange (PLACE_ONLY + allowMoveManual).
 *
 * `AI_SEATING_GROUPS` (default off) enables the whole feature. `AI_SEATING_GENERATOR=0` switches only the generator off while the
 * flag stays on (bench arm B: ghost fix only). With the flag off nothing here runs and the pipeline is unchanged.
 */
export type SeatingIntent = 'auto' | 'tv' | 'conversation';
export const SEATING_INTENTS: readonly SeatingIntent[] = ['auto', 'tv', 'conversation'];

const on = (value: string | undefined) => ['1', 'true', 'on'].includes((value ?? '').trim().toLowerCase());
export const seatingGroupsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => on(env.AI_SEATING_GROUPS);
/** AI-31: a chat "place" card (PLACE_ONLY, nothing moved) plans its new products with the FULL_ROOM generator path. Experimental: off unless set. */
export const placeViaGeneratorEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => on(env.AI_PLACE_VIA_GENERATOR);
export const placeMixedDiningEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => on(env.AI_PLACE_MIXED_DINING);
/** AI-31 D3: the relations (A5) message carries the current pose (`now`) of every moved item, plus one prompt line. Off unless set; off = byte-identical request. */
export const relationsContextEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => on(env.AI_RELATIONS_CONTEXT);
export const seatingGeneratorEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => !['0', 'false', 'off'].includes((env.AI_SEATING_GENERATOR ?? '').trim().toLowerCase());

/** What the proposal trace keeps of one candidate (cost components, never poses of unrelated items). */
export interface SeatingCandidateTrace {
  rank: number; archetype: string; wallIndex: number; score: number; walkwayWidthM: number; moved: boolean;
  costs: Record<string, number>; metrics: Record<string, number>;
}
/**
 * AI-31 T7: one group's part of a MIXED_GROUPS decision. `INPUT_KEPT`: its input poses were committed; `GENERATED`: its candidate `rank`
 * was committed; `SOLVER_LEFT`: the gate approved today's solver layout and the group stayed with the solver; `NOT_APPLICABLE`: no group of
 * this kind (NO_SEATING, NO_DINING); `FALLBACK`: its own plan fell back, or the whole mixed decision did (ghost-fix result).
 */
export interface GroupRecord {
  outcome: 'INPUT_KEPT' | 'GENERATED' | 'SOLVER_LEFT' | 'NOT_APPLICABLE' | 'FALLBACK';
  rank?: number; reasons: string[]; fallbackReason?: string;
  gate?: GateVerdict & { margin: number; bestScore: number };
  candidates?: SeatingCandidateTrace[];
}
export interface SeatingRecord {
  flag: true;
  requested: SeatingIntent;
  intent: 'tv' | 'conversation';
  outcome: 'COMMITTED' | 'FALLBACK' | 'ALREADY_GOOD' | 'GENERATOR_OFF' | 'NOT_APPLICABLE';
  /** The generator's reason codes (TV_WALL_MOVED, NEEDS_SECOND_ZONE, ...) or the pipeline's own fallback reason. */
  reasons: string[];
  fallbackReason?: string;
  tvWallKept?: boolean;
  committedIds?: string[];
  proposals?: number;
  rejected?: Record<string, number>;
  candidates?: SeatingCandidateTrace[];
  /** The existing layout scored with the generator's cost (same hard gates), for the ALREADY_GOOD gate. */
  gate?: GateVerdict & { margin: number; bestScore: number };
  /** AI-29 r7: candidate rank (1-based) whose group was committed, and the rest-solve outcome of every candidate tried (skipped ones carry the fallback reason). */
  committedRank?: number;
  /** AI-29 step 3a: which generator ran ('seating' when absent). */
  group?: 'seating' | 'dining' | 'mixed';
  /** Informational codes of the committed dining candidate (TABLE_AGAINST_WALL, PULLOUT_TIGHT, ...); never a fallback. */
  notes?: string[];
  /** Active generator rules disabled to place more requested items. Rule reporting still uses the configured modes. */
  relaxedRules?: string[];
  attempts?: { rank: number; reason?: string; firstGroup?: 'dining' | 'seating'; score?: number }[];
  /** AI-31 T7 (MIXED_GROUPS): what each group's own plan and keep-input gate decided (also recorded when no group is kept). */
  groups?: { dining?: GroupRecord; seating?: GroupRecord };
  /**
   * Joint zoning (owner decision A, 2026-11-30): the living group found no good plan beside the dining group where it stood, so both were planned
   * together. `split` names the dining zone (`z-min:0.4`: low end of the long z axis, 40% of it), `score` the pair's generator points,
   * `keptDiningReason` why the kept-dining plan lost, `guard` the living + dining designer scores (input, result; living-guard.ts).
   */
  jointZoning?: { split: string; score: number; keptDiningReason: string; guard: { input: number; result: number } };
  /** Best feasible combined generator score in each order, before placing unrelated requests. */
  mixedOrderScores?: Partial<Record<'dining' | 'seating', number>>;
  /** AI-29 step 3c: the bedroom input-vs-result gate (per-term costs of the input and today's result, margin, who was committed). */
  bedroom?: GateVerdict & { margin: number; committed: 'input' | 'solver' };
  /** AI-29 step 5: floor-lamp corner rule and spot/lamp input-pose decisions (per-term costs), set only when an accent item exists. */
  accents?: AccentTrace;
  /**
   * AI-33 Phase 3 (env `AI_GLOBAL_LAYOUT_SCORE`, design 6.3 P13): set only when the global layout score replaced the legacy winner
   * (experimental): the mode, and the winning / legacy candidate origins (`${route}:${kind}[:${rank}]`, candidate-pool.ts ORIGIN_RANK).
   */
  /** winner / legacy: route origins (legacy = the legacy winner's own route origin, e.g. 'single:gen:1'); legacyId: its pose id. */
  globalScore?: { mode: 'shadow' | 'experimental'; winner: string; legacy: string; legacyId?: string };
}

/** Floor (m) a living group keeps to the fixed dining furniture of a MIXED_GROUPS rearrange (as the lone sofa, a comfortable walkway). */
export const MIXED_ZONE_CLEARANCE_M = LONE_ZONE_CLEAR_M;

/** Candidates tried in total (best plus alternatives) when a rest-solve fails; each extra attempt is one more relations (A5) call. */
export const MAX_SEATING_ATTEMPTS = 3;

/** A layout to judge; `extra` are items of that layout that are not part of the plan's scene (FULL_ROOM: new items the solver placed elsewhere), judged as fixed obstacles. */
export interface GateLayout { label: string; items: PlacedItem[]; extra?: PlacedItem[] }

export interface SeatingPlan {
  record: SeatingRecord;
  /** The best candidate's items (seating, table, rug, TV unit and TV), poses to commit as fixed. */
  committed?: PlacedItem[];
  /** The next feasible candidates (rank 2, 3) in rank order, tried only when the rest-solve of the best one fails (AI-29 r7). */
  alternatives?: { rank: number; items: PlacedItem[] }[];
  /** ALREADY_GOOD gate: score existing layouts (the input scene, today's solver result) with the generator's cost and hard gates. */
  gate?: (layouts: GateLayout[]) => GateVerdict;
  /** Dining and seating (rearrange): the group members at their INPUT poses, committed when the gate keeps the input layout. */
  inputGroup?: PlacedItem[];
  /**
   * Lone sofa (scene-engine seatingArchetypes header, capture e7b3b1a5d66e0ff8): the best candidate is one sofa with no TV, table or
   * partner seat. It keeps this much clear floor (m) to any dining table or chair; the generator only sees the dining furniture at its
   * input poses, so a MIXED_GROUPS commit re-checks it against the dining poses of the solve it ships with.
   */
  zoneClearanceM?: number;
  /** AI-29 step 3c (bedroom, rearrange only): no generator, only the input-vs-result gate with the bedroom scoring. */
  bedroom?: { gate: (layouts: GateLayout[]) => GateVerdict; inputGroup: PlacedItem[] };
}

/**
 * AI-29 step 3c: the input bedroom layout is kept when it is valid and its bedroom cost is not worse than today's solver result by more
 * than this many points (ties go to the input). 1 point is a mild defect; one value for every scene.
 */
export const BEDROOM_INPUT_MARGIN = 1;

/**
 * ALREADY_GOOD gate: when the current layout is valid under the generator's own hard gates and its cost is within this many points of the
 * best candidate, it is kept (arm A path) instead of being replaced. 1 point is a mild defect, >= 5 a serious one (generator header).
 * Calibration (docs/tasks/ai/AI-29-step1-results.md): one value for every scene, not tuned per scene.
 */
export const ALREADY_GOOD_MARGIN = 5;
/** windowBlock cost from which a layout counts as blocking a window (more than 15% of the window width). */
const WINDOW_BLOCK_SERIOUS = 3;
/**
 * AI-31 D6 gate (owner decision 2026-11-24, option b): a layout whose TV screen mirrors at least half of the window light is not
 * "already good" while the best candidate glares less. Without this the 5-point margin swallows the largest glare cost (2.5) and a
 * glare-driven wall move could never replace a valid input. tvGlare is only present when the screenGlare rule is active.
 */
export const SERIOUS_GLARE_FRACTION = 0.5;
const GLARE_SERIOUS = GLARE_COST_PER_FRACTION * SERIOUS_GLARE_FRACTION;

export interface GateVerdict {
  good: boolean;
  /** Which layout (label) was good, or the best-scoring one when none is. */
  label: string | null;
  evaluations: { label: string; valid: boolean; score: number; diff: number; costs: Record<string, number> }[];
}

const TV_CATEGORIES = ['tv-unitesi', 'televizyon'];

export function resolveIntent(requested: SeatingIntent, categories: Iterable<string>): 'tv' | 'conversation' {
  if (requested === 'tv' || requested === 'conversation') return requested;
  for (const category of categories) if (TV_CATEGORIES.includes(category)) return 'tv';
  return 'conversation';
}

export interface SeatingPlanArgs {
  room: RoomDocument;
  working: SceneDocument;
  products: ReadonlyMap<string, ProductDims>;
  fixtures: LayoutInput['fixtures'];
  requests: LayoutRequest[];
  requested: SeatingIntent;
  /** False when something other than moved existing items is being placed (pins): the group logic stays out of it. */
  rearrangeOnly: boolean;
  /** Existing MANUAL items may be moved (rearrange); false for FULL_ROOM, where only the virtual members move. Default true. */
  allowMoveManual?: boolean;
  /** AI-31 T7: this plan is one half of a MIXED_GROUPS room; NEEDS_SECOND_ZONE is expected (the other group is the second zone) and ignored. */
  mixed?: boolean;
  /** Skip the generator (arm B). */
  generator: boolean;
  /** Skip design-rule terms in this generator call. */
  relaxDesignRules?: boolean;
  /** Take only the best N candidates into the trace. */
  traceTop?: number;
  /** Number of ranked poses to return for proposal-level geometry checks. Defaults to the rest-solve attempt limit. */
  maxCandidates?: number;
  /** AI-31: the room context handed to the generators' `LayoutInput`. */
  context?: LayoutContext;
  /**
   * Rearrange of a living group next to a dining group (MIXED_GROUPS, capture 013a8fe84f86bf93): the generator keeps this much floor (m)
   * between the living members and the fixed dining furniture and never puts it in a seat's TV sight line (SeatingOptions.diningZone).
   */
  diningZoneClearanceM?: number;
  /** Generator geometry for the FULL_ROOM mixed kitchen planner. */
  kitchenZoning?: Pick<DiningOptions, 'zoneCentres' | 'candidateAllowed'> & Pick<SeatingOptions, 'compactCoffeeGapM'>;
}

const SEATING_RULES = { screenGlare: 'tv.screenGlare', rugNoTable: 'seating.rugCoversSeats', allSeatsView: 'seating.allSeatsView' } as const;
const DINING_RULES = { servingPath: 'dining.servingPath', tableClearance: 'dining.tableClearance' } as const;

export function activeGeneratorRuleIds(group: SeatingRecord['group']): string[] {
  if (designRulesMode() !== 'active') return [];
  const modes = ruleModes();
  return Object.values(group === 'dining' ? DINING_RULES : SEATING_RULES).filter((id) => modes[id] === 'active');
}

/**
 * AI-31 T3b: the design-rule options of the generators. Only with `AI_DESIGN_RULES=active` (this runs only with `AI_SEATING_GROUPS`, the
 * caller's gate): a rule steers its generator when its own mode is `active` (`dining.servingPath`, `tv.screenGlare` and, since the owner ratings of 2026-11-25, `seating.allSeatsView` and `dining.tableClearance` default to active, the
 * global `shadow` caps them, an override can lower or raise one). Anything else returns `{}`, so a shadow/off run is the old call.
 */
export function designRuleOptions(env: NodeJS.ProcessEnv = process.env): { seating: Pick<SeatingOptions, 'designRules'>; dining: Pick<DiningOptions, 'designRules'> } {
  if (designRulesMode(env) !== 'active') return { seating: {}, dining: {} };
  const modes = ruleModes(env);
  return {
    // AI-31 C2a: `rugNoTable` is present ONLY when its rule is active, so shadow and off build exactly the options they built before.
    // AI-31 C5: `allSeatsView` likewise only when `seating.allSeatsView` is active. The design-review quality terms of 2026-11-29 (armchairs turned
    // toward the screen, TV unit centred on its wall, seat sides 0.30 m off a wall, 0.40-0.45 m sofa-to-coffee gap) ride on the same rule.
    seating: { designRules: { screenGlare: modes[SEATING_RULES.screenGlare] === 'active', ...(modes[SEATING_RULES.rugNoTable] === 'active' ? { rugNoTable: true } : {}),
      ...(modes[SEATING_RULES.allSeatsView] === 'active' ? { allSeatsView: true, aimArmchairs: true, centreTvWall: true, seatEndClear: true, coffeeComfort: true } : {}) } },
    // AI-31 C4: `tableClearance` only when `dining.tableClearance` is active.
    dining: { designRules: { servingPath: modes[DINING_RULES.servingPath] === 'active', ...(modes[DINING_RULES.tableClearance] === 'active' ? { tableClearance: true } : {}) } },
  };
}

/** The reason `planSeatingGroup` records when it commits a glare-driven TV wall move (AI-31 T6, owner D6). */
export const TV_WALL_MOVED_GLARE = 'TV_WALL_MOVED_GLARE';

/**
 * The record fields that depend on WHICH candidate was committed. `planSeatingGroup` writes them for rank 1; when the pipeline commits
 * another candidate (rank 2/3 after a failed rest-solve) or keeps the input layout (rank 0) they must follow that candidate, not rank 1.
 */
export function committedCandidateFields(record: SeatingRecord, rank: number, itemIds: Iterable<string>): Pick<SeatingRecord, 'tvWallKept' | 'reasons' | 'committedIds'> {
  const reasons = record.reasons.filter((r) => r !== TV_WALL_MOVED_GLARE);
  const committedIds = [...itemIds].sort();
  if (rank === 0) return { tvWallKept: true, reasons, committedIds };
  const candidate = record.candidates?.[rank - 1];
  if (!candidate) return { tvWallKept: record.tvWallKept, reasons: record.reasons, committedIds };
  return { tvWallKept: !candidate.moved, reasons: candidate.metrics.tvWallMoved === 1 ? [...reasons, TV_WALL_MOVED_GLARE] : reasons, committedIds };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const roundAll = (r: Record<string, number> | undefined) => Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, round(v)]));

export function planSeatingGroup(args: SeatingPlanArgs): SeatingPlan {
  const categories = args.working.items.map((i) => args.products.get(i.productId)?.categorySlug ?? '');
  const intent = resolveIntent(args.requested, categories);
  const base = { flag: true as const, requested: args.requested, intent };
  if (!args.generator) return { record: { ...base, outcome: 'GENERATOR_OFF', reasons: [] } };
  const fallback = (reason: string, extra: Partial<SeatingRecord> = {}): SeatingPlan => ({ record: { ...base, outcome: 'FALLBACK', reasons: [reason], fallbackReason: reason, ...extra } });
  if (!args.rearrangeOnly) return fallback('NOT_REARRANGE_ONLY');
  // AI-29 step 3a: a dining table among the requested items routes to the dining generator (no bedroom or work archetype yet: no evidence).
  const slugOf = (r: LayoutRequest) => args.products.get(r.productId)?.categorySlug ?? '';
  if (args.requests.some((r) => slugOf(r) === 'yemek-masasi')) {
    if (args.requests.some((r) => ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'].includes(slugOf(r)))) return fallback('MIXED_GROUPS');
    return planDiningGroup(args, base, fallback);
  }
  const input: LayoutInput = {
    room: args.room, scene: args.working, products: args.products, fixtures: args.fixtures, requests: args.requests,
    relations: { zones: [], items: [] }, allowMoveManual: args.allowMoveManual ?? true, deviceTier: 'touch',
    ...(args.context ? { context: args.context } : {}),
  };
  const seatingOptions: SeatingOptions = { intent: args.requested, ...args.kitchenZoning, ...(args.relaxDesignRules ? {} : designRuleOptions().seating),
    ...(args.diningZoneClearanceM !== undefined ? { diningZone: { clearanceM: args.diningZoneClearanceM } } : {}) };
  let generation: ReturnType<typeof seatingArchetypesWithReasons>;
  try { generation = seatingArchetypesWithReasons(input, seatingOptions); } catch { return fallback('GENERATOR_ERROR'); }
  const top = args.traceTop ?? 5;
  const trace = (c: SeatingCandidate, i: number): SeatingCandidateTrace => ({
    rank: i + 1, archetype: c.archetype, wallIndex: c.wallIndex, score: round(c.score), walkwayWidthM: c.walkwayWidthM, moved: !!c.moved,
    costs: roundAll(c.costs), metrics: roundAll(c.metrics),
  });
  const detail = { proposals: generation.proposals, rejected: generation.rejected, candidates: generation.candidates.slice(0, top).map(trace) };
  if (!generation.candidates.length) {
    const none = fallback(generation.reasons[0] ?? 'NO_FEASIBLE_CANDIDATE', { reasons: generation.reasons, ...detail });
    const bedroom = planBedroomGate(args, input);
    return bedroom ? { ...none, bedroom } : none;
  }
  // AI-31 T6 (owner D6): with `designRules.screenGlare` a TV wall move the generator itself ranked first and priced (`tvWallChange`, marked
  // `metrics.tvWallMoved`) is a decision, not a fallback. Only when TV_WALL_MOVED is the sole reason; the option off is the old rule.
  const reasons = args.mixed ? generation.reasons.filter((r) => r !== 'NEEDS_SECOND_ZONE') : generation.reasons;
  const glareMove = !!seatingOptions.designRules?.screenGlare && reasons.length > 0
    && reasons.every((r) => r === 'TV_WALL_MOVED') && generation.candidates[0]!.metrics?.tvWallMoved === 1;
  // Any other generator reason code (TV_WALL_MOVED without the marker, NEEDS_SECOND_ZONE, ...) is a fallback: today's path, the reason recorded.
  if (reasons.length && !glareMove) return fallback(reasons[0]!, { reasons, ...detail });
  const best = generation.candidates[0]!;
  const ids = new Set(best.items.map((i) => i.id));
  if (best.items.some((i) => !args.working.items.some((w) => w.id === i.id))) return fallback('UNKNOWN_MEMBER', detail);
  const gate: SeatingPlan['gate'] = (layouts) => {
    const evaluations: GateVerdict['evaluations'] = [];
    for (const { label, items, extra } of layouts) {
      try {
        const judged = extra?.length ? { ...input, scene: { ...input.scene, items: [...input.scene.items, ...extra] } } : input;
        const ev = evaluateSeatingLayout(judged, items, seatingOptions, generation.candidates);
        if (ev) evaluations.push({ label, valid: ev.valid, score: round(ev.score), diff: round(ev.score - best.score), costs: roundAll(ev.costs) });
      } catch { /* an unscorable layout is simply not "already good" */ }
    }
    // A layout whose seats block a window is not "already good" while the generator found one that does not (AI-29 r2); if every
    // candidate blocks the window the term only ranks, the gate decides by cost as before.
    const bestBlocks = (best.costs.windowBlock ?? 0) >= WINDOW_BLOCK_SERIOUS;
    // An oversized/misplaced rug remains a soft cost, but cannot qualify a layout as already good, unless the best candidate breaks the rug
    // limits as well (capture 013a8fe84f86bf93: a rug too large for ANY group of these items; the generator then places it soft, `rugRule`).
    const bestRug = (best.costs.rugRule ?? 0) > 0;
    // Keeper (as for dining): the cheapest qualifying layout, ties to the input ("keep what is ok").
    const good = evaluations.filter((e) => e.valid && e.diff <= ALREADY_GOOD_MARGIN
      && (bestRug || (e.costs.rugRule ?? 0) === 0)
      // A dining table or chair between a seat and the TV (generation never produces one) is never "already good".
      && (e.costs.sightLine ?? 0) === 0
      // Lone sofa: a layout that floats the sofa off its wall, faces it into a wall/window at arm's length or crowds the dining group is
      // never "already good" (the generator never produces one, so the 5-point margin must not let it through).
      && (e.costs.loneWall ?? 0) === 0 && (e.costs.loneFront ?? 0) === 0 && (e.costs.zoneClear ?? 0) === 0
      && (bestBlocks || (e.costs.windowBlock ?? 0) < WINDOW_BLOCK_SERIOUS)
      // e.costs are rounded (roundAll), so the best candidate's glare is rounded the same way before the tie comparison.
      && ((e.costs.tvGlare ?? 0) < GLARE_SERIOUS - 1e-9 || (e.costs.tvGlare ?? 0) <= round(best.costs.tvGlare ?? 0) + 1e-9))
      .sort((x, y) => x.score - y.score || (x.label === 'input' ? -1 : y.label === 'input' ? 1 : 0))[0];
    return { good: !!good, label: good?.label ?? null, evaluations };
  };
  const alternatives = generation.candidates.slice(1, args.maxCandidates ?? MAX_SEATING_ATTEMPTS)
    .map((c, i) => ({ rank: i + 2, items: c.items }))
    .filter((a) => a.items.every((i) => args.working.items.some((w) => w.id === i.id)));
  return {
    gate,
    // Owner decision 2026-11-24: when the gate qualifies the INPUT layout, its group poses are kept (as for dining), never today's
    // solver result, which the gate may not have approved.
    inputGroup: args.working.items.filter((i) => ids.has(i.id)),
    committed: best.items,
    ...(alternatives.length ? { alternatives } : {}),
    ...(best.metrics?.loneSeat === 1 ? { zoneClearanceM: LONE_ZONE_CLEAR_M } : {}),
    record: { ...base, outcome: 'COMMITTED', reasons: glareMove ? [TV_WALL_MOVED_GLARE] : [], tvWallKept: !best.moved, committedIds: [...ids].sort(), ...detail },
  };
}

/** Bedroom input-vs-result gate: only when a bed is among the requested items and nothing else (seating, table) drives a group. */
function planBedroomGate(args: SeatingPlanArgs, input: LayoutInput): SeatingPlan['bedroom'] | undefined {
  const slugOf = (r: LayoutRequest) => args.products.get(r.productId)?.categorySlug ?? '';
  if (!args.requests.some((r) => slugOf(r) === BEDROOM_BED) || !(args.allowMoveManual ?? true)) return undefined;
  if (!hasBedroomBed(input, args.working.items)) return undefined;
  const members = new Set([BEDROOM_BED, BEDROOM_NIGHTSTAND, BEDROOM_WARDROBE]);
  const ids = new Set(args.requests.filter((r) => members.has(slugOf(r))).map((r) => r.itemId));
  const inputGroup = args.working.items.filter((i) => ids.has(i.id));
  if (!inputGroup.some((i) => args.products.get(i.productId)?.categorySlug === BEDROOM_BED)) return undefined;
  const gate = (layouts: GateLayout[]): GateVerdict => {
    const evaluations: GateVerdict['evaluations'] = [];
    let reference: number | undefined;
    for (const { label, items } of layouts) {
      try {
        const ev = evaluateBedroomLayout(input, items);
        if (!ev) continue;
        if (label === 'solver') reference = ev.score;
        evaluations.push({ label, valid: ev.valid, score: round(ev.score), diff: 0, costs: roundAll(ev.costs) });
      } catch { /* an unscorable layout is simply not kept */ }
    }
    const solver = evaluations.find((e) => e.label === 'solver');
    const base = reference ?? 0;
    for (const e of evaluations) e.diff = round(e.score - base);
    const inp = evaluations.find((e) => e.label === 'input');
    // Keep the valid input unless it is worse than the solver result by more than the margin; no valid solver result: a valid input.
    const keep = !!inp && inp.valid && (!solver || !solver.valid || inp.score <= solver.score + BEDROOM_INPUT_MARGIN);
    return { good: keep, label: keep ? 'input' : null, evaluations };
  };
  return { gate, inputGroup };
}

function planDiningGroup(args: SeatingPlanArgs, base: { flag: true; requested: SeatingIntent; intent: 'tv' | 'conversation' }, fallback: (reason: string, extra?: Partial<SeatingRecord>) => SeatingPlan): SeatingPlan {
  const input: LayoutInput = {
    room: args.room, scene: args.working, products: args.products, fixtures: args.fixtures, requests: args.requests,
    relations: { zones: [], items: [] }, allowMoveManual: args.allowMoveManual ?? true, deviceTier: 'touch',
    ...(args.context ? { context: args.context } : {}),
  };
  const diningOptions: DiningOptions = { ...args.kitchenZoning, ...(args.relaxDesignRules ? {} : designRuleOptions().dining) };
  let generation: ReturnType<typeof diningArchetypesWithReasons>;
  try { generation = diningArchetypesWithReasons(input, diningOptions); } catch { return fallback('GENERATOR_ERROR', { group: 'dining' }); }
  const top = args.traceTop ?? 5;
  const detail = {
    group: 'dining' as const, proposals: generation.proposals, rejected: generation.rejected,
    candidates: generation.candidates.slice(0, top).map((c, i): SeatingCandidateTrace => ({
      rank: i + 1, archetype: c.archetype, wallIndex: c.wallIndex, score: round(c.score), walkwayWidthM: c.walkwayWidthM, moved: false,
      costs: roundAll(c.costs), metrics: roundAll(c.metrics) })),
  };
  if (!generation.candidates.length) return fallback(generation.reasons[0] ?? 'NO_FEASIBLE_CANDIDATE', { reasons: generation.reasons, ...detail });
  if (generation.reasons.length) return fallback(generation.reasons[0]!, { reasons: generation.reasons, ...detail });
  const best = generation.candidates[0]!;
  if (best.items.some((i) => !args.working.items.some((w) => w.id === i.id))) return fallback('UNKNOWN_MEMBER', detail);
  // Owner rule (AI-29 step 3a): the input layout and today's solver result are both scored with the dining cost and hard gates. The
  // keeper is the cheapest valid layout within the margin of the best candidate (ties: input, "keep what is ok"); a result is never
  // worse than a valid input. With no keeper the best candidate is committed.
  const gate: SeatingPlan['gate'] = (layouts) => {
    const evaluations: GateVerdict['evaluations'] = [];
    for (const { label, items, extra } of layouts) {
      try {
        const judged = extra?.length ? { ...input, scene: { ...input.scene, items: [...input.scene.items, ...extra] } } : input;
        const ev = evaluateDiningLayout(judged, items, generation.candidates, diningOptions);
        if (ev) evaluations.push({ label, valid: ev.valid, score: round(ev.score), diff: round(ev.score - best.score), costs: roundAll(ev.costs) });
      } catch { /* an unscorable layout is simply not "already good" */ }
    }
    const bestBlocks = (best.costs.windowBlock ?? 0) >= WINDOW_BLOCK_SERIOUS;
    // AI-31 C4: a table with a pinched empty side (`clearance` is present only with `designRules.tableClearance`) is not "already good" unless the best
    // candidate is pinched too; the cost alone (2 to 3.2 per side) would sit under the margin and the rule could never replace an existing layout.
    const bestPinched = (best.costs.clearance ?? 0) > 0;
    const ok = evaluations.filter((e) => e.valid && e.diff <= ALREADY_GOOD_MARGIN && (bestBlocks || (e.costs.windowBlock ?? 0) < WINDOW_BLOCK_SERIOUS)
      && (bestPinched || (e.costs.clearance ?? 0) === 0));
    const keeper = ok.sort((x, y) => x.score - y.score || (x.label === 'input' ? -1 : y.label === 'input' ? 1 : 0))[0];
    return { good: !!keeper, label: keeper?.label ?? null, evaluations };
  };
  const ids = new Set(best.items.map((i) => i.id));
  const inputGroup = args.working.items.filter((i) => ids.has(i.id));
  const alternatives = generation.candidates.slice(1, args.maxCandidates ?? MAX_SEATING_ATTEMPTS).map((c, i) => ({ rank: i + 2, items: c.items }))
    .filter((a) => a.items.every((i) => args.working.items.some((w) => w.id === i.id)));
  return {
    gate, inputGroup, committed: best.items, ...(alternatives.length ? { alternatives } : {}),
    record: { ...base, outcome: 'COMMITTED', reasons: [], tvWallKept: true, committedIds: best.items.map((i) => i.id).sort(), notes: best.notes, ...detail },
  };
}

/** The scene with the committed poses written over the moved items (everything else untouched). */
export function withCommitted(scene: SceneDocument, committed: readonly PlacedItem[]): SceneDocument {
  const byId = new Map(committed.map((i) => [i.id, i]));
  return { ...scene, items: scene.items.map((item) => byId.get(item.id) ?? item) };
}

/**
 * AI-29 step 2: FULL_ROOM (from-scratch design). The selected products are new, so the generator gets VIRTUAL PlacedItems for the
 * floor seating, coffee table, rug, TV unit and TV (ids = request ids, origin AI, all at the room centre; the generator treats every
 * request as movable). The TV stands on its unit (child with the unit's height) when the unit is selected as well.
 * Only one table, one rug and one TV unit (with one TV) are taken; anything else stays with the ordinary solver.
 */
export interface VirtualInstance { requestId: string; productId: string; variantId: string | null; assetVersion: number; primaryAnchor: PlacedItem['anchor'] }

/** AI-33 B2: the living seats = the role registry's seatingAll population (parity in scene-engine graph/roles.parity.test.ts). */
export const VIRTUAL_SEATS: ReadonlySet<string> = POPULATION_SETS.seatingAll;
const VIRTUAL_TV_UNIT = 'tv-unitesi', VIRTUAL_TV = 'televizyon';
const byRequestId = (a: VirtualInstance, b: VirtualInstance) => (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : 0);

export function virtualSeatingItems(room: RoomDocument, products: ReadonlyMap<string, ProductDims>, instances: readonly VirtualInstance[]): PlacedItem[] {
  const xs = room.floorPolygon.map((p) => p[0]), zs = room.floorPolygon.map((p) => p[1]);
  if (!xs.length) return [];
  const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 };
  const slug = (i: VirtualInstance) => products.get(i.productId)?.categorySlug ?? '';
  const make = (i: VirtualInstance, extra: Partial<PlacedItem> = {}, y = 0): PlacedItem => ({
    id: i.requestId, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.primaryAnchor,
    origin: 'AI', position: { x: centre.x, y, z: centre.z }, rotationY: 0, ...extra,
  });
  const sorted = [...instances].sort(byRequestId);
  const first = (category: string) => sorted.find((i) => slug(i) === category && i.primaryAnchor === 'FLOOR');
  const seats = sorted.filter((i) => VIRTUAL_SEATS.has(slug(i)) && i.primaryAnchor === 'FLOOR');
  const table = first('sehpa'), rug = first('hali'), unit = first(VIRTUAL_TV_UNIT);
  const tvs = sorted.filter((i) => slug(i) === VIRTUAL_TV);
  // AI-29 step 3a: no living seating but a dining table with 2..8 chairs: the dining group (table, chairs, one rug) is virtual.
  const dining = first('yemek-masasi');
  const chairs = sorted.filter((i) => slug(i) === 'sandalye' && i.primaryAnchor === 'FLOOR');
  if (!seats.length && dining && chairs.length) return [dining, ...chairs, ...(rug ? [rug] : [])].map((i) => make(i));
  const items = [...seats, ...(table ? [table] : []), ...(rug ? [rug] : []), ...(unit ? [unit] : [])].map((i) => make(i));
  if (unit) {
    const tv = tvs.find((i) => i.primaryAnchor === 'SURFACE');
    if (tv) items.push(make(tv, { parentItemId: unit.requestId }, products.get(unit.productId)?.height ?? 0));
  } else {
    const tv = tvs.find((i) => i.primaryAnchor === 'FLOOR' || i.primaryAnchor === 'WALL');
    if (tv) items.push(make(tv));
  }
  return items;
}

/** The scene a FULL_ROOM plan works on: the existing scene plus the virtual members. */
export const withVirtual = (scene: SceneDocument, virtual: readonly PlacedItem[]): SceneDocument => ({ ...scene, items: [...scene.items, ...virtual] });
