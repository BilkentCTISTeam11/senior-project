import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';

export type SurfaceItemIndex = ReadonlyMap<string, PlacedItem | null>;
/** Count the complete raw scene, including items whose product cannot be resolved. */
export function surfaceItemIndex(scene: Pick<SceneDocument, 'items'>): SurfaceItemIndex {
  const index = new Map<string, PlacedItem | null>();
  for (const item of scene.items) index.set(item.id, index.has(item.id) ? null : item);
  return index;
}

export function surfaceHostOf(guest: PlacedItem, index: SurfaceItemIndex): PlacedItem | undefined {
  if (
    ![guest.id, guest.productId, guest.parentItemId].every(
      (value) => typeof value === 'string' && value.length > 0,
    )
  )
    return;
  if (
    guest.anchor !== 'SURFACE' ||
    index.get(guest.id) !== guest ||
    !guest.parentItemId ||
    guest.parentItemId === guest.id
  )
    return;
  const host = index.get(guest.parentItemId);
  if (
    !host ||
    typeof host.productId !== 'string' ||
    !host.productId ||
    host.parentItemId !== undefined ||
    (host.anchor !== 'FLOOR' && host.anchor !== 'WALL')
  )
    return;
  return host;
}

export type PreviousSurfaceBindings = ReadonlyMap<
  string,
  {
    readonly productId: string;
    readonly parentItemId: string;
    readonly hostProductId: string;
  }
>;

/** Saved identity only; proves persistence, not that the historical capability Boolean was true. */
export function previousSurfaceBindingsOf(
  scene: Pick<SceneDocument, 'items'>,
): PreviousSurfaceBindings {
  const index = surfaceItemIndex(scene);
  const bindings = new Map<
    string,
    { productId: string; parentItemId: string; hostProductId: string }
  >();
  for (const guest of scene.items) {
    const host = surfaceHostOf(guest, index);
    if (host)
      bindings.set(guest.id, {
        productId: guest.productId,
        parentItemId: host.id,
        hostProductId: host.productId,
      });
  }
  return bindings;
}
