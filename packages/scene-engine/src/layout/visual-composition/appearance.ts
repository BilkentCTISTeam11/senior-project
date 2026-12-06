import { hashOf } from '../graph/hash';

/** Caller-resolved catalogue tags of one placed item. They are vendor or curator claims, never observed properties. */
export interface AppearanceTags {
  readonly materials?: readonly string[];
  readonly colours?: readonly string[];
  readonly styleTags?: readonly string[];
  readonly source: 'catalogue-tag';
}
/** Keyed by placed item id (not product id), so the item-size guard has nothing to flag. */
export type AppearanceInput = ReadonlyMap<string, AppearanceTags>;
export type AppearanceField = 'materials' | 'colours' | 'styleTags';
export const APPEARANCE_FIELDS: readonly AppearanceField[] = Object.freeze(['materials', 'colours', 'styleTags']);

/**
 * Typed future-extension contract. Nothing produces or consumes it in visual-v1: a later version may fill it from measured
 * model or image analysis. It is exported so callers and fixtures can agree on the shape in advance.
 */
export interface AppearanceObservationV2 {
  readonly itemId: string;
  readonly version: 'appearance-v2';
  readonly colour?: { readonly srgbHex: string; readonly method: 'measured'; readonly coverage: number };
  readonly finish?: { readonly kind: 'matte' | 'satin' | 'gloss' | 'metallic' | 'unknown'; readonly method: 'measured' };
  readonly texture?: { readonly scale: 'fine' | 'medium' | 'coarse' | 'unknown'; readonly method: 'measured' };
  readonly lightingContext?: { readonly colourTempK?: number; readonly illuminanceLux?: number; readonly method: 'measured' | 'caller_supplied' };
  readonly provenance: { readonly source: string; readonly toolVersion: string; readonly measuredAt?: string };
}

const norm = (values: readonly string[] | undefined): string[] =>
  [...new Set((values ?? []).map((value) => value.normalize('NFC').trim().toLowerCase()).filter((value) => value.length > 0))].sort();

export interface ItemAppearance { readonly itemId: string; readonly materials: readonly string[]; readonly colours: readonly string[]; readonly styleTags: readonly string[] }

/** Normalised (NFC, lowercase, sorted, deduplicated) tags of the given items; items with no tag at all are omitted. */
export function appearanceOf(itemIds: readonly string[], input: AppearanceInput | undefined): ItemAppearance[] {
  if (!input) return [];
  return [...itemIds].sort().flatMap((itemId) => {
    const tags = input.get(itemId);
    if (!tags) return [];
    const row = { itemId, materials: norm(tags.materials), colours: norm(tags.colours), styleTags: norm(tags.styleTags) };
    return row.materials.length + row.colours.length + row.styleTags.length > 0 ? [row] : [];
  });
}

export function appearanceHash(itemIds: readonly string[], input: AppearanceInput | undefined): string {
  return hashOf(appearanceOf(itemIds, input));
}

export interface AppearanceAvailability {
  readonly itemCount: number;
  readonly withAny: number;
  readonly byField: Readonly<Record<AppearanceField, number>>;
  readonly itemIdsWithTags: readonly string[];
  /** Tag values that two or more items list verbatim. Listing an overlap is not a compatibility judgement. */
  readonly sharedTags: Readonly<Record<AppearanceField, readonly string[]>>;
}

export function appearanceAvailability(itemIds: readonly string[], input: AppearanceInput | undefined): AppearanceAvailability {
  const rows = appearanceOf(itemIds, input);
  const shared = (field: AppearanceField): string[] => {
    const counts = new Map<string, number>();
    for (const row of rows) for (const value of row[field]) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].filter(([, n]) => n > 1).map(([value]) => value).sort();
  };
  return {
    itemCount: itemIds.length, withAny: rows.length,
    byField: { materials: rows.filter((r) => r.materials.length).length, colours: rows.filter((r) => r.colours.length).length, styleTags: rows.filter((r) => r.styleTags.length).length },
    itemIdsWithTags: rows.map((r) => r.itemId),
    sharedTags: { materials: shared('materials'), colours: shared('colours'), styleTags: shared('styleTags') },
  };
}
