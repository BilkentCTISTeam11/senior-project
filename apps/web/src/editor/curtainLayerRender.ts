/**
 * CV2-21b §4.2-4.3: what the renderer does to the curtains of a layered rail, as pure data. Nothing here changes a pose, a size, a
 * validation footprint or a price: it is render-only.
 *
 * - `foldScale`: the curtain mesh's local z is scaled so neighbouring layers' generated folds (10 to 13.5 cm deep) never interpenetrate
 *   (`layerFoldScale`, one value per rail, so all its curtains look alike).
 * - `renderOrder`: `BASE + layer` on every child mesh of the curtain, the back layer first, so a tül in front of a drape (or two tüls)
 *   blends back to front (an opaque fon in front of a tül hides it through the depth buffer as usual).
 * - `occlusion`: a back layer a closed DRAPE or BLACKOUT in front fully covers need not be drawn (touch devices, camera on the room side).
 * Curtains of rails with fewer than two layers get no plan: they render exactly as before.
 */
import { type Object3D } from 'three';
import { type CurtainRail, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  curtainLayerRole,
  effectiveLayers,
  geometricSize,
  isCurtain,
  layerFoldScale,
  layerOfCurtain,
  railAt,
  wallsOf,
  type CurtainLayerRole,
} from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';

/** Curtain meshes of a layered rail draw at `BASE + layer`. Above 0 so they sort after untouched meshes of the same pass. */
export const CURTAIN_RENDER_ORDER_BASE = 10;
/** A front layer counts as closed (and so as covering) up to this open fraction. */
export const OCCLUSION_MAX_OPEN = 0.05;

export interface CurtainLayerPlan {
  railId: string;
  layer: number;
  renderOrder: number;
  /** Scale on the curtain model's local z (1 = untouched). */
  foldScale: number;
  /** Set when a closed DRAPE/BLACKOUT in front covers this curtain's whole span: the wall point and inward normal for the camera test. */
  occlusion: { wall: { x: number; z: number }; normal: { x: number; z: number } } | null;
}

const EMPTY: ReadonlyMap<string, CurtainLayerPlan> = new Map();
const cache = new WeakMap<object, WeakMap<object, WeakMap<object, ReadonlyMap<string, CurtainLayerPlan>>>>();

/**
 * The plans of every curtain on a rail with two or three layers, by item id. Cached per scene, room and product map (all identity-stable
 * in the store), so a selector reading it returns the same object until one of them changes. Empty (and cheap) without a layered rail.
 */
export function curtainLayerPlans(
  scene: Pick<SceneDocument, 'items' | 'curtainRails'> | null,
  room: RoomDocument | null,
  products: Record<string, EditorProduct>,
): ReadonlyMap<string, CurtainLayerPlan> {
  if (!scene || !room || !scene.curtainRails?.some((r) => effectiveLayers(r).length >= 2)) return EMPTY;
  let byRoom = cache.get(scene);
  if (!byRoom) cache.set(scene, (byRoom = new WeakMap()));
  let byProducts = byRoom.get(room);
  if (!byProducts) byRoom.set(room, (byProducts = new WeakMap()));
  let plans = byProducts.get(products);
  if (!plans) byProducts.set(products, (plans = computePlans(scene, room, products)));
  return plans;
}

interface OnRail {
  id: string;
  layer: number;
  along: number;
  width: number;
  depth: number;
  role: CurtainLayerRole;
}

function computePlans(
  scene: Pick<SceneDocument, 'items' | 'curtainRails'>,
  room: RoomDocument,
  products: Record<string, EditorProduct>,
): ReadonlyMap<string, CurtainLayerPlan> {
  const walls = wallsOf(room.floorPolygon);
  const byRail = new Map<string, OnRail[]>();
  for (const item of scene.items) {
    const product = products[item.productId];
    const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
    if (!product || !wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) continue;
    const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    const rail = railAt(scene.curtainRails, item.wallIndex, along);
    if (!rail || effectiveLayers(rail).length < 2) continue;
    const size = geometricSize(product);
    byRail.set(rail.id, [
      ...(byRail.get(rail.id) ?? []),
      // An unassigned curtain hangs on layer 0's line and draws with it.
      { id: item.id, layer: layerOfCurtain(scene, rail.id, item.id) ?? 0, along, width: size.width, depth: size.depth, role: curtainLayerRole(product) },
    ]);
  }
  const plans = new Map<string, CurtainLayerPlan>();
  for (const [railId, curtains] of byRail) {
    const rail = scene.curtainRails!.find((r) => r.id === railId) as CurtainRail;
    const wall = walls[rail.wallIndex]!;
    // The fold scale reads the curtain in each slot (the deepest when two share layer 0).
    const depths = effectiveLayers(rail).map((_l, k) => {
      const here = curtains.filter((c) => c.layer === k);
      return here.length ? Math.max(...here.map((c) => c.depth)) : null;
    });
    const { scale } = layerFoldScale(rail, depths);
    for (const c of curtains) {
      const covered = curtains.some((front) => covers(rail, front, c));
      plans.set(c.id, {
        railId,
        layer: c.layer,
        renderOrder: CURTAIN_RENDER_ORDER_BASE + c.layer,
        foldScale: scale,
        occlusion: covered
          ? { wall: { x: wall.start[0], z: wall.start[1] }, normal: { x: wall.inwardNormal[0], z: wall.inwardNormal[1] } }
          : null,
      });
    }
  }
  return plans;
}

/** `front` is a closed DRAPE or BLACKOUT on a layer in front of `back` whose span along the rail covers `back`'s whole span. */
function covers(rail: CurtainRail, front: OnRail, back: OnRail): boolean {
  if (front.layer <= back.layer || front.role === 'SHEER') return false;
  if ((effectiveLayers(rail)[front.layer]?.open ?? 0) > OCCLUSION_MAX_OPEN) return false;
  return front.along - front.width / 2 <= back.along - back.width / 2 + 1e-6 && front.along + front.width / 2 >= back.along + back.width / 2 - 1e-6;
}

/**
 * Whether a camera at (`x`, `z`) is on the room side of the wall a plan's occlusion names: only then does a front curtain really hide
 * the one behind it. From outside the wall (top view with the wall faded) every curtain is drawn.
 */
export function cameraOnRoomSide(occlusion: NonNullable<CurtainLayerPlan['occlusion']>, camera: { x: number; z: number }): boolean {
  return (camera.x - occlusion.wall.x) * occlusion.normal.x + (camera.z - occlusion.wall.z) * occlusion.normal.z > 0;
}

/**
 * Applies a plan to one curtain model clone: `order` on every child (a group's renderOrder does not propagate in three, so each node gets
 * it) and `scale` on the model's local z (the GLB origin is z-centred on the rod line, so the rod line stays put). (0, 1) undoes it.
 */
export function applyCurtainLayer(root: Object3D, order: number, scale: number): void {
  root.scale.z = scale;
  root.traverse((o) => {
    o.renderOrder = order;
  });
}
