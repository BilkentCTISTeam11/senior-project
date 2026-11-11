import { seatingArchetypesWithReasons, type LayoutInput, type LayoutRequest, type ProductDims, type SeatingCandidate } from '@keyif/scene-engine';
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
export const seatingGeneratorEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => !['0', 'false', 'off'].includes((env.AI_SEATING_GENERATOR ?? '').trim().toLowerCase());

/** What the proposal trace keeps of one candidate (cost components, never poses of unrelated items). */
export interface SeatingCandidateTrace {
  rank: number; archetype: string; wallIndex: number; score: number; walkwayWidthM: number; moved: boolean;
  costs: Record<string, number>; metrics: Record<string, number>;
}
export interface SeatingRecord {
  flag: true;
  requested: SeatingIntent;
  intent: 'tv' | 'conversation';
  outcome: 'COMMITTED' | 'FALLBACK' | 'GENERATOR_OFF' | 'NOT_APPLICABLE';
  /** The generator's reason codes (TV_WALL_MOVED, NEEDS_SECOND_ZONE, ...) or the pipeline's own fallback reason. */
  reasons: string[];
  fallbackReason?: string;
  tvWallKept?: boolean;
  committedIds?: string[];
  proposals?: number;
  rejected?: Record<string, number>;
  candidates?: SeatingCandidateTrace[];
}

export interface SeatingPlan {
  record: SeatingRecord;
  /** The best candidate's items (seating, table, rug, TV unit and TV), poses to commit as fixed. */
  committed?: PlacedItem[];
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
  /** Skip the generator (arm B). */
  generator: boolean;
  /** Take only the best N candidates into the trace. */
  traceTop?: number;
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
  const input: LayoutInput = {
    room: args.room, scene: args.working, products: args.products, fixtures: args.fixtures, requests: args.requests,
    relations: { zones: [], items: [] }, allowMoveManual: true, deviceTier: 'touch',
  };
  let generation: ReturnType<typeof seatingArchetypesWithReasons>;
  try { generation = seatingArchetypesWithReasons(input, { intent: args.requested }); } catch { return fallback('GENERATOR_ERROR'); }
  const top = args.traceTop ?? 5;
  const trace = (c: SeatingCandidate, i: number): SeatingCandidateTrace => ({
    rank: i + 1, archetype: c.archetype, wallIndex: c.wallIndex, score: round(c.score), walkwayWidthM: c.walkwayWidthM, moved: !!c.moved,
    costs: roundAll(c.costs), metrics: roundAll(c.metrics),
  });
  const detail = { proposals: generation.proposals, rejected: generation.rejected, candidates: generation.candidates.slice(0, top).map(trace) };
  if (!generation.candidates.length) return fallback(generation.reasons[0] ?? 'NO_FEASIBLE_CANDIDATE', { reasons: generation.reasons, ...detail });
  // Any generator reason code (TV_WALL_MOVED, NEEDS_SECOND_ZONE, ...) is a fallback: today's path, the reason recorded.
  if (generation.reasons.length) return fallback(generation.reasons[0]!, { reasons: generation.reasons, ...detail });
  const best = generation.candidates[0]!;
  const ids = new Set(best.items.map((i) => i.id));
  if (best.items.some((i) => !args.working.items.some((w) => w.id === i.id))) return fallback('UNKNOWN_MEMBER', detail);
  return {
    committed: best.items,
    record: { ...base, outcome: 'COMMITTED', reasons: [], tvWallKept: !best.moved, committedIds: [...ids].sort(), ...detail },
  };
}

/** The scene with the committed poses written over the moved items (everything else untouched). */
export function withCommitted(scene: SceneDocument, committed: readonly PlacedItem[]): SceneDocument {
  const byId = new Map(committed.map((i) => [i.id, i]));
  return { ...scene, items: scene.items.map((item) => byId.get(item.id) ?? item) };
}
