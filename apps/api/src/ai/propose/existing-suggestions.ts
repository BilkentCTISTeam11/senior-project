import {
  detectGroups, isExternalItem, itemDims, itemReferences, layoutUnreachableOpenings, LayoutRelationsSchema, productKind, validateScene,
  type FixtureDims, type LayoutContext, type LayoutInput, type LayoutResult, type PlacementIssue, type ProductDims,
} from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument, Vec3 } from '@keyif/scene-schema';
import type { CandidateContext, CandidateResult, CandidateSlot, CompactCandidate } from '../candidate-query.types';
import { isCodePlaced } from './code-placed';
import type { ProposeMode } from './propose.types';
import type { ExistingAlias } from './room-summary';
import { serverZones } from './room-summary';
import type { SuggestionAction, SuggestionIntent, SuggestionReason } from './stages/existing';

/**
 * AI-20a (spec §2, §4): from the model's intents about EXISTING items to suggestions that are safe in any subset the user accepts.
 * Never touches the proposal: every check runs against the union scene `U` (the proposal scene plus a ghost for each kept MOVE
 * target and SWAP product), so the occupied space after any accepted subset is inside `U`.
 */

export interface ExistingSuggestion {
  id: string;
  itemId: string;
  action: SuggestionAction;
  reason: SuggestionReason;
  note: string | null;
  from: { productId: string; position: Vec3; rotationY: number };
  to?: { position: Vec3; rotationY: number };
  swap?: { productId: string; variantId: null; unitPrice: number };
  priceDeltaTry: number;
}

/** A MOVE must change the pose by more than this (else it is not worth a row). */
export const MOVE_MIN_M = 0.3;
export const MOVE_MIN_RAD = (15 * Math.PI) / 180;
/** Code processing stops (the rest is dropped) when less than this is left of the proposal deadline. */
export const EXISTING_CODE_FLOOR_MS = 1_500;
const SWAP_LIMIT = 3;
/** Architect review 3: worst case of one single-request MOVE solve (the solver's budget is about 3 s); one starts only with this left. */
export const MOVE_SOLVE_MS = 4_000;
/** Architect review 3: wall-time cap of one SWAP candidate query. */
export const SWAP_QUERY_MS = 2_000;
/** Code review 1: wall-time cap of the dims read of the SWAP candidates. */
export const DIMS_MS = 1_000;
/** Code review 1: a SWAP starts only with two queries, the dims read and its trials (~0.5 s) left. */
export const SWAP_NEEDS_MS = 2 * SWAP_QUERY_MS + DIMS_MS + 500;
const GHOST_PREFIX = 'sg-';

const isRug = (d: ProductDims | undefined, anchor: string): boolean => !!d && anchor === 'FLOOR' && productKind(d, 'FLOOR') === 'rug';

/**
 * Spec §2: the actions each existing alias may get. Rule 1: nothing a placed new item depends on (a relation reference of the kept
 * solve, a group a new item joined, a parent/guest link, a lighting fixture), no guest, no code-placed item (curtains, spots).
 * D1: PLACE_ONLY none; PICK_ONLY SWAP/REMOVE; FULL_ROOM all three. SWAP/MOVE only FLOOR items in Step 1; MOVE never a rug.
 */
export function eligibleExisting(input: {
  mode: ProposeMode;
  existing: readonly ExistingAlias[];
  scene: SceneDocument;
  newItemIds: ReadonlySet<string>;
  relations: unknown;
  dims: ReadonlyMap<string, ProductDims>;
}): Map<string, SuggestionAction[]> {
  const out = new Map<string, SuggestionAction[]>();
  if (input.mode === 'PLACE_ONLY') return out;
  const blocked = new Set<string>();
  const items = (input.relations as { items?: unknown } | null)?.items;
  if (Array.isArray(items)) {
    for (const r of items as { item?: unknown }[]) {
      if (typeof r?.item !== 'string' || !input.newItemIds.has(r.item)) continue;
      try { for (const id of itemReferences(r as Parameters<typeof itemReferences>[0])) blocked.add(id); } catch { /* malformed: ignore */ }
    }
  }
  for (const item of input.scene.items) if (item.parentItemId) blocked.add(item.parentItemId);
  const lighting = input.scene.lighting;
  if (lighting.fixtureItemId) blocked.add(lighting.fixtureItemId);
  for (const f of lighting.fixtures ?? []) blocked.add(f.itemId);
  // A group (seating, dining, bed, desk) a new item joined keeps every existing member and its anchor.
  // Architect review 2: the same groups the solver's group defaults saw (kept relation edges included), so an existing table whose
  // chairs, an existing bed whose nightstands or an existing sofa whose coffee table were placed by a group default stays put.
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  const groups = detectGroups(input.scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), input.dims, parsed.success ? parsed.data.items : []);
  for (const g of groups) {
    const ids = [g.anchor, ...g.members.map((m) => m.id)];
    if (ids.some((id) => input.newItemIds.has(id))) for (const id of ids) blocked.add(id);
  }
  for (const { alias, item } of input.existing) {
    const d = itemDims(item, input.dims);
    if (blocked.has(item.id) || item.parentItemId || isCodePlaced(d?.categorySlug ?? '')) continue;
    const floor = item.anchor === 'FLOOR';
    const actions: SuggestionAction[] = [];
    if (input.mode === 'FULL_ROOM' && floor && d && !isRug(d, item.anchor)) actions.push('MOVE');
    // PRO-V1-8: an off-platform product is the designer's own choice; it is never offered a swap.
    if (floor && d && !isExternalItem(item)) actions.push('SWAP');
    actions.push('REMOVE');
    out.set(alias, actions);
  }
  return out;
}

export interface SuggestionPorts {
  solve(input: LayoutInput): Promise<LayoutResult>;
  candidatesFor(slot: CandidateSlot, ctx: CandidateContext): Promise<CandidateResult>;
  /** Dims (and fixtures) of products not yet known (a SWAP candidate). */
  dimsFor(ids: string[]): Promise<{ dims: Map<string, ProductDims>; fixtures: Map<string, FixtureDims> }>;
}

export interface SuggestionContext {
  mode: ProposeMode;
  room: RoomDocument;
  /** AI-31: the room context, passed on to each single-item solve. */
  context?: LayoutContext;
  /** The finished proposal scene (validated, no BLOCK issue). */
  scene: SceneDocument;
  dims: ReadonlyMap<string, ProductDims>;
  fixtures: ReadonlyMap<string, FixtureDims>;
  existing: readonly ExistingAlias[];
  eligible: ReadonlyMap<string, readonly SuggestionAction[]>;
  /** itemId -> unit price of its line in this design's cost summary (absent = not priced, so never refunded). */
  costLines: ReadonlyMap<string, number>;
  addedTotal: number;
  bandMax: number | null;
  style: readonly string[];
  roomType?: string;
  timeLeftMs(): number;
}

export interface SuggestionStats { offered: number; kept: number; dropped: Record<string, number> }

const issueKey = (i: PlacementIssue) => `${i.code}|${[...i.itemIds].sort().join(',')}`;
/**
 * Architect review 1: overlaps and clearances are WARNINGs in `validateScene`; the solver treats these codes as unsafe
 * (`unsafeCodes`, scene-engine `layout/solve.ts`, not exported; keep this copy in step). A suggestion may add none of them, nor a BLOCK.
 */
export const UNSAFE_CODES: ReadonlySet<string> = new Set([
  'DOOR_SWING', 'DOOR_CLEARANCE', 'ITEM_OVERLAP', 'CAPTURED_OVERLAP', 'WALKWAY_CLEARANCE', 'WALL_TOO_SHORT', 'CURTAIN_NOT_ON_WINDOW',
]);
const bad = (v: { issues: readonly PlacementIssue[] }) => v.issues.filter((i) => i.severity === 'BLOCK' || UNSAFE_CODES.has(i.code));

/** PRO-V1-8: an item that becomes a catalogue product does not keep the size block of an off-platform one. */
const withoutExternal = ({ external: _external, ...item }: PlacedItem): PlacedItem => item;

/** The real scene after applying `accepted` to the proposal scene (what the web merge does, FLOOR items, same pose for a swap). */
export function applySuggestions(scene: SceneDocument, accepted: readonly ExistingSuggestion[], assetVersion: (productId: string) => number = () => 1): SceneDocument {
  const removed = new Set(accepted.filter((s) => s.action === 'REMOVE').map((s) => s.itemId));
  const byItem = new Map(accepted.filter((s) => s.action !== 'REMOVE').map((s) => [s.itemId, s]));
  const items = scene.items.filter((i) => !removed.has(i.id)).map((i): PlacedItem => {
    const s = byItem.get(i.id);
    if (!s) return i;
    if (s.action === 'MOVE' && s.to) return { ...i, position: { ...s.to.position }, rotationY: s.to.rotationY };
    if (s.action === 'SWAP' && s.swap) return { ...withoutExternal(i), productId: s.swap.productId, variantId: null, assetVersion: assetVersion(s.swap.productId) };
    return i;
  });
  const lighting = {
    ...scene.lighting,
    ...(scene.lighting.fixtureItemId && removed.has(scene.lighting.fixtureItemId) ? { fixtureItemId: null } : {}),
    ...(scene.lighting.fixtures ? { fixtures: scene.lighting.fixtures.filter((f) => !removed.has(f.itemId)) } : {}),
  };
  return { ...scene, items, lighting };
}

/** Spec §4: intents (model order) -> kept suggestions. MOVEs first, then SWAPs, then REMOVEs; ids `x1..` in model order. */
export async function buildSuggestions(ctx: SuggestionContext, intents: readonly SuggestionIntent[], ports: SuggestionPorts): Promise<{ suggestions: ExistingSuggestion[]; stats: SuggestionStats }> {
  const dropped: Record<string, number> = {};
  const drop = (why: string) => { dropped[why] = (dropped[why] ?? 0) + 1; };
  const byAlias = new Map(ctx.existing.map((e) => [e.alias, e.item]));
  const dims = new Map(ctx.dims);
  const fixtures = new Map(ctx.fixtures);
  const zones = serverZones(ctx.room);
  let union: SceneDocument = ctx.scene;
  // Architect review 1: every check is absolute against the proposal scene P (not a diff against U), so no issue already in U can
  // hide a worse one; the only excuse is a ghost overlapping its own original (the real scene never holds both).
  const baseline = new Set(bad(validateScene(ctx.room, ctx.scene, dims)).map(issueKey));
  // Code review 4: an opening already unreachable in P does not veto every suggestion; only a newly unreachable one does.
  const unreachableBefore = new Set(layoutUnreachableOpenings({ room: ctx.room, products: dims }, ctx.scene));
  const newlyUnreachable = (scene: SceneDocument) => layoutUnreachableOpenings({ room: ctx.room, products: dims }, scene).some((id) => !unreachableBefore.has(id));
  const originalOf = new Map<string, string>();
  const excused = (i: PlacementIssue) => i.itemIds.length === 2 && i.itemIds.some((id) => originalOf.get(id) !== undefined && i.itemIds.includes(originalOf.get(id)!));
  let ghosts = 0;
  const kept = new Map<SuggestionIntent, ExistingSuggestion>();
  const assets = new Map<string, number>();
  let positive = 0; // Σ max(0, delta) of the kept suggestions (the worst subset for the band)
  const fitsBand = (delta: number) => ctx.bandMax === null || ctx.addedTotal + positive + Math.max(0, delta) <= ctx.bandMax + 1e-9;
  const timeOk = (need = EXISTING_CODE_FLOOR_MS) => ctx.timeLeftMs() >= need;
  const fromOf = (item: PlacedItem) => ({ productId: item.productId, position: { ...item.position }, rotationY: item.rotationY });
  const base = (intent: SuggestionIntent, item: PlacedItem) => ({ id: '', itemId: item.id, action: intent.action, reason: intent.reason, note: intent.note, from: fromOf(item) });

  /**
   * Adds `ghost` (a stand-in for `original` at its target pose or as its swap product) to U when U then has no BLOCK or unsafe issue
   * beyond the proposal scene's (the ghost/original overlaps excused) and every opening stays reachable (absolute: reachability only
   * gets worse with more obstacles, so U reachable covers every subset, and later MOVE solves never start from a blocked baseline).
   */
  const tryGhost = (ghost: PlacedItem, original: string): boolean => {
    const next: SceneDocument = { ...union, items: [...union.items, ghost] };
    originalOf.set(ghost.id, original);
    const fresh = bad(validateScene(ctx.room, next, dims)).filter((i) => !baseline.has(issueKey(i)) && !excused(i));
    if (fresh.length > 0 || newlyUnreachable(next)) {
      originalOf.delete(ghost.id);
      return false;
    }
    union = next;
    return true;
  };

  // Architect review 1: one suggestion per item, the first in MODEL order, before the MOVE -> SWAP -> REMOVE processing order.
  const seen = new Set<string>();
  const unique = intents.filter((i) => {
    if (seen.has(i.alias)) { drop('DUPLICATE'); return false; }
    seen.add(i.alias);
    return true;
  });
  const ordered = [
    ...unique.filter((i) => i.action === 'MOVE'), ...unique.filter((i) => i.action === 'SWAP'), ...unique.filter((i) => i.action === 'REMOVE'),
  ];
  for (const intent of ordered) {
    const item = byAlias.get(intent.alias);
    if (!item || !(ctx.eligible.get(intent.alias) ?? []).includes(intent.action)) { drop('INELIGIBLE'); continue; }
    if (!timeOk()) { drop('TIME'); continue; }
    if (intent.action === 'REMOVE') {
      const delta = -(ctx.costLines.get(item.id) ?? 0);
      kept.set(intent, { ...base(intent, item), priceDeltaTry: round2(delta) });
      continue;
    }
    if (intent.action === 'MOVE') {
      // Architect review 3: a single-request solve is synchronous; start one only with its worst case left (`MOVE_SOLVE_MS`).
      if (!timeOk(MOVE_SOLVE_MS)) { drop('TIME'); continue; }
      const zone = intent.toZone ? zones.find((z) => z.id === intent.toZone) : undefined;
      if (intent.toWall === null && !zone) { drop('NO_TARGET'); continue; }
      const relation = { item: item.id, ...(intent.toWall !== null ? { against: { wallIndex: intent.toWall } } : {}), ...(zone ? { zone: zone.id } : {}) };
      let result: LayoutResult;
      try {
        result = await ports.solve({
          room: ctx.room, scene: union, products: dims, fixtures,
          requests: [{ itemId: item.id, productId: item.productId, variantId: item.variantId, assetVersion: item.assetVersion, anchor: item.anchor, priority: 5, essential: true }],
          relations: { zones: zone ? [{ id: zone.id, polygon: zone.polygon }] : [], items: [relation] },
          allowMoveManual: true, deviceTier: 'touch', ...(ctx.context ? { context: ctx.context } : {}),
        });
      } catch { drop('SOLVE_ERROR'); continue; }
      const placed = result.placed.find((p) => p.id === item.id);
      if (!placed) { drop('NOT_PLACED'); continue; }
      const dist = Math.hypot(placed.position.x - item.position.x, placed.position.z - item.position.z);
      const turn = Math.abs(Math.atan2(Math.sin(placed.rotationY - item.rotationY), Math.cos(placed.rotationY - item.rotationY)));
      if (dist <= MOVE_MIN_M && turn <= MOVE_MIN_RAD) { drop('TOO_SMALL'); continue; }
      const ghost: PlacedItem = { ...item, id: `${GHOST_PREFIX}${++ghosts}`, position: { ...placed.position }, rotationY: placed.rotationY };
      if (!tryGhost(ghost, item.id)) { drop('BLOCKS'); continue; }
      kept.set(intent, { ...base(intent, item), to: { position: { ...placed.position }, rotationY: placed.rotationY }, priceDeltaTry: 0 });
      continue;
    }
    // SWAP (code review 1): two candidate queries, the dims read and the trials must all fit before the deadline.
    if (!timeOk(SWAP_NEEDS_MS)) { drop('TIME'); continue; }
    const old = ctx.costLines.get(item.id) ?? 0;
    const category = intent.swapCategory ?? itemDims(item, dims)?.categorySlug;
    if (!category) { drop('NO_CATEGORY'); continue; }
    const priceMax = ctx.bandMax === null ? Number.MAX_SAFE_INTEGER : Math.max(0, ctx.bandMax - ctx.addedTotal - positive + old);
    const query = async (style: string[]) => (await within(ports.candidatesFor(
      { slotId: `x-${intent.alias}`, category, kind: 'OBJECT', style, colour: [], material: [], priceMax, ...(ctx.roomType ? { roomType: ctx.roomType as CandidateSlot['roomType'] } : {}) },
      { room: ctx.room, limit: SWAP_LIMIT, diagnostics: 'NONE' },
    ).then((r) => r.candidates), Math.min(SWAP_QUERY_MS, ctx.timeLeftMs() - 500), [] as CompactCandidate[]));
    let pool = await query([...ctx.style]);
    if (pool.length === 0 && ctx.style.length > 0) pool = await query([]);
    const objects = pool.filter((c): c is Extract<CompactCandidate, { kind: 'OBJECT' }> => c.kind === 'OBJECT' && c.id !== item.productId && c.allowedAnchors.includes('FLOOR'));
    if (objects.length === 0) { drop('NO_CANDIDATE'); continue; }
    const missing = objects.map((c) => c.id).filter((id) => !dims.has(id));
    if (missing.length > 0) {
      const more = await within(ports.dimsFor(missing), Math.min(DIMS_MS, ctx.timeLeftMs() - 500), null);
      if (!more) { drop('NO_DIMS'); continue; }
      for (const [k, v] of more.dims) dims.set(k, v);
      for (const [k, v] of more.fixtures) fixtures.set(k, v);
    }
    let chosen: Extract<CompactCandidate, { kind: 'OBJECT' }> | undefined;
    for (const c of objects) {
      if (!dims.has(c.id) || !fitsBand(c.price - old) || !timeOk()) continue;
      const ghost: PlacedItem = { ...withoutExternal(item), id: `${GHOST_PREFIX}${++ghosts}`, productId: c.id, variantId: null, assetVersion: c.assetVersion, origin: 'AI' };
      if (tryGhost(ghost, item.id)) { chosen = c; break; }
    }
    if (!chosen) { drop('NO_FIT'); continue; }
    const delta = round2(chosen.price - old);
    positive += Math.max(0, delta);
    assets.set(chosen.id, chosen.assetVersion);
    kept.set(intent, { ...base(intent, item), swap: { productId: chosen.id, variantId: null, unitPrice: chosen.price }, priceDeltaTry: delta });
  }

  // Model order, ids x1..xN; then the defensive final guard (spec §4.5).
  let suggestions = intents.flatMap((i) => (kept.has(i) ? [kept.get(i)!] : []));
  const assetOf = (productId: string) => assets.get(productId) ?? 1;
  suggestions = finalGuard(ctx.room, ctx.scene, suggestions, dims, assetOf, drop, () => timeOk());
  suggestions = suggestions.map((s, i) => ({ ...s, id: `x${i + 1}` }));
  return { suggestions, stats: { offered: intents.length, kept: suggestions.length, dropped } };
}

/** Resolves `fallback` when `promise` takes longer than `ms` (code review 1: no await of this stage is unbounded). */
async function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), Math.max(0, ms)); })]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100 + 0; // + 0: never -0

/** New BLOCK or unsafe issues, or unreachable openings, of `after` against the proposal scene `before`. */
export function subsetProblems(room: RoomDocument, before: SceneDocument, after: SceneDocument, dims: ReadonlyMap<string, ProductDims>): number {
  const known = new Set(bad(validateScene(room, before, dims)).map(issueKey));
  const fresh = bad(validateScene(room, after, dims)).filter((i) => !known.has(issueKey(i)));
  const before_ = new Set(layoutUnreachableOpenings({ room, products: dims }, before));
  return fresh.length + layoutUnreachableOpenings({ room, products: dims }, after).filter((id) => !before_.has(id)).length;
}

/**
 * Defensive assertion (the ghost checks already guarantee it): each suggestion alone, then the accepted set grown in model order,
 * dropping the first one whose addition makes a problem (code review nit: fairer than cutting from the end). Counted as `GUARD`.
 * Out of time, the not yet checked ones are dropped (`TIME`), never shipped unchecked.
 */
function finalGuard(
  room: RoomDocument, scene: SceneDocument, list: ExistingSuggestion[], dims: ReadonlyMap<string, ProductDims>,
  assetOf: (productId: string) => number, drop: (why: string) => void, timeOk: () => boolean,
): ExistingSuggestion[] {
  const out: ExistingSuggestion[] = [];
  for (const s of list) {
    if (!timeOk()) { drop('TIME'); continue; }
    if (subsetProblems(room, scene, applySuggestions(scene, [s], assetOf), dims) > 0
      || subsetProblems(room, scene, applySuggestions(scene, [...out, s], assetOf), dims) > 0) { drop('GUARD'); continue; }
    out.push(s);
  }
  return out;
}
