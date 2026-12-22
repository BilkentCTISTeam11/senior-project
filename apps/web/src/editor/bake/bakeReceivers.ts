import type { Material, Mesh, MeshStandardMaterial, Object3D } from 'three';
import { fixtureGlowBase } from '../three/fixtureEmission';
import { isGlassName } from '../three/glassMaterial';
import { SELECTION_EMISSIVE_HEX } from '../render/renderMaterials';
import { capturedIdOf, placedItemIdOf, renderTagOf, restOpacityOf } from '../render/renderTags';

/**
 * S7-05 (Architect B1): Shared lightmap receiver collector used by BOTH `bakeSession.ts` (on
 * `buildRenderScene`'s cloned `dayBuilt.scene`) and `applyBakedLightmaps.ts` (on the live R3F
 * `scene`). Mirrors `buildRenderScene.ts`'s subtree pruning and glass/glow/shade exclusions so
 * both scenes always produce byte-identical ordered `shell:*` and `item:*` key lists.
 */

interface Flags {
  isLight?: boolean;
  isCamera?: boolean;
  isLine?: boolean;
  isLineSegments2?: boolean;
  isPoints?: boolean;
  isSprite?: boolean;
  isMesh?: boolean;
}

function materialsOf(obj: Object3D): Material[] {
  const m = (obj as Mesh).material;
  if (!m) return [];
  return Array.isArray(m) ? m : [m];
}

export function isEmissiveGlowMesh(mesh: Mesh): boolean {
  if (mesh.name === 'Glow' || mesh.userData.ledDiffuser === true || mesh.userData.ledStrip === true) return true;
  const mats = materialsOf(mesh);
  return mats.some((m) => {
    const std = m as MeshStandardMaterial | undefined;
    // S7-07a review finding 5: classify by the unscaled glow (the baked camera multiplies fixture glow while active).
    const base = fixtureGlowBase(std);
    if (std?.userData?.luminairePart === 'emitter' && base !== undefined) return base > 0;
    const intensity = base ?? std?.emissiveIntensity;
    if (!std || typeof intensity !== 'number' || intensity <= 0.01) return false;
    // Reviewer fix #3: editor selection highlight is a UI cue stripped by buildRenderScene, never real light.
    if (std.emissive && std.emissive.getHex() === SELECTION_EMISSIVE_HEX && !std.emissiveMap) return false;
    return Boolean(std.emissive && (std.emissive.r + std.emissive.g + std.emissive.b > 0.01 || std.emissiveMap));
  });
}

export function isTransmissiveMesh(mesh: Mesh): boolean {
  if (mesh.userData.renderShade === true) return true;
  const mats = materialsOf(mesh);
  return mats.some((m) => {
    // Opaque opal cups receive the light of other fixtures even while switched off.
    if (m.userData?.renderShade === true) return true;
    if (m.userData?.luminairePart !== 'emitter' && (isGlassName(mesh.name) || isGlassName(m.name))) return true;
    const phys = m as Material & { transmission?: number };
    if ((phys.transmission ?? 0) > 0.05) return true;
    // Reviewer fix #3: use resting opacity (ignoring live Orbit wall/item fade) so faded renderKeep walls match buildRenderScene.
    const restOpacity = restOpacityOf(m.userData) ?? (typeof m.opacity === 'number' ? m.opacity : 1);
    return Boolean(m.transparent && restOpacity < 0.85);
  });
}

/** S7-06b: `hidden` = a shell surface never seen from inside the room (outer walls, caps, slab bottoms and edges). */
export type BakeLightmapClass = 'room' | 'hidden';

/** S7-06b: the userData flag RoomShell sets on hidden shell meshes (read from the mesh or its nearest ancestor). */
export const LIGHTMAP_HIDDEN = 'hidden';
export const lightmapClassOf = (obj: Object3D): BakeLightmapClass | undefined =>
  obj.userData?.lightmapClass === LIGHTMAP_HIDDEN ? 'hidden' : obj.userData?.lightmapClass === 'room' ? 'room' : undefined;

export interface BakeReceiverEntry {
  key: string;
  mesh: Mesh;
  /** S7-06b: receiver class (items are always `room`). */
  lightmapClass: BakeLightmapClass;
}

export interface CollectBakeReceiversOptions {
  /**
   * S7-03/05 key scheme, for binding v1 bakes: captured objects are collected as shell (`shell:<name>:<n>`). Without it
   * (S7-06, architect B1) a captured group is an item: `item:captured:<id>:mesh:<n>`, unwrapped at the item density.
   */
  legacy?: boolean;
}

export function collectBakeReceivers(
  root: Object3D,
  options: CollectBakeReceiversOptions = {},
): {
  shellMeshes: BakeReceiverEntry[];
  itemMeshes: BakeReceiverEntry[];
} {
  const shellMeshes: BakeReceiverEntry[] = [];
  const itemMeshes: BakeReceiverEntry[] = [];
  const itemMeshCounters = new Map<string, number>();
  let shellIdx = 0;
  const legacy = options.legacy === true;

  const visit = (obj: Object3D, parentItemId: string | undefined, parentClass: BakeLightmapClass) => {
    const flags = obj as unknown as Flags;
    const tag = renderTagOf(obj);
    if (tag === 'exclude') return;
    if (flags.isLight || flags.isCamera) return;
    if (obj.userData.ledWash === true) return;
    if (!obj.visible && tag !== 'keep') return;
    if (flags.isLine || flags.isLineSegments2 || flags.isPoints || flags.isSprite) return;

    const capturedId = legacy ? undefined : capturedIdOf(obj);
    const itemId = placedItemIdOf(obj) ?? (capturedId !== undefined ? `captured:${capturedId}` : undefined) ?? parentItemId;
    const lightmapClass = lightmapClassOf(obj) ?? parentClass;

    if (flags.isMesh) {
      const mesh = obj as Mesh;
      if (mesh.geometry && obj.userData.renderPlaceholder !== 'loading') {
        const mats = materialsOf(mesh);
        const behindWall = mats.length > 0 && mats.every((m) => m.polygonOffset && m.polygonOffsetFactor > 0);
        const receives = !behindWall && !isEmissiveGlowMesh(mesh) && !isTransmissiveMesh(mesh);
        // v2 (review S7-06): the index counts every drawable mesh, receiver or not. The bake clone turns a lit lamp's
        // shade/glow meshes into emitters (skipped there) while the live scene still sees them as plain meshes; counting
        // only receivers shifted every later mesh of that lamp onto another chart. v1 keys keep the old counting.
        if (receives || !legacy) {
          if (itemId) {
            const idx = itemMeshCounters.get(itemId) ?? 0;
            itemMeshCounters.set(itemId, idx + 1);
            if (receives) itemMeshes.push({ key: `item:${itemId}:mesh:${idx}`, mesh, lightmapClass: 'room' });
          } else {
            const baseName = mesh.name ? mesh.name.replace(/[^a-zA-Z0-9:_-]/g, '_') : 'shell';
            const idx = shellIdx++;
            if (receives) shellMeshes.push({ key: `shell:${baseName}:${idx}`, mesh, lightmapClass });
          }
        }
      }
    }

    for (const child of obj.children) {
      visit(child, itemId, lightmapClass);
    }
  };

  visit(root, undefined, 'room');
  return { shellMeshes, itemMeshes };
}
