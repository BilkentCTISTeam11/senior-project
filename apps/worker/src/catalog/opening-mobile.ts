/**
 * CV2-16g2a (docs/tasks/catalog/CV2-16g2a-windows.md rev 2, section 8.6): the mobile derivative of a PVC window or balcony door. A PVC window has two
 * 4 mm `Glass` panes with a `Spacer` frame between them; on a phone every transmissive primitive costs a render pass, and a home holds many windows, so
 * the mobile GLB carries ONE `Glass` primitive per glass material and no `Spacer` (it only exists to give the glazing its look in the primary).
 *
 * The glass NAMES stay (the mobile glass names equal the primary's), so `opening_mobile_glass_mismatch` still passes in `merged` mode
 * (`openingMobileGlassMismatch` in `@keyif/catalog-manifest/opening-sets`). The primary GLB is never touched; this works on a document read from it,
 * before the generic derivation (`buildMobileDerivative`: simplify within budget, WebP, dedup, prune, meshopt).
 */
import type { Document, Primitive } from '@gltf-transform/core';
import { joinPrimitives } from '@gltf-transform/functions';
import { MOBILE_BUDGET, isGlassMaterialName } from '@keyif/catalog-manifest';
import type { OpeningMobileGlassMode } from '@keyif/catalog-manifest/opening-sets';
import { buildMobileDerivative, readGlb } from '../glb.js';

/** Materials the `merged` mobile derivative drops (the spacer between the two panes). */
export const MOBILE_DROPPED_MATERIALS: readonly string[] = Object.freeze(['Spacer']);

export interface GlassMergeReport {
  /** Glass primitives before and after, over all meshes. */
  glassBefore: number;
  glassAfter: number;
  droppedPrimitives: number;
}

/**
 * Merges the primitives of each glass material (name starts with `Glass`) of every mesh into one primitive and removes the `Spacer` primitives.
 * Primitives of one name may hold distinct material objects of the same name: they are unified on the first one before joining. A pair that cannot
 * be joined (different vertex attributes) fails closed (`opening_mobile_glass_merge_failed`).
 */
export function mergeGlassPanes(doc: Document): GlassMergeReport {
  let glassBefore = 0;
  let glassAfter = 0;
  let droppedPrimitives = 0;
  const nameOf = (p: Primitive) => p.getMaterial()?.getName() ?? '';
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (MOBILE_DROPPED_MATERIALS.includes(nameOf(prim))) {
        mesh.removePrimitive(prim);
        prim.dispose();
        droppedPrimitives++;
      }
    }
    const byName = new Map<string, Primitive[]>();
    for (const prim of mesh.listPrimitives()) {
      const name = nameOf(prim);
      if (!isGlassMaterialName(name)) continue;
      glassBefore++;
      byName.set(name, [...(byName.get(name) ?? []), prim]);
    }
    for (const prims of byName.values()) {
      if (prims.length > 1) {
        const material = prims[0]!.getMaterial();
        for (const prim of prims) prim.setMaterial(material);
        let joined: Primitive;
        try {
          joined = joinPrimitives(prims);
        } catch {
          throw new Error('opening_mobile_glass_merge_failed');
        }
        for (const prim of prims) {
          mesh.removePrimitive(prim);
          prim.dispose();
        }
        mesh.addPrimitive(joined);
      }
      glassAfter++;
    }
  }
  return { glassBefore, glassAfter, droppedPrimitives };
}

/**
 * The mobile GLB of an opening primary. `identical` (g1a, g3a): the generic derivation only. `merged` (g2a): the glass panes merged and the spacer
 * dropped first.
 */
export async function buildOpeningMobileGlb(
  primary: Buffer,
  mode: OpeningMobileGlassMode,
): Promise<Buffer> {
  const doc = await readGlb(primary);
  if (mode === 'merged') mergeGlassPanes(doc);
  return (await buildMobileDerivative(doc, MOBILE_BUDGET, primary.length)).buffer;
}
