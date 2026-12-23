/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): off-platform products in a scene. The item carries its kind and size; where the
 * designer's row is loaded, the row's values win. One place for: their engine dims, the save rules (BLOCK) and the re-stamping of the block.
 */
import {
  externalProductUuid,
  isExternalProductId,
  type AnchorType,
  type ExternalItemKind,
  type PlacedItem,
  type PlacedItemExternal,
  type SceneDocument,
} from '@keyif/scene-schema';
import type { GeometricSize } from './geometricSize';
import { productDimsOf } from './productDims';
import type { PlacementIssue, ProductDims } from './validation';

/** The kind only picks the overlap rules, which work on category slugs (`productKind`). */
export const EXTERNAL_KIND_CATEGORY: Readonly<Record<ExternalItemKind, string | undefined>> = {
  GENERAL: undefined,
  RUG: 'hali',
  TABLE: 'masa',
  CHAIR: 'sandalye',
};

/** What the engine needs of an `external_products` row. */
export interface ExternalProductFacts extends GeometricSize {
  kind: ExternalItemKind;
  anchor: AnchorType;
  name?: string;
}

/** Name and price of a row, keyed by the `external:` id (`summarizeCost`'s `external` option). */
export interface PricedExternalProduct {
  name: string;
  price: number | null;
}

type ExternalCarrier = Pick<PlacedItem, 'productId'> & Partial<Pick<PlacedItem, 'external' | 'anchor'>>;

export const isExternalItem = (item: Pick<PlacedItem, 'productId'>): boolean => isExternalProductId(item.productId);

function dimsOf(productId: string, facts: GeometricSize & { kind: ExternalItemKind; name?: string }, anchors: readonly AnchorType[]): ProductDims {
  return productDimsOf({
    id: productId,
    width: facts.width,
    depth: facts.depth,
    height: facts.height,
    anchorType: anchors[0] ?? 'FLOOR',
    allowedAnchors: [...anchors],
    ...(facts.name !== undefined ? { name: facts.name } : {}),
    categorySlug: EXTERNAL_KIND_CATEGORY[facts.kind],
    fixtureType: 'NONE',
  });
}

/** Where a product without a row may be: where its items are (its own anchor is not known any more); a rug, table or chair on the floor. */
function anchorsOf(kind: ExternalItemKind, items: readonly ExternalCarrier[]): AnchorType[] {
  if (kind !== 'GENERAL') return ['FLOOR'];
  const used = (['FLOOR', 'WALL', 'CEILING'] as const).filter((a) => items.some((i) => i.anchor === a));
  return used.length ? used : ['FLOOR'];
}

/** The dims of one off-platform item from its own block; undefined for any other item and without a block. */
export function externalItemDims(item: ExternalCarrier): ProductDims | undefined {
  if (!item.external || !isExternalItem(item)) return undefined;
  return dimsOf(item.productId, item.external, anchorsOf(item.external.kind, [item]));
}

/**
 * The catalogue with the off-platform products of `items` added, for every reader that looks a product up by id: from `rows` where the
 * designer's row is known, else from the items' blocks. The given map is never changed, and is returned as is without such items.
 */
export function withExternalDims<D extends GeometricSize>(
  dims: ReadonlyMap<string, D>,
  items: readonly ExternalCarrier[],
  rows?: ReadonlyMap<string, ExternalProductFacts>,
): Map<string, D> {
  const byId = new Map<string, ExternalCarrier[]>();
  for (const item of items)
    if (isExternalItem(item)) byId.set(item.productId, [...(byId.get(item.productId) ?? []), item]);
  if (!byId.size) return dims as Map<string, D>;
  const out = new Map(dims);
  for (const [id, own] of byId) {
    const row = rows?.get(id);
    const block = own.find((i) => i.external)?.external;
    if (row) out.set(id, dimsOf(id, row, [row.anchor]) as unknown as D);
    else if (block) out.set(id, dimsOf(id, block, anchorsOf(block.kind, own)) as unknown as D);
  }
  return out;
}

const EXCLUSIVE = ['variantId', 'config', 'params', 'runId', 'slot', 'runOffset', 'compositionId', 'host', 'shelf', 'fold', 'parentItemId'] as const;

/**
 * The save rules of an off-platform item, one BLOCK per item: the `external:` id and the block go together, none of the fields that belong to
 * a catalogue product, asset version 1, and an anchor its kind allows. Not schema errors: a stored design must stay readable.
 */
export function externalItemIssues(scene: Pick<SceneDocument, 'items'>): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  for (const item of scene.items) {
    const external = isExternalItem(item);
    if (!external && item.external === undefined) continue;
    const clashes: string[] = [];
    if (!external) clashes.push('external+product');
    else {
      if (externalProductUuid(item.productId) === null) clashes.push('id');
      if (!item.external) clashes.push('block-missing');
      for (const key of EXCLUSIVE) if (item[key] !== undefined && item[key] !== null) clashes.push(`external+${key}`);
      if (item.assetVersion !== 1) clashes.push('assetVersion');
      if (item.anchor === 'SURFACE' || (item.external && item.external.kind !== 'GENERAL' && item.anchor !== 'FLOOR')) clashes.push('anchor');
    }
    if (clashes.length)
      issues.push({
        code: 'EXTERNAL_ITEM_INVALID',
        severity: 'BLOCK',
        itemIds: [item.id],
        message: 'An off-platform product cannot be placed like this.',
        details: { clashes: clashes.join(',') },
      });
  }
  return issues;
}

const sameBlock = (a: PlacedItemExternal | undefined, b: PlacedItemExternal | undefined) =>
  a === b || (!!a && !!b && a.kind === b.kind && a.width === b.width && a.depth === b.depth && a.height === b.height);

/**
 * The block a save stores: from the row, else the one already stored for that product (also for a copy of the item); what the client sent
 * is never used. The same scene object when nothing changes.
 */
export function stampExternalItems(scene: SceneDocument, stored: Pick<SceneDocument, 'items'>, rows: ReadonlyMap<string, ExternalProductFacts>): SceneDocument {
  let changed = false;
  const items = scene.items.map((item) => {
    if (!isExternalItem(item)) return item;
    const row = rows.get(item.productId);
    const block = row
      ? { kind: row.kind, width: row.width, depth: row.depth, height: row.height }
      : stored.items.find((i) => i.productId === item.productId && i.external)?.external;
    if (sameBlock(block, item.external)) return item;
    changed = true;
    const { external: _external, ...rest } = item;
    return block ? { ...rest, external: { ...block } } : rest;
  });
  return changed ? { ...scene, items } : scene;
}
