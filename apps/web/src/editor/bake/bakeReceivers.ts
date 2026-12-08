import type { Material, Mesh, MeshStandardMaterial, Object3D } from 'three';
import { isGlassName } from '../three/glassMaterial';
import { SELECTION_EMISSIVE_HEX } from '../render/renderMaterials';
import { placedItemIdOf, renderTagOf, restOpacityOf } from '../render/renderTags';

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
    if (!std || typeof std.emissiveIntensity !== 'number' || std.emissiveIntensity <= 0.01) return false;
    // Reviewer fix #3: editor selection highlight is a UI cue stripped by buildRenderScene, never real light.
    if (std.emissive && std.emissive.getHex() === SELECTION_EMISSIVE_HEX && !std.emissiveMap) return false;
    return Boolean(std.emissive && (std.emissive.r + std.emissive.g + std.emissive.b > 0.01 || std.emissiveMap));
  });
}

export function isTransmissiveMesh(mesh: Mesh): boolean {
  if (isGlassName(mesh.name) || mesh.userData.renderShade === true) return true;
  const mats = materialsOf(mesh);
  return mats.some((m) => {
    if (isGlassName(m.name) || m.userData?.renderShade === true) return true;
    const phys = m as Material & { transmission?: number };
    if ((phys.transmission ?? 0) > 0.05) return true;
    // Reviewer fix #3: use resting opacity (ignoring live Orbit wall/item fade) so faded renderKeep walls match buildRenderScene.
    const restOpacity = restOpacityOf(m.userData) ?? (typeof m.opacity === 'number' ? m.opacity : 1);
    return Boolean(m.transparent && restOpacity < 0.85);
  });
}

export interface BakeReceiverEntry {
  key: string;
  mesh: Mesh;
}

export function collectBakeReceivers(root: Object3D): {
  shellMeshes: BakeReceiverEntry[];
  itemMeshes: BakeReceiverEntry[];
} {
  const shellMeshes: BakeReceiverEntry[] = [];
  const itemMeshes: BakeReceiverEntry[] = [];
  const itemMeshCounters = new Map<string, number>();
  let shellIdx = 0;

  const visit = (obj: Object3D, parentItemId: string | undefined) => {
    const flags = obj as unknown as Flags;
    const tag = renderTagOf(obj);
    if (tag === 'exclude') return;
    if (flags.isLight || flags.isCamera) return;
    if (obj.userData.ledWash === true) return;
    if (!obj.visible && tag !== 'keep') return;
    if (flags.isLine || flags.isLineSegments2 || flags.isPoints || flags.isSprite) return;

    const itemId = placedItemIdOf(obj) ?? parentItemId;

    if (flags.isMesh) {
      const mesh = obj as Mesh;
      if (mesh.geometry && obj.userData.renderPlaceholder !== 'loading') {
        const mats = materialsOf(mesh);
        const behindWall = mats.length > 0 && mats.every((m) => m.polygonOffset && m.polygonOffsetFactor > 0);
        if (!behindWall && !isEmissiveGlowMesh(mesh) && !isTransmissiveMesh(mesh)) {
          if (itemId) {
            const idx = itemMeshCounters.get(itemId) ?? 0;
            itemMeshCounters.set(itemId, idx + 1);
            itemMeshes.push({ key: `item:${itemId}:mesh:${idx}`, mesh });
          } else {
            const baseName = mesh.name ? mesh.name.replace(/[^a-zA-Z0-9:_-]/g, '_') : 'shell';
            shellMeshes.push({ key: `shell:${baseName}:${shellIdx++}`, mesh });
          }
        }
      }
    }

    for (const child of obj.children) {
      visit(child, itemId);
    }
  };

  visit(root, undefined);
  return { shellMeshes, itemMeshes };
}
