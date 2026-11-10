/**
 * CV2-21b §4.2-4.3: what the renderer does to the curtains of a layered rail, as pure data. Nothing here changes a pose, a size, a
 * validation footprint or a price: it is render-only.
 *
 * - `foldScale`: the curtain mesh's local z is scaled so neighbouring layers' generated folds (10 to 13.5 cm deep) never interpenetrate
 *   (`layerFoldScale`, one value per rail, so all its curtains look alike).
 * - `renderOrder`: `BASE + layer` on every node of the curtain model, the back layer first, so a tül in front of a drape (or two tüls)
 *   blends back to front (an opaque fon in front of a tül hides it through the depth buffer as usual). three sorts by the nearest Group's
 *   `renderOrder` (its groupOrder) and then by the mesh's own, so setting it on every node works at both levels. Limit: the curtain's
 *   group order (10 and up) puts a layered tül after the other transparent items of the scene, so it can overdraw a transparent item that
 *   stands in front of it (a glass table).
 * - `occlusion`: a back layer a closed DRAPE or BLACKOUT in front fully covers (along the rail and in height) need not be drawn (touch
 *   devices, camera in front of that curtain).
 * Curtains of rails with fewer than two layers get no plan: they render exactly as before.
 */
import { type Object3D } from 'three';
import { type CurtainRail, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  curtainLayerRole,
  effectiveLayers,
  effectiveProduct,
  geometricSize,
  isCurtain,
  layerFoldScale,
  layerOfCurtain,
  railAt,
  railLayerStandoff,
  wallsOf,
  type CurtainLayerRole,
} from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';

/** Curtain meshes of a layered rail draw at `BASE + layer`. Above 0 so they sort after untouched meshes of the same pass. */
export const CURTAIN_RENDER_ORDER_BASE = 10;
/**
 * A front layer counts as closed (and so as covering) up to this open fraction. An open fraction gathers the panels toward their sides (21d), so a
 * nearly closed curtain still leaves slivers of the one behind: 0.02.
 */
export const OCCLUSION_MAX_OPEN = 0.02;
/** A front curtain covers a back one in height when it is at most this much shorter (metres). */
export const OCCLUSION_HEIGHT_TOLERANCE = 0.01;
/** The camera must be this far in front of the covering curtain's front face for the back one to be skipped (metres). */
export const OCCLUSION_CAMERA_MARGIN = 0.05;

export interface CurtainLayerPlan {
  railId: string;
  layer: number;
  renderOrder: number;
  /** Scale on the curtain model's local z (1 = untouched). */
  foldScale: number;
  /** The layer's open fraction (21d): 0 closed .. 1 fully open; the panels gather toward their stack sides. */
  open: number;
  /**
   * Set when a closed DRAPE/BLACKOUT in front covers this curtain's whole span and height: the wall point and inward normal for the camera
   * test, and `offset`, the distance from the wall of the nearest covering curtain's front face (the camera must be beyond it).
   */
  occlusion: { wall: { x: number; z: number }; normal: { x: number; z: number }; offset: number } | null;
  /**
   * Touch picking (21c): the spans (metres along the wall, and the vertical range) of the closed curtains in front of this one. A tap whose
   * point falls inside one of them belongs to that front curtain, so this one lets the event pass (the boxes of stacked curtains nearly coincide).
   */
  frontSpans: readonly { from: number; to: number; y0: number; y1: number }[];
  wallDir: { x: number; z: number };
  wallStart: { x: number; z: number };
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
  height: number;
  /** The curtain's bottom (the item's y). */
  y: number;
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
    const product = effectiveProduct(item, products[item.productId]);
    const wall = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
    if (!product || !wall || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) continue;
    const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
    const rail = railAt(scene.curtainRails, item.wallIndex, along);
    if (!rail || effectiveLayers(rail).length < 2) continue;
    const size = geometricSize(product);
    byRail.set(rail.id, [
      ...(byRail.get(rail.id) ?? []),
      // An unassigned curtain hangs on layer 0's line and draws with it.
      { id: item.id, layer: layerOfCurtain(scene, rail.id, item.id) ?? 0, along, width: size.width, depth: size.depth, height: size.height, y: item.position.y, role: curtainLayerRole(product) },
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
      const fronts = curtains.filter((front) => covers(rail, front, c));
      plans.set(
        c.id,
        internPlan(c.id, {
          railId,
          layer: c.layer,
          renderOrder: CURTAIN_RENDER_ORDER_BASE + c.layer,
          foldScale: scale,
          open: effectiveLayers(rail)[c.layer]?.open ?? 0,
          frontSpans: curtains
            .filter((f) => f.layer > c.layer && (effectiveLayers(rail)[f.layer]?.open ?? 0) <= OCCLUSION_MAX_OPEN)
            .map((f) => ({ from: f.along - f.width / 2, to: f.along + f.width / 2, y0: f.y, y1: f.y + f.height })),
          wallDir: { x: wall.dir[0], z: wall.dir[1] },
          wallStart: { x: wall.start[0], z: wall.start[1] },
          occlusion: fronts.length
            ? {
                wall: { x: wall.start[0], z: wall.start[1] },
                normal: { x: wall.inwardNormal[0], z: wall.inwardNormal[1] },
                offset: Math.min(...fronts.map((f) => railLayerStandoff(rail, f.layer) + f.depth / 2)),
              }
            : null,
        }),
      );
    }
  }
  return plans;
}

/**
 * Plan objects are reused while their values are unchanged, so a store selector reading one returns the same object after an unrelated
 * commit and the curtain does not re-render (module level: item ids are unique).
 */
const interned = new Map<string, CurtainLayerPlan>();
function internPlan(id: string, plan: CurtainLayerPlan): CurtainLayerPlan {
  const before = interned.get(id);
  if (before && JSON.stringify(before) === JSON.stringify(plan)) return before;
  if (interned.size > 2000) interned.clear();
  interned.set(id, plan);
  return plan;
}

/** `front` is a closed DRAPE or BLACKOUT on a layer in front of `back` that covers `back`'s whole span along the rail and its height. */
function covers(rail: CurtainRail, front: OnRail, back: OnRail): boolean {
  if (front.layer <= back.layer || front.role === 'SHEER') return false;
  if ((effectiveLayers(rail)[front.layer]?.open ?? 0) > OCCLUSION_MAX_OPEN) return false;
  if (front.height < back.height - OCCLUSION_HEIGHT_TOLERANCE) return false;
  return front.along - front.width / 2 <= back.along - back.width / 2 + 1e-6 && front.along + front.width / 2 >= back.along + back.width / 2 - 1e-6;
}

/**
 * Whether a camera at (`x`, `z`) is in front of the covering curtain (its front face plus `OCCLUSION_CAMERA_MARGIN`, measured from the
 * wall along its inward normal): only then does that curtain really hide the one behind it. Between the two curtains, or behind the wall
 * (a top view with the wall faded), every curtain is drawn.
 */
export function cameraOnRoomSide(occlusion: NonNullable<CurtainLayerPlan['occlusion']>, camera: { x: number; z: number }): boolean {
  const distance = (camera.x - occlusion.wall.x) * occlusion.normal.x + (camera.z - occlusion.wall.z) * occlusion.normal.z;
  return distance > occlusion.offset + OCCLUSION_CAMERA_MARGIN;
}

/**
 * Applies a plan to one curtain model clone: `order` on every node (a Group's is its groupOrder, a mesh's its own renderOrder) and `scale` on the model's local z (the GLB origin is z-centred on the rod line, so the rod line stays put). (0, 1) undoes it.
 */
export function applyCurtainLayer(root: Object3D, order: number, scale: number): void {
  root.scale.z = scale;
  root.traverse((o) => {
    o.renderOrder = order;
  });
}

/** The alpha the curtains in front of a selected back curtain fade to, so its outline shows (render only, never saved). */
export const CURTAIN_GHOST_ALPHA = 0.35;

/** Whether `itemId` hangs on a layer in front of the selected curtain's layer on the same rail (a front layer of the selection). */
export function layerGhosted(scene: Pick<SceneDocument, 'curtainRails'> | null, selectedId: string | null, itemId: string): boolean {
  if (!scene?.curtainRails || selectedId === null || selectedId === itemId) return false;
  return scene.curtainRails.some((rail) => {
    const at = rail.layers?.findIndex((l) => l.itemId === selectedId) ?? -1;
    return at >= 0 && (rail.layers?.findIndex((l) => l.itemId === itemId) ?? -1) > at;
  });
}

/** Whether a tap at world (`x`, `y`, `z`) lands on a closed curtain in front of the one this plan belongs to (along its span and within its height). */
export function tapBelongsToFront(plan: CurtainLayerPlan, point: { x: number; y: number; z: number }): boolean {
  if (plan.frontSpans.length === 0) return false;
  const along = (point.x - plan.wallStart.x) * plan.wallDir.x + (point.z - plan.wallStart.z) * plan.wallDir.z;
  return plan.frontSpans.some((s) => along >= s.from && along <= s.to && point.y >= s.y0 && point.y <= s.y1);
}

/**
 * Whether a curtain lets a touch tap pass to the curtain in front of it: only for touch, only when the tap lands on a closed front curtain
 * (`tapBelongsToFront`), and never for the selected curtain (it keeps its own taps, so it can be dragged).
 */
export function yieldsTapToFront(
  plan: CurtainLayerPlan | null,
  context: { touch: boolean; selectedId: string | null; itemId: string },
  point: { x: number; y: number; z: number },
): boolean {
  return context.touch && plan !== null && context.selectedId !== context.itemId && tapBelongsToFront(plan, point);
}
