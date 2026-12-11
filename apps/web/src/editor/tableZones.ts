/**
 * The floor obstacle zones of the table models the editor has loaded (`createTableZoneRaster`), by model url: filled by
 * `TableZoneLoader` as each table's GLB arrives, read by `validateEditorScene`. A table whose model is not here keeps the
 * engine's corner-leg fallback.
 */
import { createTableZoneRaster, productKind, type ProductDims, type TableZonesByChair } from '@keyif/scene-engine';
import { type SceneDocument } from '@keyif/scene-schema';
import { type BufferGeometry, InstancedMesh, Matrix4, Mesh, type Object3D, Vector3 } from 'three';
import { type EditorProduct } from './editor.api';
import { modelUrlOf } from './modelUrl';

const zonesByUrl = new Map<string, TableZonesByChair>();

/** Every visible geometry of the model with its matrix in the placed frame, each instance of an `InstancedMesh` apart. */
function forEachGeometry(root: Object3D, visit: (geometry: BufferGeometry, matrix: Matrix4) => void): void {
  root.updateMatrixWorld(true);
  const matrix = new Matrix4();
  // `traverseVisible`: a hidden group hides what is under it.
  root.traverseVisible((object) => {
    if (!(object instanceof Mesh) || !object.geometry.getAttribute('position')) return;
    if (!(object instanceof InstancedMesh)) return visit(object.geometry, object.matrixWorld);
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, matrix);
      visit(object.geometry, matrix.premultiply(object.matrixWorld));
    }
  });
}

/**
 * The model's zones, or null when it has no geometry. The frame is the one it is placed in (the item group adds only
 * position and yaw). Triangles are fed one at a time through one buffer: a dense mesh is never copied.
 */
export function modelTableZones(root: Object3D): TableZonesByChair | null {
  const v = new Vector3();
  let floorY = Infinity;
  forEachGeometry(root, (geometry, matrix) => {
    const position = geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) floorY = Math.min(floorY, v.fromBufferAttribute(position, i).applyMatrix4(matrix).y);
  });
  if (floorY === Infinity) return null;
  const raster = createTableZoneRaster(floorY);
  const triangle = new Float64Array(9);
  forEachGeometry(root, (geometry, matrix) => {
    const position = geometry.getAttribute('position');
    const index = geometry.index;
    const count = index ? index.count : position.count;
    for (let i = 0; i + 2 < count; i += 3) {
      for (let k = 0; k < 3; k++)
        v.fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(matrix).toArray(triangle, k * 3);
      raster.add(triangle);
    }
  });
  return raster.zones();
}

/** Records a loaded table model once; true when it added zones, so the caller revalidates. */
export function noteTableModel(url: string, root: Object3D): boolean {
  if (zonesByUrl.has(url)) return false;
  const zones = modelTableZones(root);
  if (!zones) return false;
  zonesByUrl.set(url, zones);
  return true;
}

/** Each table of the scene with the url of the model it draws (its own asset version): items drawn as a box have none. */
function tablesOf(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  dims: ReadonlyMap<string, ProductDims>,
): [itemId: string, url: string][] {
  const out: [string, string][] = [];
  for (const item of scene.items) {
    const product = products[item.productId];
    const itemDims = dims.get(item.productId);
    if (!product || !itemDims || productKind(itemDims, item.anchor) !== 'table') continue;
    // A table is never a recess participant.
    const url = modelUrlOf(item, product, false);
    if (url) out.push([item.id, url]);
  }
  return out;
}

/** The table models the scene draws whose zones are not known yet. */
export function missingTableModels(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  dims: ReadonlyMap<string, ProductDims>,
): string[] {
  return tablesOf(scene, products, dims).flatMap(([, url]) => (zonesByUrl.has(url) ? [] : [url]));
}

/** The scene's table zones by item id, from the model each table draws and no other asset version. */
export function tableObstaclesFor(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  dims: ReadonlyMap<string, ProductDims>,
): Map<string, TableZonesByChair> {
  const out = new Map<string, TableZonesByChair>();
  if (!zonesByUrl.size) return out;
  for (const [itemId, url] of tablesOf(scene, products, dims)) {
    const zones = zonesByUrl.get(url);
    if (zones) out.set(itemId, zones);
  }
  return out;
}

export function clearTableZones(): void {
  zonesByUrl.clear();
}
