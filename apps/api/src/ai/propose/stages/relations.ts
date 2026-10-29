import { z } from 'zod';
import { providerSchema } from '../../provider-schema';
import { RELATION_CONVENTIONS, RELATION_VOCABULARY, UNTRUSTED_CLAUSE, twoBlockMessage } from './common';

const wall = z.number().int().min(0).max(63);
export const PlaceAlias = z.string().regex(/^a[0-9]{1,3}$/);
export const ItemRef = z.string().regex(/^[ae][0-9]{1,3}$/);
export const OpeningAlias = z.string().regex(/^o[0-9]{1,2}$/);
export const ZoneId = z.string().regex(/^z-[a-z0-9]{1,12}$/);

const Target = z.discriminatedUnion('type', [
  z.object({ type: z.literal('wall'), wallIndex: wall }).strict(),
  z.object({ type: z.literal('item'), itemId: ItemRef }).strict(),
  z.object({ type: z.literal('zone'), zoneId: ZoneId }).strict(),
]);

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
}).strict();
export type RelationAlias = z.infer<typeof RelationA5>;

export const RelationsOutput = z.object({ relations: z.array(RelationA5).min(1).max(64) }).strict();
export const RepairOutput = z.object({ relations: z.array(RelationA5).max(12) }).strict();
export const relationsProvider = providerSchema(RelationsOutput);
export const repairProvider = providerSchema(RepairOutput);

export interface RelationAliasSets {
  /** `a` aliases (items to place). */
  items: ReadonlySet<string>;
  /** `a` and `e` aliases that may be referenced. */
  refs: ReadonlySet<string>;
  openings: ReadonlySet<string>;
  zones: ReadonlySet<string>;
  wallCount: number;
}

/** Every reference must be an alias the server supplied; any other string is an invalid output (the retry budget, not a repair). */
export function checkRelationAliases(r: RelationAlias, sets: RelationAliasSets): void {
  const refs: string[] = [r.facing, r.above, r.onSurface, r.beside?.itemId, ...(r.under ?? []), r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined]
    .filter((v): v is string => v !== undefined);
  if (!sets.items.has(r.item)) throw new Error('unknown item alias');
  for (const ref of refs) if (!sets.refs.has(ref)) throw new Error('unknown reference alias');
  if (r.onWindow !== undefined && !sets.openings.has(r.onWindow)) throw new Error('unknown opening alias');
  const zones = [r.zone, r.centeredOn?.type === 'zone' ? r.centeredOn.zoneId : undefined].filter((v): v is string => v !== undefined);
  for (const z of zones) if (!sets.zones.has(z)) throw new Error('unknown zone');
  const walls = [r.against?.wallIndex, r.centeredOn?.type === 'wall' ? r.centeredOn.wallIndex : undefined].filter((v): v is number => v !== undefined);
  for (const w of walls) if (w >= sets.wallCount) throw new Error('unknown wall');
}

/** `parse` of the relations call: one relation per requested item at most; the server fills in the ones the model forgot. */
export function relationsParser(sets: RelationAliasSets, schema: typeof RelationsOutput | typeof RepairOutput = RelationsOutput) {
  return (json: unknown): RelationAlias[] => {
    const out = schema.parse(json);
    const seen = new Set<string>();
    for (const r of out.relations) {
      checkRelationAliases(r, sets);
      if (seen.has(r.item)) throw new Error('duplicate relation');
      seen.add(r.item);
    }
    return out.relations;
  };
}

const SHARED = [RELATION_VOCABULARY, RELATION_CONVENTIONS].join('\n');

export const relationsPrefix = [
  'You turn a design intent into spatial relations between items of a room. You never compute positions: the server places every item from your relations.',
  'Return ONE JSON object {"relations":[...]} with exactly ONE relation object for every item in "items".',
  SHARED,
  'Rules: "items" lists the things to place (aliases a1, a2, ...); "fixed" lists furniture that already stands in the room (aliases e1, e2, ...) and stays where it is; arrange around it. Openings are o1, o2, ...; zones are z-...; walls are integer indices.',
  'Rugs go under the seating group; curtains use onWindow on a window; ceiling fixtures use above; lamps and small objects use onSurface on furniture that can carry them.',
  UNTRUSTED_CLAUSE,
].join('\n');

export const repairPrefix = [
  'You fix a room layout. Some items could not be placed; you receive why. Return ONE JSON object {"relations":[...]} containing a replacement relation ONLY for the items you change.',
  SHARED,
  'Change only the relations of the failing items or of the items that block them. Prefer another wall, another side (beside), a different facing, or dropping centeredOn. Do not invent items; use only the aliases you were given.',
  UNTRUSTED_CLAUSE,
].join('\n');

export interface RelationItemRow {
  alias: string; slot: string; category: string; anchor: string; allowedAnchors: readonly string[]; sizeM: readonly number[];
}

export function relationsMessage(input: { style: readonly string[]; room: unknown; zones: unknown; fixed: unknown[]; items: RelationItemRow[]; brief: string }) {
  return twoBlockMessage(
    { task: 'arrange', style: input.style, room: input.room, zones: input.zones, fixed: input.fixed, items: input.items },
    { brief: input.brief },
  );
}

export interface RepairLine {
  alias: string; category: string; sizeM: readonly number[]; reason: string; issueCodes: string[];
  blockers: { code: string; with: string }[]; relation: unknown;
}

export function repairMessage(input: { lines: RepairLine[]; related: unknown[] }) {
  return twoBlockMessage({ task: 'repair', failing: input.lines, related: input.related }, {});
}
