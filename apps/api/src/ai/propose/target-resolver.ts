import { openingFrameFootprint, wallsOf } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import type { InteractionView } from './interaction-context';
import { MOVE_ITEM_IDS_MAX } from './targeted-move';
import { CATEGORY_TREE } from './vocabulary';

/**
 * AI-29 targeted move, step 0: which existing item does the user mean? The chat model used to pick an itemId out of a list; two identical
 * armchairs made that a coin flip ("the one near the door" went to the far one). Now the model only describes the item (category slug
 * the model sees in get_my_design plus a selector) and THIS pure code measures the room and decides, or says it cannot (ITEM_AMBIGUOUS)
 * so the assistant asks. The door and window geometry is the same helper get_my_design uses, so the two can never disagree.
 */

/** Two candidates whose metric differs by less than this are the same answer to "nearest/farthest": ask, do not guess. */
export const AMBIGUITY_M = 0.3;

export const TARGET_SELECTORS = ['only', 'all', 'nearest_door', 'farthest_door', 'nearest_window', 'farthest_window', 'nearest_tv', 'farthest_tv'] as const;
export type TargetSelector = (typeof TARGET_SELECTORS)[number];
/**
 * S1.3: selectors that name an item by what the user just did in the editor (the interaction context the web sends with the message):
 *  - `last_moved`: the targets of the last APPLIED movement; `last_reference`: its references; `selected`: the items selected in the editor.
 * They are resolved against ids, never guessed: a stale context is CONTEXT_STALE, a missing one CONTEXT_MISSING, a deleted item ITEM_NOT_FOUND.
 */
export const CONTEXT_SELECTORS = ['last_moved', 'last_reference', 'selected'] as const;
export type ContextSelector = (typeof CONTEXT_SELECTORS)[number];
const isContextSelector = (selector: string): selector is ContextSelector => (CONTEXT_SELECTORS as readonly string[]).includes(selector);
/**
 * A reference ("next to the other armchair") can also be "the other one of the category": every item of it that is not itself moving.
 * A move TARGET can be `other` too: the other item of the category than the last moved (else the selected) one; ambiguous unless exactly one.
 */
export const REFERENCE_SELECTORS = [...TARGET_SELECTORS, 'other', ...CONTEXT_SELECTORS] as const;
export type ReferenceSelector = (typeof REFERENCE_SELECTORS)[number];
export const MOVE_TARGET_SELECTORS = REFERENCE_SELECTORS;
export type MoveTargetSelector = ReferenceSelector;

export interface TargetDescriptor { category: string; selector: MoveTargetSelector }
export interface ReferenceDescriptor { category: string; selector: ReferenceSelector }

export interface Point { x: number; z: number }
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

/** Centres (room metres) of the room's outer-wall openings of one kind. The single source for get_my_design and the resolver. */
export function openingCentres(room: RoomDocument, type: 'DOOR' | 'WINDOW'): Point[] {
  const walls = wallsOf([...room.floorPolygon]);
  return (room.openings ?? []).flatMap((opening) => {
    const wall = walls[opening.wallIndex];
    if (opening.type !== type || !wall) return [];
    const corners = openingFrameFootprint(wall, opening).corners;
    return [{ x: corners.reduce((n, c) => n + c[0], 0) / corners.length, z: corners.reduce((n, c) => n + c[1], 0) / corners.length }];
  });
}
export const doorCentres = (room: RoomDocument) => openingCentres(room, 'DOOR');
export const nearestDistance = (from: Point, points: readonly Point[]): number | null => (points.length ? Math.min(...points.map((p) => Math.hypot(p.x - from.x, p.z - from.z))) : null);
export const nearestDoorM = (item: Pick<PlacedItem, 'position'>, doors: readonly Point[]): number | null => {
  const d = nearestDistance({ x: item.position.x, z: item.position.z }, doors);
  return d === null ? null : round(d);
};

export interface ResolveContext {
  room: RoomDocument;
  items: readonly PlacedItem[];
  /** Catalogue category slug of an item (the value get_my_design shows as `category`). */
  categoryOf: (item: PlacedItem) => string | undefined;
  /** S1.3: the interaction context against the current design; absent = the context selectors answer CONTEXT_MISSING. */
  interaction?: InteractionView;
}

export interface CandidateView { itemId: string; atM: Point; nearestDoorM?: number }
export type ResolveFailure =
  | { error: 'ITEM_AMBIGUOUS'; reason: 'SEVERAL' | 'TOO_CLOSE'; category: string; selector: string; candidates: CandidateView[] }
  | { error: 'TARGET_NOT_FOUND'; category: string; selector: string; categories: string[] }
  | { error: 'SELECTOR_UNAVAILABLE'; category: string; selector: string; missing: 'DOOR' | 'WINDOW' | 'TV' }
  | { error: 'TOO_MANY_TARGETS' }
  | { error: 'REFERENCE_IS_TARGET' }
  /** S1.3: the design changed since the context was recorded (an item it names was deleted, or no longer stands where the last movement left it): ask. */
  | { error: 'CONTEXT_STALE'; selector: string; reason: 'ITEM_DELETED' | 'POSE_CHANGED'; itemId: string }
  /** S1.3: the selector needs context the request does not have (nothing selected, no applied movement): ask. */
  | { error: 'CONTEXT_MISSING'; selector: string; reason: 'NO_CONTEXT' | 'NOTHING_SELECTED' | 'NO_PREVIOUS_MOVEMENT' | 'NO_ANCHOR_OF_CATEGORY' }
  /** S1.3: an id the context names is not in this design (same version, so it is not staleness). */
  | { error: 'ITEM_NOT_FOUND'; selector: string; itemIds: string[] };
export type Resolved = { ok: true; itemIds: string[] } | ({ ok: false } & ResolveFailure);

function view(ctx: ResolveContext, item: PlacedItem): CandidateView {
  const door = nearestDoorM(item, doorCentres(ctx.room));
  return { itemId: item.id, atM: { x: round(item.position.x, 2), z: round(item.position.z, 2) }, ...(door !== null ? { nearestDoorM: door } : {}) };
}

/** The anchors a selector measures against, or the reason it cannot be measured in this room. */
function anchorsFor(ctx: ResolveContext, selector: TargetSelector | 'other', exclude: ReadonlySet<string>): { points: Point[] } | { missing: 'DOOR' | 'WINDOW' | 'TV' } {
  if (selector.endsWith('door')) { const points = doorCentres(ctx.room); return points.length ? { points } : { missing: 'DOOR' }; }
  if (selector.endsWith('window')) { const points = openingCentres(ctx.room, 'WINDOW'); return points.length ? { points } : { missing: 'WINDOW' }; }
  const tvs = (slug: string) => ctx.items.filter((i) => ctx.categoryOf(i) === slug && !exclude.has(i.id)).map((i) => ({ x: i.position.x, z: i.position.z }));
  const points = tvs('televizyon').length ? tvs('televizyon') : tvs('tv-unitesi');
  return points.length ? { points } : { missing: 'TV' };
}

/**
 * Resolve one descriptor to item ids. `exclude` = ids that must not be picked (a reference is never one of the items being moved).
 * Nearest/farthest compares the best against the runner-up: closer than AMBIGUITY_M means the room does not tell them apart.
 */
export function resolveDescriptor(ctx: ResolveContext, descriptor: { category: string; selector: TargetSelector | 'other' | ContextSelector }, exclude: ReadonlySet<string> = new Set(), within?: (item: PlacedItem) => boolean): Resolved {
  let category = descriptor.category.trim().toLowerCase();
  const { selector } = descriptor;
  // FIX-01 live run 2 (A7): "televizyon / tv" with no separate TV item in the room is the TV unit (the item people mean). A category alias, never a name lookup.
  if (category === 'tv' || category === 'televizyon') category = ctx.items.some((i) => ctx.categoryOf(i) === 'televizyon') ? 'televizyon' : 'tv-unitesi';
  if (isContextSelector(selector)) return resolveFromContext(ctx, category, selector);
  // `within` narrows the candidates (an item removal on one wall); the anchors (doors, windows, TV) are still measured over the whole room.
  const pool = ctx.items.filter((i) => ctx.categoryOf(i) === category && !exclude.has(i.id) && (!within || within(i)));
  if (!pool.length) return { ok: false, error: 'TARGET_NOT_FOUND', category, selector, categories: [...new Set(ctx.items.map((i) => ctx.categoryOf(i)).filter((c): c is string => !!c))].sort() };
  if (selector === 'all') return { ok: true, itemIds: pool.map((i) => i.id) };
  if (selector === 'only' || selector === 'other') {
    return pool.length === 1 ? { ok: true, itemIds: [pool[0]!.id] }
      : { ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category, selector, candidates: pool.map((i) => view(ctx, i)) };
  }
  // One candidate needs no measuring (nearest and farthest are the same item).
  if (pool.length === 1) return { ok: true, itemIds: [pool[0]!.id] };
  const anchors = anchorsFor(ctx, selector, new Set(pool.map((i) => i.id)));
  if ('missing' in anchors) return { ok: false, error: 'SELECTOR_UNAVAILABLE', category, selector, missing: anchors.missing };
  const ranked = pool.map((item) => ({ item, metric: nearestDistance({ x: item.position.x, z: item.position.z }, anchors.points)! }))
    .sort((a, b) => (selector.startsWith('nearest') ? a.metric - b.metric : b.metric - a.metric) || (a.item.id < b.item.id ? -1 : 1));
  if (Math.abs(ranked[0]!.metric - ranked[1]!.metric) < AMBIGUITY_M) {
    return { ok: false, error: 'ITEM_AMBIGUOUS', reason: 'TOO_CLOSE', category, selector, candidates: ranked.slice(0, 4).map((r) => view(ctx, r.item)) };
  }
  return { ok: true, itemIds: [ranked[0]!.item.id] };
}

/** The ids a context selector names, resolved against the current items: stale / missing / deleted are failures, never guesses. */
function contextIds(ctx: ResolveContext, selector: ContextSelector): { ids: string[] } | ({ ok: false } & ResolveFailure) {
  const inter = ctx.interaction;
  if (!inter) return { ok: false, error: 'CONTEXT_MISSING', selector, reason: 'NO_CONTEXT' };
  const ids = [...(selector === 'selected' ? inter.selected : selector === 'last_moved' ? inter.lastMoved : inter.lastReference)];
  if (!ids.length) return { ok: false, error: 'CONTEXT_MISSING', selector, reason: selector === 'selected' ? 'NOTHING_SELECTED' : 'NO_PREVIOUS_MOVEMENT' };
  // Only the last applied movement can be out of date; a selection of items that still exist is what the user sees now.
  if (selector !== 'selected' && inter.stale) return { ok: false, error: 'CONTEXT_STALE', selector, reason: inter.stale.reason, itemId: inter.stale.itemId };
  const present = new Set(ctx.items.map((i) => i.id));
  const missing = ids.filter((id) => !present.has(id));
  if (missing.length) {
    return inter.versionMatches ? { ok: false, error: 'ITEM_NOT_FOUND', selector, itemIds: missing }
      : { ok: false, error: 'CONTEXT_STALE', selector, reason: 'ITEM_DELETED', itemId: missing[0]! };
  }
  return { ids };
}

/** `selected` / `last_moved` / `last_reference`: the context ids that are items of `category`. */
function resolveFromContext(ctx: ResolveContext, category: string, selector: ContextSelector): Resolved {
  const named = contextIds(ctx, selector);
  if (!('ids' in named)) return named;
  const items = named.ids.map((id) => ctx.items.find((i) => i.id === id)!);
  const matching = items.filter((i) => ctx.categoryOf(i) === category);
  if (!matching.length) return { ok: false, error: 'TARGET_NOT_FOUND', category, selector, categories: [...new Set(items.map((i) => ctx.categoryOf(i)).filter((c): c is string => !!c))].sort() };
  return { ok: true, itemIds: matching.map((i) => i.id) };
}

/** A target `other`: the other item of the category than the last moved (else the selected) one. Exactly one other, else the assistant asks. */
function resolveOtherTarget(ctx: ResolveContext, descriptor: { category: string }): Resolved {
  const category = descriptor.category.trim().toLowerCase();
  const inter = ctx.interaction;
  if (!inter) return { ok: false, error: 'CONTEXT_MISSING', selector: 'other', reason: 'NO_CONTEXT' };
  const selector = inter.lastMoved.length ? 'last_moved' : 'selected';
  const named = contextIds(ctx, selector);
  if (!('ids' in named)) return named;
  const anchors = named.ids.map((id) => ctx.items.find((i) => i.id === id)!).filter((i) => ctx.categoryOf(i) === category);
  if (!anchors.length) return { ok: false, error: 'CONTEXT_MISSING', selector: 'other', reason: 'NO_ANCHOR_OF_CATEGORY' };
  return resolveDescriptor(ctx, { category, selector: 'other' }, new Set(anchors.map((i) => i.id)));
}

/**
 * S4.0 group cue, BOUND TO THE TARGET: `selector: 'all'` (or several ids of one category) means SEVERAL items only when the USER's own words put a
 * quantifier directly on that category's noun, inside ONE clause. The model's descriptor, note and any quantifier elsewhere never count.
 *  - The user text is folded (lower case, Turkish letters folded: "İKİSİNİ" = "ikisini") and cut into clauses at , ; . : ! ? and at the words
 *    and / but / then / while / also / ve / ama / sonra / fakat / ayrica; a cue is only searched in the clause that holds the category mention.
 *  - The category is located by its mention: TR head noun (last slug segment) matched by PREFIX so inflection works (berjerleri, kanepeyi), and EN
 *    aliases matched as WHOLE WORDS (plural s/es allowed) or phrases ("tv unit", "coffee table"): never "tablet", "doorbell", "bedroom", "chairman".
 *  - A mention that is only a REFERENCE (after near / next / beside / by / with / between / behind / from, or before yanina / onune / arkasina ...) is not
 *    the move object and binds no cue.
 *  - BEFORE the noun, directly adjacent (only "the", "of", "these", "those" may stand between): all, both, every, each, tüm, bütün, iki (her iki);
 *    two only directly in front ("the two armchairs", "both of the armchairs", "tüm berjerler").
 *  - AFTER the noun, directly adjacent: both, hepsi*, ikisi* ("berjerlerin ikisini de", "berjerlerin hepsini"); rejected when another category noun follows
 *    the cue ("the armchair both lamps").
 * "all the way" and "each other" are idioms. NOT cues: together / birlikte / hep, plural without a quantifier, a cue in another clause. Over-clarifying is
 * the documented price ("sandalyeyi sağa al, ikisini de" asks). No mention found in the user text: fail closed (ask).
 */
export const fold = (text: string) => text.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ö/g, 'o').normalize('NFD').replace(/[̀-ͯ]/g, '');
const CLAUSE_WORDS = new Set(['and', 'but', 'then', 'while', 'also', 've', 'ama', 'sonra', 'fakat', 'ayrica']);
/** Folded tokens of the text, grouped in clauses. */
function clausesOf(text: string): string[][] {
  const clauses: string[][] = [[]];
  for (const piece of fold(text).split(/([,;.:!?])/u)) {
    if (/^[,;.:!?]$/u.test(piece)) { clauses.push([]); continue; }
    for (const token of piece.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
      if (CLAUSE_WORDS.has(token)) clauses.push([]); else clauses[clauses.length - 1]!.push(token);
    }
  }
  return clauses.filter((c) => c.length);
}
/** EN nouns per category slug: whole words (plural s / es) or space-separated phrases. */
const EN_ALIASES: Readonly<Record<string, readonly string[]>> = {
  berjer: ['armchair', 'wingchair'], koltuk: ['armchair', 'sofa', 'couch'], kanepe: ['sofa', 'couch', 'settee'], puf: ['pouf', 'ottoman', 'footstool'], sehpa: ['coffee table', 'table'], 'yan-sehpa': ['side table'],
  'yemek-masasi': ['dining table', 'table'], 'calisma-masasi': ['desk'], sandalye: ['chair'], 'misafir-sandalyesi': ['chair'], tabure: ['stool'], yatak: ['bed'], komodin: ['nightstand', 'bedside table'],
  gardirop: ['wardrobe'], kitaplik: ['bookcase', 'bookshelf', 'shelf', 'shelves'], 'duvar-rafi': ['shelf', 'shelves'], 'tv-unitesi': ['tv unit', 'tv stand', 'tv'], dolap: ['cabinet', 'cupboard'],
  lambader: ['floor lamp', 'lamp'], 'masa-lambasi': ['table lamp', 'lamp'], hali: ['rug', 'carpet'], perde: ['curtain'], ayna: ['mirror'], tablo: ['painting', 'picture'], bitki: ['plant'], televizyon: ['tv', 'television'],
  buzdolabi: ['fridge', 'refrigerator'], petek: ['radiator'], kapi: ['door'], pencere: ['window'],
};
const BEFORE = new Set(['all', 'both', 'every', 'each', 'iki']);
const FILLERS = new Set(['the', 'of', 'these', 'those']);
const AFTER_SKIP = new Set(['de', 'da', 'of', 'them', 'the']);
const REF_BEFORE = new Set(['near', 'next', 'beside', 'by', 'with', 'between', 'behind', 'from', 'toward', 'towards', 'than', 'nearest']);
const REF_AFTER = new Set(['yanina', 'yaninda', 'yanindaki', 'onune', 'onunde', 'arkasina', 'arkasinda', 'karsisina', 'ustune', 'altina', 'arasina', 'yakinina', 'yakin']);
const stemOf = (word: string) => (word.length >= 5 ? word.slice(0, -1) : word);
export interface Mentions { tr: string | undefined; /** FIX-01 R3: the full folded head noun, for the Turkish plural check (the stem above is for inflection matching only). */ head: string | undefined; en: string[][] }
export const mentionsOf = (category: string): Mentions => {
  const head = fold(category.split('-').pop() ?? '');
  return { tr: head.length >= 3 ? stemOf(head) : undefined, head: head.length >= 3 ? head : undefined, en: (EN_ALIASES[category] ?? []).map((alias) => alias.split(' ')) };
};
const enWord = (token: string, word: string) => token === word || token === `${word}s` || token === `${word}es`;
/** Length of the mention that starts at tokens[i] (0 = none). */
export function mentionAt(tokens: readonly string[], i: number, m: Mentions): number {
  if (m.tr && tokens[i]!.startsWith(m.tr)) return 1;
  for (const phrase of [...m.en].sort((a, b) => b.length - a.length)) {
    if (phrase.every((word, k) => tokens[i + k] !== undefined && (k === phrase.length - 1 ? enWord(tokens[i + k]!, word) : tokens[i + k] === word))) return phrase.length;
  }
  return 0;
}
const isReference = (tokens: readonly string[], i: number, len: number) =>
  [1, 2, 3].some((back) => i - back >= 0 && REF_BEFORE.has(tokens[i - back]!)) || (tokens[i + len] !== undefined && REF_AFTER.has(tokens[i + len]!));
const isBeforeCue = (tokens: readonly string[], i: number) => {
  const t = tokens[i]!;
  if (t === 'all') return tokens[i + 1] !== 'the' || tokens[i + 2] !== 'way';
  if (t === 'each') return tokens[i + 1] !== 'other';
  return BEFORE.has(t) || t.startsWith('tum') || t.startsWith('butun');
};
const isAfterCue = (t: string) => t === 'both' || t.startsWith('hepsi') || t.startsWith('ikisi');
const otherCategoryFollows = (tokens: readonly string[], from: number, category: string): boolean => {
  let k = from;
  while (tokens[k] !== undefined && AFTER_SKIP.has(tokens[k]!)) k++;
  if (tokens[k] === undefined) return false;
  return Object.keys(CATEGORY_TREE).some((slug) => slug !== category && mentionAt(tokens, k, mentionsOf(slug)) > 0);
};
/** The occurrences of the category in the user text that are move OBJECTS (not references): clause tokens and start / length. */
function objectMentions(userRequest: string, category: string) {
  const m = mentionsOf(category.trim().toLowerCase());
  const found: { tokens: string[]; i: number; len: number }[] = [];
  for (const tokens of clausesOf(userRequest)) {
    for (let i = 0; i < tokens.length; i++) {
      const len = mentionAt(tokens, i, m);
      if (len && !isReference(tokens, i, len)) found.push({ tokens, i, len });
      if (len > 1) i += len - 1; // the words inside a phrase mention are not mentions of their own
    }
  }
  return found;
}
/** True when the user text names the category as a move object (an enumeration of different categories needs each one named; a reference does not count). */
export function mentionsCategory(userRequest: string | undefined, category: string): boolean {
  return Boolean(userRequest) && objectMentions(userRequest!, category).length > 0;
}
/**
 * FIX-01 R3: the Turkish plural on the category's own head noun is a group cue, in the EXPLICIT forms only: -ler / -leri / -lere / -lerle and the -lar
 * twins (folded text, so -ları = -lari). Never a prefix match, and never the ablative / genitive ("berjerlerden birini", "berjerlerin birini": one of them),
 * and not when a "one / only" word follows ("berjerleri sadece birini ..."). English plurals are not cues.
 */
const PLURAL_SUFFIXES = ['ler', 'leri', 'lere', 'lerle', 'lar', 'lari', 'lara', 'larla'];
const ONE_WORD = (token: string) => /^bir(?:i\w*)?$/.test(token) || token === 'sadece' || token === 'tek' || token.startsWith('yalniz');
const turkishPlural = (tokens: readonly string[], i: number, head: string | undefined) => {
  const token = tokens[i]!;
  if (head === undefined || !token.startsWith(head) || !PLURAL_SUFFIXES.includes(token.slice(head.length))) return false;
  return !tokens.slice(i + 1, i + 4).some(ONE_WORD);
};
/** The user's answer to "which one?" that picks several: ikisi*, hepsi*, tümü, both, all, them (no noun needed). */
// Never the partitive "one of the two / of all" ("ikisinden birini", "hepsinden birini", "one of them"): ablative/genitive forms and a following
// "one / only" word within 3 tokens do not pick all.
const PARTITIVE = /^(?:ikisi|hepsi|tumu)(?:nden|nin|ndan|nun)$/;
const answersAll = (text: string | undefined) => Boolean(text) && clausesOf(text!).some((tokens) => tokens.some((t, i) =>
  (t.startsWith('ikisi') || t.startsWith('hepsi') || t.startsWith('tumu') || t === 'both' || t === 'all' || t === 'them')
  && !PARTITIVE.test(t) && !(i > 0 && tokens[i - 1] === 'of') && !tokens.slice(i + 1, i + 4).some(ONE_WORD)));
/** "the other one too" ("diğerini de", "öbürünü de", "the other one as well"): the user adds the remaining item to the one the previous message was about (FIX-02, G5). */
const answersOtherToo = (text: string | undefined) => Boolean(text) && clausesOf(text!).some((tokens) => tokens.some((t, i) =>
  (/^(?:digeri|oburu)/.test(t) && tokens.slice(i + 1, i + 3).includes('de'))
  // English needs "other one(s)" (never "the other side too"); "too / also / as well" follows within three tokens.
  || (t === 'other' && (tokens[i + 1] === 'one' || tokens[i + 1] === 'ones') && tokens.slice(i + 2, i + 5).some((w, k, rest) => w === 'too' || w === 'also' || (w === 'as' && rest[k + 1] === 'well')))));
/** True when a group quantifier of the closed set is attached to the mention of `category`, in the same clause. */
export function groupCueFor(userRequest: string | undefined, category: string): boolean {
  if (!userRequest) return false;
  const slug = category.trim().toLowerCase();
  const head = mentionsOf(slug).head;
  return objectMentions(userRequest, slug).some(({ tokens, i, len }) => {
    if (len === 1 && turkishPlural(tokens, i, head)) return true;
    let k = i - 1;
    while (k >= 0 && FILLERS.has(tokens[k]!)) k--;
    if (k >= 0 && (isBeforeCue(tokens, k) || (tokens[k] === 'two' && k === i - 1))) return true;
    const after = tokens[i + len];
    return after !== undefined && isAfterCue(after) && !otherCategoryFollows(tokens, i + len + 1, slug);
  });
}

/** What the turn before this one left behind (FIX-01 R3): the user's previous message and the candidate ids of an ITEM_AMBIGUOUS it ended with. */
export interface PriorTurn { userRequest?: string; ambiguousIds?: string[]; /** The category of those candidates. */ ambiguousCategory?: string; /** The items the previous turn's propose_rearrange card moved (FIX-02: "the other one too" means the ones NOT in this list). */ movedIds?: string[] }
/** "The other one too": the previous message named this category and the current one adds the remaining item(s); never a group of all of them. */
export const otherTooIn = (userRequest: string | undefined, prior: PriorTurn | undefined, category: string): boolean =>
  Boolean(prior?.userRequest) && answersOtherToo(userRequest) && !mentionsCategory(userRequest, category) && mentionsCategory(prior!.userRequest, category);
/** A group cue in the current message, or (when the current one does not name the category itself, e.g. "ikisini de taşı") in the immediately previous one. */
export function groupCueIn(userRequest: string | undefined, prior: PriorTurn | undefined, category: string): boolean {
  if (groupCueFor(userRequest, category)) return true;
  // Only the answer to the assistant's own "which one?" borrows the previous message: the previous turn ended in an ITEM_AMBIGUOUS of THIS category,
  // the current message picks all of them ("ikisini de") and does not name the category itself.
  return Boolean(prior?.userRequest && prior.ambiguousIds && prior.ambiguousCategory === category && answersAll(userRequest)
    && !mentionsCategory(userRequest, category) && groupCueFor(prior.userRequest, category));
}

/**
 * S4.0 (moveItemIds without descriptors): several ids are a group only when the user's words say so. Ids of one category need a group cue bound to that
 * category; every category present (an enumeration) must be named in the user text. Otherwise ITEM_AMBIGUOUS with the candidates.
 */
export function idsGroupFailure(ctx: ResolveContext, ids: readonly string[], userRequest: string | undefined, prior?: PriorTurn): ResolveFailure | undefined {
  // FIX-01 R3: the ids are exactly (as a set) the candidates of the ITEM_AMBIGUOUS the assistant just asked about: they are the user's answer to it.
  // The current message must itself pick all of them (ikisini de, hepsi, both, ...) or carry a plural cue for that category.
  if (prior?.ambiguousIds && prior.ambiguousIds.length === ids.length && ids.every((id) => prior.ambiguousIds!.includes(id))
    && (answersAll(userRequest) || (prior.ambiguousCategory !== undefined && groupCueFor(userRequest, prior.ambiguousCategory)))) return undefined;
  const byCategory = new Map<string, string[]>();
  for (const id of ids) {
    const item = ctx.items.find((i) => i.id === id);
    const category = (item && ctx.categoryOf(item)) ?? '';
    byCategory.set(category, [...(byCategory.get(category) ?? []), id]);
  }
  for (const [category, members] of byCategory) {
    const ok = category !== '' && (members.length > 1 ? groupCueIn(userRequest, prior, category) : mentionsCategory(userRequest, category));
    if (!ok) return { error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category, selector: 'moveItemIds', candidates: members.map((id) => view(ctx, ctx.items.find((i) => i.id === id)!)) };
  }
  return undefined;
}

/**
 * All targets, deduplicated and bounded; the first failure wins (the assistant asks about that one).
 * `options.groupCue` (S4.0, opt-in): a descriptor `all` that resolves to MORE than one item is a group request only when the user's own words say
 * so (`hasGroupCue`); otherwise it is ITEM_AMBIGUOUS with the candidates and never a card. Without a user message the cue cannot be shown: ask.
 */
export function resolveTargets(ctx: ResolveContext, targets: readonly TargetDescriptor[], options: { groupCue?: { userRequest: string | undefined; prior?: PriorTurn } } = {}): Resolved {
  const ids: string[] = [];
  for (const target of targets) {
    const one = target.selector === 'other' ? resolveOtherTarget(ctx, target) : resolveDescriptor(ctx, target);
    if (!one.ok) return one;
    if (options.groupCue && target.selector === 'all' && one.itemIds.length > 1 && !groupCueIn(options.groupCue.userRequest, options.groupCue.prior, target.category)) {
      // FIX-02 (G5): "diğerini de / the other one too" = the item(s) the previous card did NOT move; exactly one must remain, else the ambiguity stands.
      if (otherTooIn(options.groupCue.userRequest, options.groupCue.prior, target.category)) {
        const moved = new Set(options.groupCue.prior?.movedIds ?? []);
        const remaining = moved.size ? one.itemIds.filter((id) => !moved.has(id)) : [];
        if (remaining.length === 1) { if (!ids.includes(remaining[0]!)) ids.push(remaining[0]!); continue; }
      }
      return { ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category: target.category.trim().toLowerCase(), selector: 'all', candidates: one.itemIds.map((id) => view(ctx, ctx.items.find((i) => i.id === id)!)) };
    }
    for (const id of one.itemIds) if (!ids.includes(id)) ids.push(id);
  }
  return ids.length > MOVE_ITEM_IDS_MAX ? { ok: false, error: 'TOO_MANY_TARGETS' } : { ok: true, itemIds: ids };
}

/** The reference item ("next to the other armchair"): exactly one item that is not itself moving. */
export function resolveReference(ctx: ResolveContext, reference: ReferenceDescriptor, moving: readonly string[]): Resolved {
  const exclude = new Set(moving);
  const found = resolveDescriptor(ctx, reference, exclude);
  if (!found.ok) return found;
  if (found.itemIds.length !== 1) return { ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category: reference.category, selector: reference.selector, candidates: found.itemIds.map((id) => view(ctx, ctx.items.find((i) => i.id === id)!)) };
  return exclude.has(found.itemIds[0]!) ? { ok: false, error: 'REFERENCE_IS_TARGET' } : found;
}
