/**
 * The floor obstacle zones of the table models the editor has loaded (`tableObstacleZones`), by model url: filled by
 * the 3D view as each table's GLB arrives, read by `validateEditorScene`. A table whose model is not here keeps the
 * engine's corner-leg fallback.
 */
import { productKind, tableObstacleZones, type LocalRect, type ProductDims } from '@keyif/scene-engine';
import { type SceneDocument } from '@keyif/scene-schema';
import { Mesh, type Object3D, Vector3 } from 'three';
import { type EditorProduct } from './editor.api';
import { modelUrlOf } from './modelUrl';

const zonesByUrl = new Map<string, LocalRect[]>();

/** The model's triangles as a flat soup in the frame it is placed in (the item group adds only position and yaw). */
export function modelTriangles(root: Object3D): number[] {
  root.updateMatrixWorld(true);
  const out: number[] = [];
  const v = new Vector3();
  root.traverse((object) => {
    if (!(object instanceof Mesh) || !object.visible) return;
    const position = object.geometry.getAttribute('position');
    if (!position) return;
    const index = object.geometry.index;
    const count = index ? index.count : position.count;
    for (let i = 0; i < count - (count % 3); i++) {
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(object.matrixWorld);
      out.push(v.x, v.y, v.z);
    }
  });
  return out;
}

/** Records a loaded table model once; true when it added zones, so the caller revalidates. */
export function noteTableModel(url: string, root: Object3D): boolean {
  if (zonesByUrl.has(url)) return false;
  const triangles = modelTriangles(root);
  if (!triangles.length) return false;
  zonesByUrl.set(url, tableObstacleZones(triangles));
  return true;
}

/** The scene's table zones by item id, from the model each table draws (its own asset version, else the current one). */
export function tableObstaclesFor(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  dims: ReadonlyMap<string, ProductDims>,
): Map<string, LocalRect[]> {
  const out = new Map<string, LocalRect[]>();
  if (!zonesByUrl.size) return out;
  for (const item of scene.items) {
    const product = products[item.productId];
    const itemDims = dims.get(item.productId);
    if (!product || !itemDims || item.config || productKind(itemDims, item.anchor) !== 'table') continue;
    const placed = modelUrlOf(item, product, false);
    const current = product.currentValidatedAsset?.glbUrl;
    const zones = (placed ? zonesByUrl.get(placed) : undefined) ?? (current ? zonesByUrl.get(current) : undefined);
    if (zones) out.set(item.id, zones);
  }
  return out;
}

export function clearTableZones(): void {
  zonesByUrl.clear();
}
