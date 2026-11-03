import { roomOpenings, wallsOf } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { curtainWindows } from './code-placed';
import type { Brief } from './stages/brief';
import type { UnplacedCause, UnplacedCode } from './propose.types';
import {
  BUDGET_KEYS, COLOUR_VOCABULARY, DEFAULT_BUDGET_SHARE, SURFACE_CATEGORIES, budgetKeyOf, isOpeningCategory, isSurfaceCategory, layerOf, type BudgetKey, type Layer,
} from './vocabulary';

/**
 * AI-17 (owner decision 2026-11-03): an AI proposal adds at most this many new object items. A ceiling, not a target: the brief
 * prompt says so, and the room capacity and the density cap still bound small rooms. Combined with the plan's remaining placement
 * quota as `min(plan remaining, AI_MAX_NEW_ITEMS)` (`ProposeService`); the plan quota stays the business rule for saving.
 */
export const AI_MAX_NEW_ITEMS = 50;
/**
 * AI-07 E8 (review M4): at most this many slots after the pinned filter, the duplicate merge and the room checks. The brief schema
 * has no array bound (the provider never sees `maxItems`); the cut slots are reported as `TOO_MANY_SLOTS`.
 */
export const MAX_BRIEF_SLOTS = 30;
/** After the door/window expansion (AI-17: 40 -> 50 with the 30-slot cap, 30 + 2 x `MAX_OPENING_SLOTS` fits with room to spare). */
export const MAX_EXPANDED_SLOTS = 50;
export const MAX_OPENING_SLOTS = 6;
/**
 * AI-20a0 (owner 2026-11-03: 8+ dining chairs, several tables): most identical items one slot may hold, the brief's `count` enum
 * (`SLOT_COUNTS`) and the duplicate-merge clamp. 16 covers a 12-14 seat dining or a 16 seat meeting table; a slot never splits
 * across relations chunks (`CHUNK_MAX_ITEMS` 20), so 16 seats + table + rug still fit one. Totals stay bounded by
 * `AI_MAX_NEW_ITEMS`, the plan quota, the capacity guide and the density cap. Merged instances over it are `QUOTA_ITEMS`.
 */
export const MAX_SLOT_COUNT = 16;

export interface PlanSlot {
  slotId: string;
  category: string;
  kind: 'OBJECT' | 'SURFACE';
  layer: Layer;
  surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING';
  /** Surface on exactly this wall (ACCENT_WALL). */
  accentWallIndex?: number;
  openingId?: string;
  openingKind?: 'DOOR' | 'WINDOW';
  count: number;
  priority: number;
  mustHave: boolean;
  /** AI-07 E10e-b: the user named or asked for it (merged by OR; pinned slots are named). Implies `mustHave`. */
  named: boolean;
  /** A user-pinned product: never asked, never downgraded. */
  pinnedProductId?: string;
  /**
   * AI-16 E (AI-14 review B1): instances the budget must keep (absent = all of `count`). A named curtain protects one: its further
   * instances are trimmed by `enforceBudget` before the budget fails, each reported `OVER_BUDGET`.
   */
  protectedCount?: number;
  /** AI-07 E6d: the user's colour wish of a SURFACE slot (closed vocabulary, at most two; absent when none). */
  wishColours?: string[];
}

/** At most this many wish colours per surface slot (server clamp; the brief schema has no array bound, review M4). */
export const MAX_WISH_COLOURS = 2;
const firstColours = (colours: readonly string[]): string[] => [...new Set(colours)].slice(0, MAX_WISH_COLOURS);

export interface DroppedSlot { slotId: string; category: string; layer: Layer; reason: UnplacedCode; cause?: UnplacedCause }

export interface SlotPlan {
  slots: PlanSlot[]; dropped: DroppedSlot[]; share: Record<BudgetKey, number>;
  /**
   * AI-07 E10e-w: merged brief slots of a door/window category that the user did not ask for (`named` false), left out silently
   * before the slot cap, the quota and the opening expansion (a count of brief slots, not of openings). Never in the response.
   */
  omittedOpenings: number;
}

/**
 * AI-07 E10e-w: `NAMED_ONLY` (the pipeline) plans a door/window slot only when it is named; `ALL` is the pre-E10e-w plan, kept
 * only so the eval's `BriefIndex` can still match captures made before the rule.
 */
export type OpeningPolicy = 'NAMED_ONLY' | 'ALL';

/** Clamp to 0..1 and rescale to sum 1; all zero (or not finite) falls back to the fixed split. */
export function normaliseShare(input: Partial<Record<BudgetKey, number>> | undefined): Record<BudgetKey, number> {
  const clamped = BUDGET_KEYS.map((k) => {
    const v = input?.[k];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
  });
  const sum = clamped.reduce((a, b) => a + b, 0);
  if (sum <= 1e-9) return { ...DEFAULT_BUDGET_SHARE };
  return Object.fromEntries(BUDGET_KEYS.map((k, i) => [k, clamped[i]! / sum])) as Record<BudgetKey, number>;
}

/** Placed items: objects that are not a door/window product (those fill an opening and are not `scene.items`). */
const isItemSlot = (s: Pick<PlanSlot, 'kind' | 'openingId' | 'category'>): boolean =>
  s.kind === 'OBJECT' && s.openingId === undefined && !isOpeningCategory(s.category);

/** Longest wall without any opening on it, or undefined. */
function accentWall(room: RoomDocument): number | undefined {
  const used = new Set(room.openings.map((o) => o.wallIndex));
  const free = wallsOf(room.floorPolygon).filter((w) => !used.has(w.index)).sort((a, b) => b.length - a.length || a.index - b.index);
  return free[0]?.index;
}

export interface PlanInput {
  brief: Brief;
  room: RoomDocument;
  /** Categories the user pinned (their slots are not planned again). */
  pinnedCategories: ReadonlySet<string>;
  /** Items the user may still add (null = no limit), after the pinned products. */
  maxNewItems: number | null;
  /** AI-07 E10e-w: default `NAMED_ONLY`; `ALL` is for matching pre-E10e-w eval captures only. */
  openings?: OpeningPolicy;
  /**
   * AI-14 follow-up 2: the user's normalised brief. A planned curtain slot whose brief names curtains (`namesCurtains`) is named
   * (so mustHave, owner decision "named brief items are mustHave") even when the model left `named` false. Absent (the eval's
   * re-plans of old captures) = the model's flag only.
   */
  briefText?: string;
  /**
   * AI-14 review S3: curtain windows that already carry a curtain of the scene (`curtainedWindowIds`, the test `codeRelations`
   * uses). A named curtain slot asks for one curtain per window still bare (at least one). Absent = every window is bare.
   */
  curtainedWindowIds?: ReadonlySet<string>;
}

/**
 * AI-14 follow-up 2 (review S4): the brief names curtains (perde, tül, fon perde, stor perde, curtain/drape, Turkish suffixes
 * allowed). The text is lower-cased with the Turkish locale first (`PERDESİZ` is `perdesiz`; the English words accept the dotless
 * `ı` that `I` becomes there). Letter-bounded like `mentionsOpening`; `perdesiz` ("without curtains") never counts, and a mention
 * with a negation nearby in the same clause (`perde olmasın`, `tül istemiyorum`, `perde yok`, `hayır perde`, `no curtains`,
 * `without drapes`) does not count either. It only upgrades a curtain slot the model planned, it never adds one.
 */
const CURTAIN_WORDS = /(?<!\p{L})(?:perde(?!s[iı]z)\p{L}*|t[üu]l(?:ler\p{L}*|l[eüu]|den|[eüu])?(?!\p{L})|curta[iı]n(?:s|ed)?(?!\p{L})|drap(?:e|es|ed|ery|er[iı]es)(?!\p{L}))/gu;
/** Compared with `ı` folded to `i` (so `OLMASIN`, `olmasin` and `WITHOUT` read the same as their lower-case forms). */
const NEGATIONS_AFTER = new Set(['olmasin', 'olmamali', 'istemiyorum', 'istemiyoruz', 'istemem', 'istemeyiz', 'yok', 'hayir', 'değil']);
const NEGATIONS_BEFORE = new Set(['no', 'without', 'hayir']);
const CLAUSE_END = /[,.;:!?\n]/u;
const words = (s: string): string[] => (s.match(/\p{L}+/gu) ?? []).map((w) => w.replace(/ı/g, 'i'));
export const namesCurtains = (text: string): boolean => {
  const t = text.toLocaleLowerCase('tr-TR');
  for (const m of t.matchAll(CURTAIN_WORDS)) {
    const end = m.index + m[0].length;
    const after = t.slice(end).split(CLAUSE_END, 1)[0]!;
    const before = t.slice(0, m.index).split(CLAUSE_END).at(-1)!;
    if (words(after).slice(0, 3).some((w) => NEGATIONS_AFTER.has(w))) continue;
    if (words(before).slice(-2).some((w) => NEGATIONS_BEFORE.has(w))) continue;
    return true;
  }
  return false;
};

/**
 * AI-16 D: the brief asks for a sofa in words the catalogue files under `kanepe` while saying "koltuk": a corner/L/U koltuk, a
 * 2/3/4-seat koltuk (`3 kişilik`, `3'lü`, `üçlü`, `iki kişilik`). Lower-cased with the Turkish locale; letter-bounded; digits and
 * iki/üç/dört need a seat suffix (`'li/lı/lu/lü`, `kişilik`), so "kanepe, 2 koltuk" (two armchairs) never counts. Review fix 1: at
 * most two words stand between the qualifier and `koltu…`, and only describing ones (`SOFA_FILLERS`: bir, size, comfort, style,
 * material and the catalogue colour words), so "4 kişilik masa ve koltuk" or "köşe için bir koltuk" never counts, nor does a
 * work/gaming/bean-bag/ergonomic/massage chair. Never for a `koltuk takımı` (a set), a `3+2+1` set or `koltuksuz` ("without a
 * koltuk"), and a mention negated in its clause (the curtain rule's words, `değil` among them) does not count.
 */
const SOFA_QUALIFIER = String.raw`(?:köşe|l|u|ikili|üçlü|dörtlü|(?:[234]|iki|üç|dört)\s*(?:['’]?\s*(?:li|lı|lu|lü)|kişilik))`;
const SOFA_FILLERS = [
  ...new Set([
    'bir', 'büyük', 'küçük', 'geniş', 'rahat', 'modern', 'şık', 'yeni', 'kumaş', 'deri', 'keten', 'kadife', 'koyu', 'açık',
    ...COLOUR_VOCABULARY.flatMap((c) => c.toLocaleLowerCase('tr-TR').split(/[\s-]+/u)),
  ]),
].sort((a, b) => b.length - a.length);
const SOFA_WORDS = new RegExp(
  String.raw`(?<![\p{L}\p{N}])${SOFA_QUALIFIER}(?!\p{L})(?:\s+(?:${SOFA_FILLERS.join('|')})(?!\p{L})){0,2}\s+(koltu\p{L}*)`,
  'gu',
);
const WITHOUT_SUFFIX = /^koltuks[ıiuü]z/u;
const SET_FORM = /\d\s*\+\s*\d/u;
export const namesSofa = (text: string): boolean => {
  const t = text.toLocaleLowerCase('tr-TR');
  if (SET_FORM.test(t)) return false;
  for (const m of t.matchAll(SOFA_WORDS)) {
    if (WITHOUT_SUFFIX.test(m[1]!)) continue;
    const end = m.index + m[0].length;
    const after = t.slice(end).split(CLAUSE_END, 1)[0]!;
    const before = t.slice(0, m.index).split(CLAUSE_END).at(-1)!;
    const next = words(after)[0];
    if (next !== undefined && next.startsWith('takim')) continue;
    if (words(after).slice(0, 3).some((w) => NEGATIONS_AFTER.has(w))) continue;
    if (words(before).slice(-2).some((w) => NEGATIONS_BEFORE.has(w))) continue;
    return true;
  }
  return false;
};

/** Categories that already are a sofa: with one of them in the brief (or pinned) no `koltuk` becomes a `kanepe`. */
const SOFA_CATEGORIES = new Set(['kanepe', 'moduler-kanepe', 'set']);

/**
 * AI-16 D: the brief slots with the first `koltuk` slot re-categorised to a named, mustHave `kanepe` when the user's text names a
 * sofa (`namesSofa`) and neither the brief nor the pins have a sofa already; a pinned `koltuk` is left alone. A count above one keeps
 * the rest as armchairs (1 kanepe + count-1 koltuk). Runs before the duplicate merge and id minting.
 */
function remapSofa(slots: Brief['slots'], pinned: ReadonlySet<string>, briefText: string | undefined): Brief['slots'] {
  if (briefText === undefined || pinned.has('koltuk') || [...SOFA_CATEGORIES].some((c) => pinned.has(c))) return slots;
  if (slots.some((x) => SOFA_CATEGORIES.has(x.category))) return slots;
  const at = slots.findIndex((x) => x.category === 'koltuk');
  if (at < 0 || !namesSofa(briefText)) return slots;
  const seat = slots[at]!;
  type BriefSlot = Brief['slots'][number];
  const sofa: BriefSlot = { ...seat, category: 'kanepe', count: 1, mustHave: true, named: true };
  const rest: BriefSlot[] = seat.count > 1 ? [{ ...seat, count: (seat.count - 1) as BriefSlot['count'] }] : [];
  return [...slots.slice(0, at), sofa, ...rest, ...slots.slice(at + 1)];
}

/**
 * The server's slot plan from the model's brief: categories are vocabulary-checked by the schema; here layers are derived from
 * the category tree, duplicates merged, impossible slots dropped with a reason, the item quota applied, ids minted
 * (`s1..sN`, the model never names slots) and door/window slots expanded to one slot per matching opening.
 */
export function planSlots(input: PlanInput): SlotPlan {
  const { brief, room } = input;
  const share = normaliseShare(brief.budgetShare);
  type Draft = Omit<PlanSlot, 'slotId'>;
  const merged = new Map<string, Draft>();
  const drafts: Draft[] = [];
  const dropped: Omit<DroppedSlot, 'slotId'>[] = [];
  /** AI-20a0: merged object drafts whose summed count went over `MAX_SLOT_COUNT` (the uncapped sum). */
  const requested = new Map<Draft, number>();

  for (const s of remapSofa(brief.slots, input.pinnedCategories, input.briefText)) {
    if (input.pinnedCategories.has(s.category)) continue;
    const surface = isSurfaceCategory(s.category);
    let target: 'FLOOR' | 'WALL' | 'CEILING' | undefined;
    let accent = false;
    if (surface) {
      const allowed = SURFACE_CATEGORIES[s.category]!;
      const wanted = s.surfaceTarget === 'ACCENT_WALL' ? 'WALL' : s.surfaceTarget === 'NONE' ? undefined : s.surfaceTarget;
      target = (wanted && allowed.includes(wanted) ? wanted : allowed[0]) as 'FLOOR' | 'WALL' | 'CEILING';
      accent = target === 'WALL' && s.surfaceTarget === 'ACCENT_WALL';
    }
    // AI-07 E10e-b (spec 4.6.2.1): named ⇒ mustHave in code, whatever the model wrote; a brief without the field reads false.
    // Review F2 (Q8): objects only; a surface slot marked named stays as the model wrote mustHave.
    const named = !surface && (s as { named?: unknown }).named === true;
    const draft: Draft = {
      category: s.category, kind: surface ? 'SURFACE' : 'OBJECT', layer: layerOf(s.category, target), surfaceTarget: target,
      count: surface ? 1 : s.count, priority: s.priority, mustHave: s.mustHave || named, named,
      ...(accent ? { accentWallIndex: -1 } : {}),
      ...(surface && s.colours.length > 0 ? { wishColours: firstColours(s.colours) } : {}),
    };
    const key = `${s.category}|${target ?? ''}|${accent}`;
    const existing = merged.get(key);
    if (existing) {
      const sum = existing.count + (surface ? 0 : draft.count);
      existing.count = Math.min(MAX_SLOT_COUNT, sum);
      // AI-20a0: remember what the merge asked for; the overflow is reported after the room checks (the AI-20a0 overflow loop after `kept`).
      if (sum > MAX_SLOT_COUNT) requested.set(existing, Math.max(requested.get(existing) ?? 0, sum));
      existing.priority = Math.max(existing.priority, draft.priority);
      existing.mustHave = existing.mustHave || draft.mustHave;
      existing.named = existing.named || draft.named;
      if (draft.wishColours) existing.wishColours = firstColours([...(existing.wishColours ?? []), ...draft.wishColours]);
    } else {
      merged.set(key, draft);
      drafts.push(draft);
    }
  }

  // AI-07 E6c (review M2c): the same window set the code-placed curtains use; an interior-wall window cannot take one.
  const windows = curtainWindows(room);
  const windowCount = windows.length;
  const hasWindow = windowCount > 0;
  const bareWindows = windows.filter((o) => !input.curtainedWindowIds?.has(o.id)).length;
  const kept: Draft[] = [];
  const reject = (d: Draft, reason: UnplacedCode) => dropped.push({ category: d.category, layer: d.layer, reason });
  const namedOpeningsOnly = (input.openings ?? 'NAMED_ONLY') === 'NAMED_ONLY';
  const curtainsNamed = input.briefText !== undefined && namesCurtains(input.briefText);
  let omittedOpenings = 0;
  for (const d of drafts) {
    // AI-07 E10e-w (owner decision 2026-11-01): a door/window product only when the user asked for it (named, after the merge).
    // Silent: before the cap, the quota, id minting and the expansion, so it takes no slot seat, id, query or budget share.
    if (namedOpeningsOnly && isOpeningCategory(d.category) && !d.named) { omittedOpenings += 1; continue; }
    if (d.category === 'perde' && !hasWindow) { reject(d, 'NO_WINDOW'); continue; }
    // AI-14 follow-up 2 (D3 "curtains on every window"): named curtains are mustHave, one per bare window (review S3); the item
    // quota protects one of them (review B1, below).
    if (d.category === 'perde' && curtainsNamed) { d.named = true; d.mustHave = true; d.count = Math.max(1, bareWindows); }
    // AI-14 F10a (D3, review item 4): one curtain per window. Clamped here, before selection, so no query or budget share goes to a
    // curtain the code placement would drop; each extra is reported honestly (one entry per instance, never `WINDOW_FULL`).
    if (d.category === 'perde' && d.count > windowCount) {
      for (let k = windowCount; k < d.count; k++) reject(d, 'ONE_CURTAIN_PER_WINDOW');
      d.count = windowCount;
    }
    if (d.accentWallIndex !== undefined) {
      const wall = accentWall(room);
      if (wall === undefined) { reject(d, 'NO_WALL'); continue; }
      d.accentWallIndex = wall;
    }
    kept.push(d);
  }
  // AI-20a0 (review 1-2): a merged count over `MAX_SLOT_COUNT` is reported one `QUOTA_ITEMS` row per instance (the
  // `ONE_CURTAIN_PER_WINDOW` precedent), never cut silently. Only kept item slots: a curtain's count is re-derived from the windows
  // above and a door/window count means nothing (expanded per opening), so neither gets rows.
  for (const d of kept) {
    const sum = requested.get(d);
    if (sum === undefined || !isItemSlot(d) || d.category === 'perde') continue;
    for (let k = MAX_SLOT_COUNT; k < sum; k++) reject(d, 'QUOTA_ITEMS');
  }

  // AI-07 E8: slot cap. mustHave first, then higher priority, then the model's order; the kept slots stay in the model's order.
  if (kept.length > MAX_BRIEF_SLOTS) {
    const keep = new Set(kept.map((d, i) => ({ d, i }))
      .sort((a, b) => Number(b.d.mustHave) - Number(a.d.mustHave) || b.d.priority - a.d.priority || a.i - b.i)
      .slice(0, MAX_BRIEF_SLOTS).map(({ d }) => d));
    const cut = kept.filter((d) => !keep.has(d));
    kept.splice(0, kept.length, ...kept.filter((d) => keep.has(d)));
    for (const d of cut) reject(d, 'TOO_MANY_SLOTS');
  }

  // AI-14 review B1: a named curtain is protected for ONE instance. Its extra instances (one per further window) are trimmed like
  // any count before a mustHave slot is removed, each reported `QUOTA_ITEMS`; the single protected instance goes last.
  const protectedCurtain = (x: Draft) => x.category === 'perde' && curtainsNamed;
  // Item quota: remove the lowest-priority non-mustHave object slots first, then trim mustHave counts (widest first), then remove
  // mustHave slots from the end of the list (named curtains last).
  const itemBudget = Math.min(AI_MAX_NEW_ITEMS, input.maxNewItems ?? AI_MAX_NEW_ITEMS);
  const itemCount = () => kept.filter(isItemSlot).reduce((n, s) => n + s.count, 0);
  const byWorst = () => kept.map((s, i) => ({ s, i })).filter(({ s }) => isItemSlot(s) && !s.mustHave)
    .sort((a, b) => a.s.priority - b.s.priority || b.i - a.i)[0];
  const trim = (x: Draft) => {
    x.count -= 1;
    if (protectedCurtain(x)) reject(x, 'QUOTA_ITEMS');
  };
  while (itemCount() > itemBudget) {
    const worst = byWorst();
    if (!worst) break;
    kept.splice(worst.i, 1);
    reject(worst.s, 'QUOTA_ITEMS');
  }
  while (itemCount() > itemBudget) {
    const widest = kept.filter((s) => isItemSlot(s) && s.count > 1).sort((a, b) => b.count - a.count)[0];
    if (!widest) break;
    trim(widest);
  }
  while (itemCount() > itemBudget) {
    const last = [...kept].reverse().find((x) => isItemSlot(x) && !protectedCurtain(x)) ?? [...kept].reverse().find(isItemSlot);
    if (!last) break;
    if (last.count > 1) { trim(last); continue; }
    kept.splice(kept.indexOf(last), 1);
    reject(last, 'QUOTA_ITEMS');
  }

  const slots: PlanSlot[] = [];
  const expansions: { base: PlanSlot; kind: 'DOOR' | 'WINDOW' }[] = [];
  kept.forEach((d, i) => {
    const slot: PlanSlot = { ...d, slotId: `s${i + 1}`, ...(protectedCurtain(d) && d.count > 1 ? { protectedCount: 1 } : {}) };
    if (isOpeningCategory(d.category)) expansions.push({ base: slot, kind: d.layer === 'DOOR' ? 'DOOR' : 'WINDOW' });
    else slots.push(slot);
  });
  const droppedOut: DroppedSlot[] = [];
  for (const { base, kind } of expansions) {
    const openings = roomOpenings(room).filter((o) => o.type === kind)
      .sort((a, b) => b.width * b.height - a.width * a.height || (a.id < b.id ? -1 : 1)).slice(0, MAX_OPENING_SLOTS);
    if (openings.length === 0) {
      droppedOut.push({ slotId: base.slotId, category: base.category, layer: base.layer, reason: 'NO_MATCH' });
      continue;
    }
    openings.forEach((o, k) => slots.push({
      ...base, slotId: `${base.slotId}-o${k + 1}`, count: 1, openingId: o.id, openingKind: kind,
    }));
  }
  // Keep slot order stable by id: base slots and their expansions interleave in the model's order.
  slots.sort((a, b) => slotOrder(a.slotId) - slotOrder(b.slotId));
  while (slots.length > MAX_EXPANDED_SLOTS) {
    const worst = slots.map((s, i) => ({ s, i })).filter(({ s }) => !s.mustHave).sort((a, b) => a.s.priority - b.s.priority || b.i - a.i)[0];
    if (!worst) break;
    slots.splice(worst.i, 1);
    droppedOut.push({ slotId: worst.s.slotId, category: worst.s.category, layer: worst.s.layer, reason: 'QUOTA_ITEMS' });
  }
  // Dropped slots get ids after the kept ones, so every id in the response is server-minted and unique.
  let next = kept.length + 1;
  const droppedAll: DroppedSlot[] = [...dropped.map((d) => ({ ...d, slotId: `s${next++}` })), ...droppedOut];
  return { slots, dropped: droppedAll, share, omittedOpenings };
}

/** `s4` and `s4-o2` sort as 4.02, so an expansion follows its base. */
function slotOrder(slotId: string): number {
  const m = /^s(\d+)(?:-o(\d+))?$/.exec(slotId);
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : Number.MAX_SAFE_INTEGER;
}

export { budgetKeyOf };
