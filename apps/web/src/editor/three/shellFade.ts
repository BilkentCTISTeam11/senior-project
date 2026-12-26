import type { PlacedItem } from '@keyif/scene-schema';
import { type Group, type Material, type Mesh } from 'three';
import { requestLampShadowRefresh } from './lampShadows';

/**
 * 54-E: how visible the room shell is right now, written by RoomShell's fade loop every frame
 * and read the same way by items fixed to a wall or the ceiling, so they fade with their surface.
 * A plain mutable object, not React state: it changes every frame while the camera moves.
 */
export const shellFade: { walls: number[]; ceiling: number } = { walls: [], ceiling: 1 };

/**
 * INS-00 3.8: the items being inspected (the target, or every member of its composition), written by RoomShell's fade loop
 * (empty outside inspect mode). They stay at alpha 1 whatever their wall or the ceiling does, so the item under inspection
 * is never ghosted by the shell treatment.
 */
export const inspectFade: { ids: ReadonlySet<string>; occluders: ReadonlySet<string> } = { ids: new Set(), occluders: new Set() };

/** The alpha an occluder of the inspected item fades to (INS-00 3.8, R1). */
export const INSPECT_OCCLUDER_ALPHA = 0.15;

/** `base` (the wall/ceiling alpha of `itemFadeAlpha`) except for an inspected item, which is always fully shown. */
export function inspectedItemAlpha(id: string, base: number): number {
  if (inspectFade.ids.has(id)) return 1;
  // R1: the occluder alpha composes with the wall/ceiling alpha by min(), through the one `applyItemFade`.
  return inspectFade.occluders.has(id) ? Math.min(base, INSPECT_OCCLUDER_ALPHA) : base;
}

/**
 * The `useFrame` priority of RoomShell's fade loop: after the orbit controls (-1) move the camera, before the items (0),
 * so an item reads the alpha its wall shows in the same frame and the two fade in step (CV3-03c phone test). Never above
 * 0: a positive priority takes over rendering.
 */
export const SHELL_FADE_PRIORITY = -0.5;

/**
 * How far a ceiling item fades at most. The default 3D view looks in from above the ceiling, and
 * ceiling lights must stay editable from there (52-A drags them from that view). So they fade to
 * a ghost that can still be grabbed, while a wall item goes with its wall: turning the camera
 * brings that wall back.
 */
export const CEILING_ITEM_GHOST = 0.3;
/** Below this an item no longer takes clicks (a faded wall's items; never a ceiling ghost). */
const PICKABLE_FROM = 0.25;

/**
 * The alpha an item fixed to a wall or the ceiling should have; 1 for anything else. CV3-03 D10: `fadeWall` (from
 * `RunsLayout.fadeWall`) makes a run module, its slot guests and the SURFACE guests on it fade with the run's room wall,
 * whatever its anchor; interior-wall runs and free furniture have none.
 */
export function itemFadeAlpha(
  item: { anchor: string; wallIndex?: number },
  fade: { walls: readonly number[]; ceiling: number } = shellFade,
  fadeWall?: number,
): number {
  if (fadeWall !== undefined) return fade.walls[fadeWall] ?? 1;
  if (item.anchor === 'CEILING') return Math.max(CEILING_ITEM_GHOST, fade.ceiling);
  if (item.anchor === 'WALL' && item.wallIndex !== undefined) return fade.walls[item.wallIndex] ?? 1;
  return 1;
}

const NO_HOSTS: readonly PlacedItem[] = [];
const hostsByItems = new WeakMap<readonly PlacedItem[], ReadonlyMap<string, readonly PlacedItem[]>>();

/**
 * What `id` stands on or is built into, nearest first, root last (empty for a free item). A guest fades with the root:
 * a vase on a wall shelf goes with the shelf's wall. Worked out once per `items` array, so a frame costs a lookup.
 */
export function fadeHostsOf(items: readonly PlacedItem[] | undefined, id: string): readonly PlacedItem[] {
  if (!items) return NO_HOSTS;
  let hosts = hostsByItems.get(items);
  if (!hosts) {
    const byId = new Map(items.map((item) => [item.id, item] as const));
    const hostOf = (item: PlacedItem) => {
      const hostId = item.slot?.hostItemId ?? (item.anchor === 'SURFACE' ? item.parentItemId : undefined);
      return hostId === undefined ? undefined : byId.get(hostId);
    };
    const chains = new Map<string, PlacedItem[]>();
    for (const item of items) {
      const chain: PlacedItem[] = [];
      for (let host = hostOf(item); host && chain.length < 16; host = hostOf(host)) chain.push(host);
      if (chain.length) chains.set(item.id, chain);
    }
    hostsByItems.set(items, (hosts = chains));
  }
  return hosts.get(id) ?? NO_HOSTS;
}

type FadingMaterial = Material & {
  opacity: number;
  userData: { itemOpacity?: number; itemTransparent?: boolean; itemDepthWrite?: boolean };
};

/**
 * Fades every mesh under `group` to `alpha` times its own opacity, remembering the original so
 * 1 restores it exactly. Nearly gone, the meshes stop taking clicks, like a faded wall.
 */
export function applyItemFade(group: Group, alpha: number): void {
  const visible = alpha > 0.02;
  // A hidden item casts no shadow: static shadow maps (the sun, touch lamps) must be redrawn when it appears or goes.
  if (group.visible !== visible) requestLampShadowRefresh();
  group.visible = visible;
  group.traverse((o) => {
    const mesh = o as Mesh & { userData: { itemRaycast?: Mesh['raycast'] } };
    if (!mesh.isMesh) return;
    // LV-8i: a frozen userData (a shared render tag) must never make the fade throw: give the mesh its own copy first.
    if (Object.isFrozen(mesh.userData)) mesh.userData = { ...mesh.userData };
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
      if (Object.isFrozen(material.userData)) material.userData = { ...material.userData };
      if (material.userData.itemOpacity === undefined) {
        material.userData.itemOpacity = material.opacity;
        material.userData.itemTransparent = material.transparent;
        material.userData.itemDepthWrite = material.depthWrite;
      }
      material.opacity = material.userData.itemOpacity * alpha;
      const transparent = alpha < 1 || Boolean(material.userData.itemTransparent);
      // three bakes an opaque material's alpha to 1 in its compiled program (`OPAQUE`), so a flag change alone would leave
      // the item solid until it vanishes at the end of the fade (CV3-03c phone test). Recompile on the flip only: once as
      // the fade starts, once as it ends (three caches both programs), never per frame.
      if (material.transparent !== transparent) {
        material.transparent = transparent;
        material.needsUpdate = true;
      }
      // Back at full alpha a material writes depth exactly as it did (see-through glass never does, CV3-02b review 4).
      const ownDepthWrite = material.userData.itemDepthWrite ?? true;
      material.depthWrite = alpha >= 1 ? ownDepthWrite : ownDepthWrite && alpha > 0.5;
    }
  });
}
