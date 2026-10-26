import { type Group, type Material, type Mesh } from 'three';

/**
 * 54-E: how visible the room shell is right now, written by RoomShell's fade loop every frame
 * and read the same way by items fixed to a wall or the ceiling, so they fade with their surface.
 * A plain mutable object, not React state: it changes every frame while the camera moves.
 */
export const shellFade: { walls: number[]; ceiling: number } = { walls: [], ceiling: 1 };

/**
 * How far a ceiling item fades at most. The default 3D view looks in from above the ceiling, and
 * ceiling lights must stay editable from there (52-A drags them from that view). So they fade to
 * a ghost that can still be grabbed, while a wall item goes with its wall: turning the camera
 * brings that wall back.
 */
export const CEILING_ITEM_GHOST = 0.3;
/** Below this an item no longer takes clicks (a faded wall's items; never a ceiling ghost). */
const PICKABLE_FROM = 0.25;

/** The alpha an item fixed to a wall or the ceiling should have; 1 for anything else. */
export function itemFadeAlpha(
  item: { anchor: string; wallIndex?: number },
  fade: { walls: readonly number[]; ceiling: number } = shellFade,
): number {
  if (item.anchor === 'CEILING') return Math.max(CEILING_ITEM_GHOST, fade.ceiling);
  if (item.anchor === 'WALL' && item.wallIndex !== undefined) return fade.walls[item.wallIndex] ?? 1;
  return 1;
}

type FadingMaterial = Material & { opacity: number; userData: { itemOpacity?: number; itemTransparent?: boolean } };

/**
 * Fades every mesh under `group` to `alpha` times its own opacity, remembering the original so
 * 1 restores it exactly. Nearly gone, the meshes stop taking clicks, like a faded wall.
 */
export function applyItemFade(group: Group, alpha: number): void {
  group.visible = alpha > 0.02;
  group.traverse((o) => {
    const mesh = o as Mesh & { userData: { itemRaycast?: Mesh['raycast'] } };
    if (!mesh.isMesh) return;
    if (alpha < PICKABLE_FROM) {
      if (!mesh.userData.itemRaycast) {
        mesh.userData.itemRaycast = mesh.raycast;
        mesh.raycast = () => undefined;
      }
    } else if (mesh.userData.itemRaycast) {
      mesh.raycast = mesh.userData.itemRaycast;
      delete mesh.userData.itemRaycast;
    }
    const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as FadingMaterial[];
    for (const material of materials) {
      if (!material) continue;
      if (material.userData.itemOpacity === undefined) {
        material.userData.itemOpacity = material.opacity;
        material.userData.itemTransparent = material.transparent;
      }
      material.opacity = material.userData.itemOpacity * alpha;
      material.transparent = alpha < 1 || Boolean(material.userData.itemTransparent);
      material.depthWrite = alpha > 0.5;
    }
  });
}
