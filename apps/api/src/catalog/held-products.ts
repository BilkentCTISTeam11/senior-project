import { openingProductIds, surfaceProductIds } from '@keyif/scene-engine';
import { type SceneDocument, SceneDocumentSchema } from '@keyif/scene-schema';
import { demoVendorsBlocked, isHiddenDemoVendorSlug } from '../common/demo-vendors';
import { type PlaceableRow, placeable } from '../config-lines/template-visibility';
import type { PrismaService } from '../prisma/prisma.service';

/*
 * GENEL-25 (docs/tasks/GENEL-25-catalog-data.md): who may name or read a product that is not public. A design may keep what it holds, and
 * take back what its owner placed in it before. `DesignsService` (save, check) and `GET /products/batch` both ask here.
 */

type Db = Pick<PrismaService, '$queryRaw' | 'design'>;

/** Every product id a scene refers to: placed items, finishes (zones included), doors and windows. */
export const sceneProductIds = (scene: SceneDocument): string[] => [
  ...new Set([...scene.items.map((i) => i.productId), ...surfaceProductIds(scene), ...openingProductIds(scene)]),
];

/** Whether anybody may place it: the editor's `available` (`ProductsService.toEditorProduct`), and `placeable` alone for a template product. */
export const offered = (p: PlaceableRow & { isTestListing: boolean; vendor: { slug: string; isTest: boolean } }): boolean =>
  placeable(p) &&
  (Boolean(p.configTemplate) || (!p.isTestListing && !p.vendor.isTest && !(demoVendorsBlocked() && isHiddenDemoVendorSlug(p.vendor.slug))));

/**
 * Which of `ids` this account placed in a live design of its own (in `designId`, when given) at some time. The proof is the PLACE event that
 * only a save which passed the rules writes (`DesignsService.commitPrepared`); no route takes one from a client and nothing prunes them.
 * It does not know default ceiling spots, matched items and items that came with a copied design: those log no event.
 */
export async function placedInOwnDesigns(db: Pick<Db, '$queryRaw'>, userId: string, ids: readonly string[], designId?: string): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.$queryRaw<{ product_id: string }[]>`
    SELECT DISTINCT e.product_id FROM interaction_events e
      JOIN designs d ON d.id = e.metadata->>'designId' AND d.user_id = ${userId} AND d.deleted_at IS NULL
     WHERE e.product_id = ANY(${[...ids]}::text[]) AND e.type = 'PLACE' AND e.user_id = ${userId}
       AND (${designId ?? null}::text IS NULL OR d.id = ${designId ?? null})`;
  return new Set(rows.map((r) => r.product_id));
}

/** Which of `ids` the account's live designs hold now or, by its own placement, held before. */
export async function heldInOwnDesigns(db: Db, userId: string, ids: readonly string[]): Promise<Set<string>> {
  const held = await placedInOwnDesigns(db, userId, ids);
  const open = ids.filter((id) => !held.has(id));
  if (open.length === 0) return held;
  // Every `productId` of a scene only narrows the designs; a design counts by the references of its parsed scene.
  let rows = await db.$queryRaw<{ id: string; ids: string[] }[]>`
    SELECT * FROM (
      SELECT d.id, ARRAY(SELECT DISTINCT v #>> '{}' FROM jsonb_path_query(d.scene, '$.**.productId') v WHERE v #>> '{}' = ANY(${open}::text[])) AS ids
        FROM designs d WHERE d.user_id = ${userId} AND d.deleted_at IS NULL OFFSET 0
    ) own WHERE cardinality(own.ids) > 0`;
  // Most designs of an account share their products, so a few scenes answer for all of them.
  while (rows.length > 0) {
    const expected = new Set(held);
    const read = rows.filter((row) => {
      const adds = row.ids.some((id) => !expected.has(id));
      if (adds) for (const id of row.ids) expected.add(id);
      return adds;
    });
    if (read.length === 0) break;
    for (const { scene } of await db.design.findMany({ where: { id: { in: read.map((r) => r.id) } }, select: { scene: true } })) {
      const parsed = SceneDocumentSchema.safeParse(scene);
      if (parsed.success) for (const id of sceneProductIds(parsed.data)) held.add(id);
    }
    rows = rows.filter((row) => !read.includes(row));
  }
  return new Set(ids.filter((id) => held.has(id)));
}
