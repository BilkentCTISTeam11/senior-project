/**
 * CV2-16g2a (docs/tasks/catalog/CV2-16g2a-windows.md rev 2, section 8.6): the mobile derivative of a PVC window or balcony door. A PVC window has two
 * 4 mm `Glass` panes with a `Spacer` frame between them; on a phone every transmissive primitive costs a render pass, and a home holds many windows, so
 * the mobile GLB carries ONE `Glass` primitive per glass material and no `Spacer` (it only exists to give the glazing its look in the primary).
 *
 * The glass NAMES stay (the mobile glass names equal the primary's), so `opening_mobile_glass_mismatch` still passes in `merged` mode
 * (`openingMobileGlassMismatch` in `@keyif/catalog-manifest/opening-sets`). The primary GLB is never touched; this works on a document read from it,
 * before the generic derivation (`buildMobileDerivative`: simplify within budget, WebP, dedup, prune, meshopt).
 */
import type {
  Document,
  ExtensionProperty,
  Material,
  Primitive,
  Property,
} from '@gltf-transform/core';
import { joinPrimitives } from '@gltf-transform/functions';
import { MOBILE_BUDGET, isGlassMaterialName } from '@keyif/catalog-manifest';
import {
  isMobileDroppedMaterial,
  type OpeningMobileGlassMode,
} from '@keyif/catalog-manifest/opening-sets';
import { buildMobileDerivative, readGlb } from '../glb.js';

export interface GlassMergeReport {
  /** Glass primitives before and after, over all meshes. */
  glassBefore: number;
  glassAfter: number;
  droppedPrimitives: number;
}

const SKIPPED_GETTERS = new Set(['getName', 'getExtras', 'getGraph', 'getParent', 'getDefaults']);
/**
 * Every parameter of a glTF-Transform property (a material or one of its extension properties) as plain data: its zero-argument getters (factors,
 * flags, ior, attenuation ...). A texture is described by its image size and type, never by identity, so two materials loaded separately compare equal
 * when they carry the same maps.
 */
function paramsOf(prop: Property): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (
    let proto = Object.getPrototypeOf(prop) as object | null;
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto)
  ) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (!key.startsWith('get') || SKIPPED_GETTERS.has(key) || seen.has(key)) continue;
      seen.add(key);
      const fn = (prop as unknown as Record<string, unknown>)[key];
      if (typeof fn !== 'function' || fn.length !== 0) continue;
      const value: unknown = fn.call(prop);
      if (value === null || ['number', 'string', 'boolean'].includes(typeof value))
        out[key] = value;
      else if (ArrayBuffer.isView(value) || Array.isArray(value))
        out[key] = Array.from(value as ArrayLike<number>);
      else if (typeof (value as { getImage?: unknown }).getImage === 'function') {
        const tex = value as { getImage(): Uint8Array | null; getMimeType(): string };
        out[key] = `texture:${tex.getMimeType()}:${tex.getImage()?.byteLength ?? 0}`;
      }
    }
  }
  return out;
}
/** A material's parameters including every extension (transmission, ior, volume ...). */
function materialParams(material: Material): string {
  const extensions = (material.listExtensions() as ExtensionProperty[])
    .map((ext) => [ext.extensionName, paramsOf(ext)] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify({ material: paramsOf(material), extensions });
}

/**
 * Merges the primitives of each glass material (name starts with `Glass`) into one primitive and removes the `Spacer` primitives (`Spacer`,
 * `Spacer.001`, ...). Fails closed with a coded error rather than guessing:
 *  - `opening_mobile_glass_split`: the panes of one glass material sit in different meshes (so different nodes), which cannot be joined;
 *  - `opening_mobile_glass_merge_failed`: two distinct material objects of the same glass name differ in any parameter (base colour, transmission, ior,
 *    volume, attenuation ...), or the primitives have incompatible vertex attributes.
 * Distinct but identical material objects are unified on the first one, so its extensions (transmission) survive.
 *
 * `perNode` (CV2-16g1b, spec section 4.4): a GLB with separate nodes (`Body`, `Slide_*`) may hold one glass material in several meshes (the sürme's fixed and
 * moving panes). Nothing is joined across meshes (a moving part must stay its own node); each mesh merges its own panes, so `opening_mobile_glass_split` is
 * not raised.
 */
export function mergeGlassPanes(
  doc: Document,
  options: { perNode?: boolean } = {},
): GlassMergeReport {
  let droppedPrimitives = 0;
  const nameOf = (p: Primitive) => p.getMaterial()?.getName() ?? '';
  const meshes = doc.getRoot().listMeshes();
  for (const mesh of meshes)
    for (const prim of mesh.listPrimitives())
      if (isMobileDroppedMaterial(nameOf(prim))) {
        mesh.removePrimitive(prim);
        prim.dispose();
        droppedPrimitives++;
      }
  const byName = new Map<string, { mesh: (typeof meshes)[number]; prims: Primitive[] }[]>();
  let glassBefore = 0;
  for (const mesh of meshes)
    for (const prim of mesh.listPrimitives()) {
      const name = nameOf(prim);
      if (!isGlassMaterialName(name)) continue;
      glassBefore++;
      const groups = byName.get(name) ?? [];
      const group = groups.find((g) => g.mesh === mesh);
      if (group) group.prims.push(prim);
      else groups.push({ mesh, prims: [prim] });
      byName.set(name, groups);
    }
  let glassAfter = 0;
  for (const groups of byName.values()) {
    if (groups.length > 1 && !options.perNode) throw new Error('opening_mobile_glass_split');
    for (const { mesh, prims } of groups) {
      if (prims.length > 1) {
        const materials = new Set(prims.map((p) => p.getMaterial()!));
        const first = prims[0]!.getMaterial()!;
        for (const material of materials)
          if (material !== first && materialParams(material) !== materialParams(first))
            throw new Error('opening_mobile_glass_merge_failed');
        for (const prim of prims) prim.setMaterial(first);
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
 * dropped first. `perNode` (g1b): merged per mesh, never across the `Body` / `Slide_*` nodes; the nodes, their names and hierarchy are never touched.
 */
export async function buildOpeningMobileGlb(
  primary: Buffer,
  mode: OpeningMobileGlassMode,
  options: { perNode?: boolean } = {},
): Promise<Buffer> {
  const doc = await readGlb(primary);
  if (mode === 'merged') mergeGlassPanes(doc, { perNode: options.perNode === true });
  // `merged` keeps material identities: `dedup` would otherwise merge distinct materials with identical factors (white Frame, Sash, Panel, Hinge) into
  // one and drop their names, which the merged glass rule (`openingMobileGlassMismatch`) reads as a lost material.
  return (
    await buildMobileDerivative(doc, MOBILE_BUDGET, primary.length, undefined, {
      keepMaterials: mode === 'merged',
    })
  ).buffer;
}
