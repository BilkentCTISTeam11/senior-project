import type { AnchorType } from '@keyif/scene-schema';
import { destinationInconsistency, makeDestinationSchema, type SpatialDestination } from '@keyif/scene-engine';
import { z } from 'zod';
import { providerSchema } from '../../provider-schema';
import { AMOUNT_GUIDANCE } from '../intent-vocabulary';
import { RELATION_CONVENTIONS, RELATION_VOCABULARY, UNTRUSTED_CLAUSE, twoBlockMessage } from './common';
import type { intentPromptOf } from '../authoritative-intent';

const wall = z.number().int().min(0).max(63);
export const PlaceAlias = z.string().regex(/^a[0-9]{1,3}$/);
export const ItemRef = z.string().regex(/^[ae][0-9]{1,3}$/);
export const OpeningAlias = z.string().regex(/^o[0-9]{1,2}$/);
export const ZoneId = z.string().regex(/^z-[a-z0-9]{1,12}$/);

const Target = z.discriminatedUnion('type', [
  z.object({ type: z.literal('wall'), wallIndex: wall }).strict(),
  z.object({ type: z.literal('item'), itemId: ItemRef }).strict(),
  z.object({ type: z.literal('zone'), zoneId: ZoneId }).strict(),
  z.object({ type: z.literal('opening'), openingId: OpeningAlias }).strict(),
]);
const Destination = makeDestinationSchema(ItemRef);
const MAX_DESTINATIONS = 4;

/** The alias-typed mirror of the AI-03 `Relation`; the AI-03 schema stays the authority after translation. */
export const RelationA5 = z.object({
  item: PlaceAlias,
  against: z.object({ wallIndex: wall }).strict().optional(),
  centeredOn: Target.optional(),
  facing: ItemRef.optional(),
  beside: z.object({ itemId: ItemRef, side: z.enum(['left', 'right']), gapM: z.number().min(0).max(2).optional() }).strict().optional(),
  under: z.array(ItemRef).min(1).max(12).optional(),
  onWindow: OpeningAlias.optional(),
  above: ItemRef.optional(),
  onSurface: ItemRef.optional(),
  zone: ZoneId.optional(),
  destination: z.array(Destination).min(1).max(MAX_DESTINATIONS).optional(),
}).strict();
export type RelationAlias = z.infer<typeof RelationA5>;

export const RelationsOutput = z.object({ relations: z.array(RelationA5).min(1).max(64) }).strict();
export const RepairOutput = z.object({ relations: z.array(RelationA5).max(12) }).strict();
// The provider allows only ten optional properties across each schema. Use required nullable
// slots for the optional destination fields on the wire, and normalize them before tolerant parsing.
const NULLABLE_SLOTS = ['referenceId', 'direction', 'frame', 'amount', 'distanceM'] as const;
const ProviderDestination = z.union(Destination.options.map((option) => {
  const shape = option.shape as Record<string, z.ZodType>;
  const slots = NULLABLE_SLOTS.filter((key) => shape[key] instanceof z.ZodOptional);
  return slots.length === 0 ? option
    : option.extend(Object.fromEntries(slots.map((key) => [key, (shape[key] as z.ZodOptional<z.ZodType>).unwrap().nullable()])) as never);
}));
const ProviderRelation = RelationA5.extend({
  destination: z.array(ProviderDestination).min(1).max(MAX_DESTINATIONS).nullable(),
});
export const relationsProvider = providerSchema(RelationsOutput.extend({ relations: z.array(ProviderRelation).min(1).max(64) }));
export const repairProvider = providerSchema(RepairOutput.extend({ relations: z.array(ProviderRelation).max(12) }));

const destinationRefs = (destination: SpatialDestination): string[] =>
  destination.kind === 'between' ? [destination.referenceId, destination.otherReferenceId]
    : destination.referenceId === undefined ? [] : [destination.referenceId];

export interface RelationAliasSets {
  /** `a` aliases (items to place). */
  items: ReadonlySet<string>;
  /** `a` and `e` aliases that may be referenced. */
  refs: ReadonlySet<string>;
  openings: ReadonlySet<string>;
  /** Wall windows supplied to the model. Other openings cannot be centring targets. */
  windowAliases?: ReadonlySet<string>;
  zones: ReadonlySet<string>;
  wallCount: number;
}

/** Every reference must be an alias the server supplied (the strict check; the tolerant parser applies the same rules field by field). */
export function checkRelationAliases(r: RelationAlias, sets: RelationAliasSets): void {
  const refs: string[] = [r.facing, r.above, r.onSurface, r.beside?.itemId, ...(r.under ?? []), ...(r.destination ?? []).flatMap(destinationRefs), r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined]
    .filter((v): v is string => v !== undefined);
  if (!sets.items.has(r.item)) throw new Error('unknown item alias');
  for (const ref of refs) if (!sets.refs.has(ref)) throw new Error('unknown reference alias');
  if (r.onWindow !== undefined && !sets.openings.has(r.onWindow)) throw new Error('unknown opening alias');
  if (r.centeredOn?.type === 'opening' && !sets.windowAliases?.has(r.centeredOn.openingId)) throw new Error('unknown opening alias');
  const zones = [r.zone, r.centeredOn?.type === 'zone' ? r.centeredOn.zoneId : undefined].filter((v): v is string => v !== undefined);
  for (const z of zones) if (!sets.zones.has(z)) throw new Error('unknown zone');
  const walls = [r.against?.wallIndex, r.centeredOn?.type === 'wall' ? r.centeredOn.wallIndex : undefined].filter((v): v is number => v !== undefined);
  for (const w of walls) if (w >= sets.wallCount) throw new Error('unknown wall');
}

/**
 * Why a relation, or one field of it, was discarded by the tolerant parser (AI-07 E6b). A second object for the same item is no
 * longer dropped (the former `DUPLICATE`): it is merged, and only a field that cannot merge is trimmed as `MERGE_CONFLICT`.
 * S1.2: `FALLBACK_OVERRIDE` is set by the server, not the parser: the compatibility fallback replaced a positional hint the model gave.
 */
export const DROP_CODES = ['SHAPE', 'UNKNOWN_ITEM', 'UNKNOWN_REF', 'UNKNOWN_WALL', 'UNKNOWN_ZONE', 'UNKNOWN_OPENING',
  'CONFLICT', 'SELF_REF', 'ANCHOR_MISMATCH', 'OVER_LIMIT', 'MERGE_CONFLICT', 'FALLBACK_OVERRIDE'] as const;
export type DropCode = (typeof DROP_CODES)[number];

export interface RelationsParse {
  /** At most one per `a` alias, with only server-supplied references; the translated set passes the AI-03 refinements. */
  relations: RelationAlias[];
  /** Relations discarded whole; `item` is null when the element had no known item alias. */
  dropped: { item: string | null; code: DropCode }[];
  /** Relations kept with one or more fields removed (one entry per removal). */
  trimmed: { item: string; fields: string[]; code: DropCode }[];
  /** Aliases of `sets.items` that no element of the answer named. */
  forgotten: string[];
  /** Dropped elements without a usable `item`. */
  nullItemDrops: number;
  /** Kept relations the model sent as a bare `{ item }`: usable by rule, but no model intent (a regression could hide here). */
  bare: number;
  /**
   * AI-17b (rev 2 item 7): relations a chunked request returned for an item of another chunk (`TolerantSets.foreign`). Discarded and
   * counted here only: not in `dropped`, not in `nullItemDrops`, never against the usability share. Absent when unchunked.
   */
  foreign?: number;
  /** Structural repairs only; never stores the malformed string or model prose. */
  repaired?: { item: string; source: string; fields: string[] }[];
}

export interface TolerantSets extends RelationAliasSets {
  /** `a` alias to the item's `allowedAnchors`. */
  anchors: ReadonlyMap<string, readonly AnchorType[]>;
  /** `a` aliases of curtains (`CURTAIN_CATEGORIES`): the only items that may use `onWindow`. */
  curtains: ReadonlySet<string>;
  /** AI-17b: `a` aliases another chunk places; a relation for one of them is discarded and counted as `foreign`. */
  foreign?: ReadonlySet<string>;
}

type Draft = Record<string, unknown> & { item: string };
export const RELATION_KEYS = Object.keys(RelationA5.shape).filter((k) => k !== 'item') as (keyof RelationAlias & string)[];

/** Keep valid clauses even when another clause in the same destination array is malformed. */
function parseDestinations(value: unknown, item: string, refs: ReadonlySet<string>, trimmed: RelationsParse['trimmed']): SpatialDestination[] {
  const codes = new Set<DropCode>();
  const kept: SpatialDestination[] = [];
  if (!Array.isArray(value) || value.length === 0) codes.add('SHAPE');
  else {
    if (value.length > MAX_DESTINATIONS) codes.add('OVER_LIMIT');
    for (const clause of value.slice(0, MAX_DESTINATIONS)) {
      // The wire format carries null for every unused optional slot; absent and null mean the same.
      const input: unknown = clause && typeof clause === 'object' && !Array.isArray(clause)
        ? Object.fromEntries(Object.entries(clause).filter(([, v]) => v !== null)) : clause;
      const parsed = Destination.safeParse(input);
      if (!parsed.success) { codes.add('SHAPE'); continue; }
      // S1.2: cross-field rules (distance xor amount, frame vs direction, toward/away need a reference) reject the clause, never repair it.
      if (destinationInconsistency(parsed.data)) { codes.add('SHAPE'); continue; }
      const targets = destinationRefs(parsed.data);
      if (targets.some((ref) => !refs.has(ref))) { codes.add('UNKNOWN_REF'); continue; }
      if (targets.includes(item)) { codes.add('SELF_REF'); continue; }
      kept.push(parsed.data);
    }
  }
  for (const code of codes) trimmed.push({ item, fields: ['destination'], code });
  return kept;
}

/** Recover only a complete, unambiguous quoted field list after a valid scalar prefix. No eval or prose parsing. */
function embeddedFields(raw: Record<string, unknown>, sets: TolerantSets): { raw: Record<string, unknown>; repairs: { source: string; fields: string[] }[] } {
  const next = { ...raw }, repairs: { source: string; fields: string[] }[] = [];
  const proposals = new Map<string, { source: string; prefix: string; fields: Record<string, unknown> }>();
  for (const source of ['zone', 'facing', 'above', 'onSurface', 'onWindow'] as const) {
    const value = raw[source];
    if (typeof value !== 'string' || value.length > 1000) continue;
    const match = /^([a-z0-9-]+)['"]\s*,\s*(?=['"][a-zA-Z]+['"]\s*:)/.exec(value);
    if (!match) continue;
    const prefix = match[1]!;
    const known = source === 'zone' ? sets.zones.has(prefix) : source === 'onWindow' ? sets.openings.has(prefix) : sets.refs.has(prefix);
    if (!known || !RelationA5.shape[source].safeParse(prefix).success) continue;
    let tail = value.slice(match[0].length);
    // The observed provider defect also omits the last scalar's closing quote.
    if (/['"][a-zA-Z]+['"]\s*:\s*(['"])[aeo][0-9]{1,3}$/.test(tail)) tail += /['"][a-zA-Z]+['"]\s*:\s*(['"])[aeo][0-9]{1,3}$/.exec(tail)![1];
    // Small JSON vocabulary only; escaped strings and arbitrary text are intentionally not repaired.
    if (/\\/.test(tail)) continue;
    const normal = tail.replace(/'([a-zA-Z0-9_-]+)'/g, (_, v: string) => JSON.stringify(v));
    try {
      const fields = JSON.parse(`{${normal}}`) as Record<string, unknown>;
      const keys = [...normal.matchAll(/"([a-zA-Z]+)"\s*:/g)].map(m => m[1]);
      if (new Set(keys).size !== keys.length || Object.keys(fields).some(k => !RELATION_KEYS.includes(k as never) || k === source)) continue;
      proposals.set(source, { source, prefix, fields });
    } catch { /* ambiguous fragments retain the old drop behaviour */ }
  }
  const counts = new Map<string, number>();
  for (const p of proposals.values()) for (const key of Object.keys(p.fields)) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const p of proposals.values()) {
    if (Object.keys(p.fields).some(k => counts.get(k)! > 1)) continue;
    next[p.source] = p.prefix;
    const fields: string[] = [];
    for (const [key, value] of Object.entries(p.fields)) {
      // Never overwrite even an invalid nonempty explicit field. Normal validation below owns references/anchors/conflicts.
      if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') continue;
      next[key] = value;
      fields.push(key);
    }
    repairs.push({ source: p.source, fields });
  }
  return { raw: next, repairs };
}

/**
 * The tolerant parser's "too little left" failure (AI-07 E10c). The message stays `'relations unusable'` (a fixed parser message);
 * `codes` says what the parser discarded, from a closed vocabulary only: `trim:<field>:<DropCode>` (a field outside
 * `RELATION_KEYS`, i.e. a key the model invented, reads as `?`), `drop:<DropCode>` and `forgotten`. De-duplicated, each group
 * sorted, `trim:*` first: they are the most diagnostic, and `parseFailureIssues` caps the list, so its `+N` tail drops
 * `drop:*`/`forgotten` before any trim. Never an alias, a value or model text, so `parseFailureIssues` may log it.
 */
export class RelationsUnusableError extends Error {
  readonly codes: readonly string[];
  constructor(parsed: Pick<RelationsParse, 'dropped' | 'trimmed' | 'forgotten'>) {
    super('relations unusable');
    this.name = 'RelationsUnusableError';
    const keys = new Set<string>(RELATION_KEYS);
    const sorted = (codes: string[]) => [...new Set(codes)].sort();
    this.codes = [
      ...sorted(parsed.trimmed.flatMap((t) => t.fields.map((f) => `trim:${keys.has(f) ? f : '?'}:${t.code}`))),
      ...sorted(parsed.dropped.map((d) => `drop:${d.code}`)),
      ...(parsed.forgotten.length > 0 ? ['forgotten'] : []),
    ];
  }
}

/**
 * The usability share of the A5 relations answer (AI-07 E10c). With one or two items to place a single stripped relation already
 * fails the 50 % floor and the retry only repeats it (c04), so small sets accept whatever survives (as the repair parser does):
 * a bare or missing item is placed by the server's default. Only a malformed container still throws.
 */
export function a5MinUsableShare(itemCount: number): number {
  return itemCount <= 2 ? 0 : 0.5;
}

/**
 * RD-4 (env `AI_ROOM_COMPLETENESS=on`): the strict parse, and when only its usability floor failed (`RelationsUnusableError`) the
 * lenient parse of the same answer, kept instead of a paid retry when the main seating piece (`seatAlias`; without one, any item)
 * kept a relation with model content. Any other failure, or a seatless answer, rethrows the strict error (the retry as before).
 */
export function parseWithSalvage(
  json: unknown, strict: (json: unknown) => RelationsParse, lenient: (json: unknown) => RelationsParse, seatAlias: string | undefined,
): { parsed: RelationsParse; salvaged: boolean } {
  try { return { parsed: strict(json), salvaged: false }; } catch (error) {
    if (!(error instanceof RelationsUnusableError)) throw error;
    const parsed = lenient(json);
    const seat = seatAlias ? parsed.relations.find((r) => r.item === seatAlias) : parsed.relations.find((r) => Object.keys(r).length > 1);
    if (!seat || Object.keys(seat).length <= 1) throw error;
    return { parsed, salvaged: true };
  }
}

/** RD-4 (env AI_ROOM_COMPLETENESS=on): items the model left out get deterministic default relations, so a third usable is enough. */
export const a5MinUsableShareTolerant = (itemCount: number): number => (itemCount <= 2 ? 0 : 0.34);

/**
 * The usability count of a returned parse, as the parser's step 7 counts it: relations that kept a model field, plus the ones the
 * model sent bare on purpose (`bare`; a relation stripped to `{ item }` is neither). Lets the pipeline report an answer that only
 * the small-set rule accepted (AI-07 E10c `belowFloor`).
 */
export function usableRelations(parsed: Pick<RelationsParse, 'relations' | 'bare'>): number {
  return parsed.relations.filter((r) => Object.keys(r).length > 1).length + parsed.bare;
}
/** One positional operator per relation (AI-03); on a conflict the first of this order is kept. */
const POSITIONAL = ['onWindow', 'above', 'onSurface', 'under', 'beside'] as const;
/** Structural equality of parsed field values (plain JSON data only), independent of object key order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // Arrays of aliases (`under`) are sets: the same targets in another order are the same relation.
  if (Array.isArray(a) && Array.isArray(b) && a.every((v) => typeof v === 'string') && b.every((v) => typeof v === 'string')) {
    return a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
const Container = z.object({ relations: z.array(z.unknown()) }).strict();

/**
 * `parse` of the relations and repair calls (AI-07 E6b). One bad relation costs that relation or one field of it, not the
 * answer: unknown items are dropped, several objects for one item are merged (step 5b), unknown references, walls, zones and openings, operators the item's anchors
 * cannot use and conflicting operators are removed field by field, so the translated set always passes `LayoutRelationsSchema`.
 * Throws (the stage's one retry) only when the container is malformed or fewer than `minUsableShare` of the items keep a usable
 * relation: one that still carries model content, or that the model itself sent as a bare `{ item }` (a deliberate default).
 */
export function relationsParserTolerant(sets: TolerantSets, opts: { minUsableShare: number; max: number }) {
  return (json: unknown): RelationsParse => {
    const elements = Container.parse(json).relations;
    const out: RelationsParse = { relations: [], dropped: [], trimmed: [], forgotten: [], nullItemDrops: 0, bare: 0 };
    const kept: { draft: Draft; sentContent: boolean }[] = [];
    const named = new Set<string>();
    const trim = (draft: Draft, fields: string[], code: DropCode) => {
      for (const f of fields) delete draft[f];
      if (fields.length > 0) out.trimmed.push({ item: draft.item, fields, code });
    };
    const drop = (item: string | null, code: DropCode) => out.dropped.push({ item, code });
    /**
     * 5b. Several objects for one item (the prompt asks for one; models sometimes split it, e.g. `{item, zone}` + `{item, facing}`).
     * Each later object, already cleaned on its own by steps 1-5, is merged into the item's first relation field by field, in answer
     * order. A field the merged relation lacks is added; the same value again merges silently (no log entry). The earlier value
     * wins for that FIELD only, and the later field alone is trimmed as `MERGE_CONFLICT`, when the merged relation already holds
     * the field with another value, or when adding it would break an AI-03 refinement of `LayoutRelationsSchema`: a second
     * positional operator (`POSITIONAL`), or `against` and a wall `centeredOn` naming different walls. Self references are
     * already removed per object (the item is the same). Every other field of the later object still merges.
     */
    const mergeInto = (into: Draft, from: Draft) => {
      const conflicts: string[] = [];
      for (const key of RELATION_KEYS) {
        const value = from[key];
        if (value === undefined) continue;
        if (into[key] !== undefined) { if (!sameValue(into[key], value)) conflicts.push(key); continue; }
        if ((POSITIONAL as readonly string[]).includes(key) && POSITIONAL.some((p) => into[p] !== undefined)) { conflicts.push(key); continue; }
        const against = (key === 'against' ? value : into.against) as RelationAlias['against'];
        const centred = (key === 'centeredOn' ? value : into.centeredOn) as RelationAlias['centeredOn'];
        if (against && centred?.type === 'wall' && against.wallIndex !== centred.wallIndex) { conflicts.push(key); continue; }
        (into as Record<string, unknown>)[key] = value;
      }
      if (conflicts.length > 0) out.trimmed.push({ item: into.item, fields: conflicts, code: 'MERGE_CONFLICT' });
    };

    let foreign = 0;
    for (const el of elements) {
      let raw = el !== null && typeof el === 'object' && !Array.isArray(el) ? (el as Record<string, unknown>) : null;
      if (sets.foreign && typeof raw?.item === 'string' && sets.foreign.has(raw.item)) { foreign += 1; continue; }
      const item = typeof raw?.item === 'string' && sets.items.has(raw.item) ? raw.item : null;
      if (item) named.add(item);
      // 1. Shape: keep every field that parses on its own when the item itself is known.
      let draft: Draft;
      if (raw && item) {
        const repair = embeddedFields(raw, sets);
        raw = repair.raw;
        if (repair.repairs.length) (out.repaired ??= []).push(...repair.repairs.map(r => ({ item, ...r })));
      }
      const destination = raw?.destination;
      const fields = raw && Object.hasOwn(raw, 'destination') ? { ...raw } : raw;
      if (fields && fields !== raw) delete fields.destination;
      const whole = RelationA5.safeParse(fields ?? el);
      if (whole.success) {
        if (!item) { drop(null, 'UNKNOWN_ITEM'); continue; }
        draft = { ...whole.data };
      } else {
        if (!item || !raw) { drop(null, typeof raw?.item === 'string' ? 'UNKNOWN_ITEM' : 'SHAPE'); continue; }
        draft = { item };
        const bad: string[] = [];
        for (const [key, value] of Object.entries(fields ?? {})) {
          if (key === 'item') continue;
          const field = (RELATION_KEYS as string[]).includes(key) ? RelationA5.pick({ [key]: true } as never).safeParse({ [key]: value }) : null;
          if (field?.success && (field.data as Record<string, unknown>)[key] !== undefined) draft[key] = (field.data as Record<string, unknown>)[key];
          else bad.push(key);
        }
        if (bad.length > 0) out.trimmed.push({ item, fields: bad, code: 'SHAPE' });
      }
      if (destination !== undefined && destination !== null) {
        const clauses = parseDestinations(destination, item, sets.refs, out.trimmed);
        if (clauses.length > 0) draft.destination = clauses;
      }
      const sentContent = (destination !== undefined && destination !== null) || Object.keys(fields ?? {}).some((k) => k !== 'item');
      // 2. Another object for an item already seen is checked on its own (steps 3-5) and then merged into the first (step 5b).
      const prior = kept.find((k) => k.draft.item === item);
      const r = draft as RelationAlias;

      // 3. References, field by field.
      const unknownRefs: string[] = [];
      for (const key of ['facing', 'above', 'onSurface'] as const) if (r[key] !== undefined && !sets.refs.has(r[key])) unknownRefs.push(key);
      if (r.beside && !sets.refs.has(r.beside.itemId)) unknownRefs.push('beside');
      if (r.centeredOn?.type === 'item' && !sets.refs.has(r.centeredOn.itemId)) unknownRefs.push('centeredOn');
      trim(draft, unknownRefs, 'UNKNOWN_REF');
      if (r.under) {
        const known = r.under.filter((ref) => sets.refs.has(ref));
        if (known.length !== r.under.length) {
          if (known.length > 0) { draft.under = known; out.trimmed.push({ item, fields: ['under'], code: 'UNKNOWN_REF' }); } else trim(draft, ['under'], 'UNKNOWN_REF');
        }
      }
      trim(draft, [
        ...(r.against && r.against.wallIndex >= sets.wallCount ? ['against'] : []),
        ...(r.centeredOn?.type === 'wall' && r.centeredOn.wallIndex >= sets.wallCount ? ['centeredOn'] : []),
      ], 'UNKNOWN_WALL');
      trim(draft, [
        ...(r.zone !== undefined && !sets.zones.has(r.zone) ? ['zone'] : []),
        ...(r.centeredOn?.type === 'zone' && !sets.zones.has(r.centeredOn.zoneId) ? ['centeredOn'] : []),
      ], 'UNKNOWN_ZONE');
      trim(draft, [
        ...(r.onWindow !== undefined && !sets.openings.has(r.onWindow) ? ['onWindow'] : []),
        ...(r.centeredOn?.type === 'opening' && !sets.windowAliases?.has(r.centeredOn.openingId) ? ['centeredOn'] : []),
      ], 'UNKNOWN_OPENING');

      // 4. Operator / anchor compatibility before the conflict rule, so a non-curtain with onWindow + above keeps its above.
      const anchors = sets.anchors.get(item) ?? [];
      trim(draft, [
        ...(r.onWindow !== undefined && !sets.curtains.has(item) ? ['onWindow'] : []),
        ...(r.above !== undefined && !anchors.includes('CEILING') ? ['above'] : []),
        ...(r.onSurface !== undefined && !anchors.includes('SURFACE') ? ['onSurface'] : []),
      ], 'ANCHOR_MISMATCH');

      // 5. The AI-03 refinements: no self reference, one positional operator, one wall.
      const self: string[] = [];
      for (const key of ['facing', 'above', 'onSurface'] as const) if (r[key] === item) self.push(key);
      if (r.beside?.itemId === item) self.push('beside');
      if (r.centeredOn?.type === 'item' && r.centeredOn.itemId === item) self.push('centeredOn');
      trim(draft, self, 'SELF_REF');
      if (r.under?.includes(item)) {
        const rest = r.under.filter((ref) => ref !== item);
        if (rest.length > 0) { draft.under = rest; out.trimmed.push({ item, fields: ['under'], code: 'SELF_REF' }); } else trim(draft, ['under'], 'SELF_REF');
      }
      const positional = POSITIONAL.filter((key) => r[key] !== undefined);
      trim(draft, positional.slice(1), 'CONFLICT');
      trim(draft, r.against && r.centeredOn?.type === 'wall' && r.against.wallIndex !== r.centeredOn.wallIndex ? ['centeredOn'] : [], 'CONFLICT');
      // Usability (step 7) follows the merged relation: an item stays model-sent if either object was, but a later object whose content
      // was all trimmed must not turn a usable earlier object into an unusable one (it only counts when it added a field).
      if (prior) { const before = Object.keys(prior.draft).length; mergeInto(prior.draft, draft); if (Object.keys(prior.draft).length > before) prior.sentContent ||= sentContent; continue; }
      kept.push({ draft, sentContent });
    }

    // 6. More than the schema allows: the excess is dropped instead of failing the answer.
    for (const extra of kept.splice(opts.max)) drop(extra.draft.item, 'OVER_LIMIT');

    // 7. Usability: a relation that lost every model field only counts when the model sent it bare on purpose. Items the model did
    // not name count against the share too (they carry no model intent), so an answer naming 2 of 6 items uses the retry.
    const usable = kept.filter((k) => Object.keys(k.draft).length > 1 || !k.sentContent).length;
    out.forgotten = [...sets.items].filter((a) => !named.has(a));
    if (sets.items.size > 0 && usable < Math.ceil(sets.items.size * opts.minUsableShare)) throw new RelationsUnusableError(out);
    out.relations = kept.map((k) => k.draft as RelationAlias);
    if (out.repaired) for (const repair of out.repaired) {
      const final = out.relations.find(r => r.item === repair.item);
      repair.fields = repair.fields.filter(f => final && final[f as keyof RelationAlias] !== undefined);
    }
    out.nullItemDrops = out.dropped.filter((d) => d.item === null).length;
    out.bare = kept.filter((k) => !k.sentContent).length;
    if (sets.foreign) out.foreign = foreign;
    return out;
  };
}

const SHARED = [RELATION_VOCABULARY, RELATION_CONVENTIONS].join('\n');
const DESTINATION_LINE = `For an explicit movement request, use "destination" as a list of clauses: "closer" or "farther" change the distance to "referenceId" from today, with "amount" ("slight" for very little, "little" for a bit, "default", "significant" for much; null when the user gave no degree); "near" requests proximity; "distance" sets the gap in "distanceM" to "referenceId"; "displacement" moves from today by either "distanceM" (the user gave a number) or "amount" (a vague degree, "distanceM" null), with "direction": "toward" or "away" (needs "referenceId"), "left", "right", "forward" or "backward" (the user\'s own view, "frame" "view"), or "north", "south", "east" or "west" (plan compass, "frame" "world"); "referenceId", "frame" and unused slots are null otherwise; "between" names "referenceId" and "otherReferenceId". Each clause has a "kind" and uses only supplied item aliases. Use a null destination when none is requested. When using a typed destination, omit guessed "zone" or zone "centeredOn" hints. ${AMOUNT_GUIDANCE} A number with a unit ("10 cm", "1,5 m", "20 santim") ALWAYS needs a clause with "distanceM" in metres (cm / 100, decimal comma = point); never answer a numeric movement without one. "between A and B" / "A ile B arasına" is one "between" clause with both fixed aliases named in the request.`;

const SEATING_LINE = 'Seating and the TV unit always face each other: give the sofa (and armchairs) "facing" the TV unit and the TV unit "facing" the sofa. Choose the TV wall first and put the TV unit "against" it; leave the sofa in front of it, facing it, without "against" (a zone is fine): the server keeps the sofa and the TV about 2 m apart (1.5-3.5 m). Give the sofa "against" a wall only when that wall is in the TV wall\'s "opposite" list about 3-5 m away. Never put the TV unit on a wall beside the sofa or across another area (dining, kitchen).';

export const relationsPrefix = [
  'You turn a design intent into spatial relations between items of a room. You never compute positions: the server places every item from your relations.',
  'Return ONE JSON object {"relations":[...]} with exactly ONE relation object for every item in "items".',
  SHARED,
  DESTINATION_LINE,
  'Rules: "items" lists the things to place (aliases a1, a2, ...); "fixed" lists furniture that already stands in the room (aliases e1, e2, ...) and stays where it is; arrange around it. Openings are o1, o2, ...; zones are z-...; walls are integer indices.',
  'Compass: north = top of the plan (-z), south = bottom (+z), east = right (+x), west = left (-x); each wall carries its compass side, its endpoints fromM/toM [x, z] and "opposite": the walls it faces across the room with their distance in m. Zones are rectangles [x, z]; z-centre is the middle of the room.',
  SEATING_LINE,
  'Living and dining are separate areas: give the dining table and the sofa/TV pair zones that do not overlap (never the dining table in z-centre when the sofa or the TV unit is in a zone that overlaps z-centre; use opposite sides of the room), and never leave the dining table between the sofa and the TV unit. When the brief puts the living area near or along a named wall, put the TV unit (or the sofa) "against" that wall.',
  'Rugs go under the seating group; ceiling fixtures use above; lamps and small objects use onSurface on furniture that can carry them. Items not listed in "items" are placed by the server.',
  UNTRUSTED_CLAUSE,
].join('\n');

export const repairPrefix = [
  'You fix a room layout. Some items could not be placed; you receive why. Return ONE JSON object {"relations":[...]} containing a replacement relation ONLY for the items you change.',
  SHARED,
  DESTINATION_LINE,
  'Preserve the explicit destination of each item you repair.',
  'Change only the relations of the failing items or of the items that block them. Prefer another wall, another side (beside), a different facing, or dropping centeredOn. Do not invent items; use only the aliases you were given.',
  UNTRUSTED_CLAUSE,
].join('\n');

export interface RelationItemRow {
  alias: string; slot: string; category: string; anchor: string; allowedAnchors: readonly string[]; sizeM: readonly number[];
  /** AI-31 D3 (env `AI_RELATIONS_CONTEXT` only): a moved item's current pose; absent keeps the row byte-identical. */
  now?: { centreM: readonly number[]; wall?: number; faces: string };
}

/**
 * AI-17b (rev 2): the fixed rule of a chunked relations request, in the trusted block (the cached prefix stays the same for chunked
 * and unchunked requests). `others` are the items of the other chunks.
 */
export const PART_RULE = '"part.others" are placed by another request at the same time: you may name their aliases in facing, beside, under, onSurface, above, centeredOn or destination, but never return a relation whose item is one of them. Return exactly one relation for every item in "items".';

export interface RelationOtherRow { alias: string; category: string; anchor: string; sizeM: readonly number[] }

export const AUTHORITATIVE_INTENT_LINE = 'For targeted moves, the server-owned requirements are listed in authoritativeIntent. Do not replace, reinterpret or drop a required predicate, keep or unresolved user constraint. Your additional relation fields are placement suggestions. The server verifies requirements independently.';

export function relationsMessage(input: {
  style: readonly string[]; room: unknown; zones: unknown; fixed: unknown[]; items: RelationItemRow[]; brief: string;
  authoritativeIntent?: ReturnType<typeof intentPromptOf>;
  /** AI-17b: set for a chunked request only; absent keeps the unchunked request byte-identical. */
  part?: { others: RelationOtherRow[] };
}) {
  return twoBlockMessage(
    {
      task: 'arrange', style: input.style, room: input.room, zones: input.zones, fixed: input.fixed, items: input.items,
      ...(input.part ? { part: { rule: PART_RULE, others: input.part.others } } : {}),
    },
    { brief: input.brief, ...(input.authoritativeIntent ? { authoritativeIntent: input.authoritativeIntent } : {}) },
  );
}

export interface RepairLine {
  alias: string; category: string; sizeM: readonly number[]; reason: string; issueCodes: string[];
  blockers: { code: string; with: string }[]; relation: unknown;
}

export function repairMessage(input: { lines: RepairLine[]; related: unknown[]; authoritativeIntent?: ReturnType<typeof intentPromptOf> }) {
  return twoBlockMessage({ task: 'repair', failing: input.lines, related: input.related },
    input.authoritativeIntent ? { authoritativeIntent: input.authoritativeIntent } : {});
}

/**
 * AI-29 1c (flag `AI_SEATING_GROUPS`): once the server has committed a seating group (seats, coffee table, rug, TV unit and TV as
 * fixed poses), A5 only places the remaining items. The unconditional "seating and the TV always face each other" line is then
 * replaced by an intent-conditional one. The flag-off prefix above and its pinned spec are unchanged.
 */
export const SEATING_LINE_BY_INTENT = {
  tv: 'The seating group and the TV unit are already placed by the server and listed under "fixed": the seats face the TV unit. Place the remaining items around them; keep the sight line between the seats and the TV unit free, never put a tall item between them and never move or re-aim the fixed seating.',
  conversation: 'The seating group (seats, coffee table, rug) is already placed by the server as a conversation group and listed under "fixed": the seats face the coffee table and each other, the TV only has to stay visible from the main seat. Place the remaining items around it; keep the paths to the seats and the coffee table free and never re-aim the fixed seating at the TV.',
} as const;
/**
 * AI-31 D3 (env `AI_RELATIONS_CONTEXT`): the one line that explains `now` on a moved item's row. Appended to the prefix only with the
 * flag; without it the prefix (and its hash pin) is unchanged.
 */
export const CURRENT_POSE_LINE = 'Moved items carry "now": where the item stands today (centreM [x, z], wall = the wall its back is against, faces = the compass side its front looks at). It is context, not a constraint: keep what already works (the same wall, still facing the same item) and change what the brief or the room needs. Only an item listed under "fixed" is a constraint.';
export function relationsPrefixFor(intent?: 'tv' | 'conversation', opts: { currentPose?: boolean } = {}): string {
  const prefix = intent ? relationsPrefix.replace(SEATING_LINE, SEATING_LINE_BY_INTENT[intent]) : relationsPrefix;
  // The line goes before the closing untrusted-data clause, which stays the last line of the prefix.
  return opts.currentPose ? `${prefix.slice(0, prefix.length - UNTRUSTED_CLAUSE.length)}${CURRENT_POSE_LINE}\n${UNTRUSTED_CLAUSE}` : prefix;
}
