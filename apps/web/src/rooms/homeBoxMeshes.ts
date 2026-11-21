import { BoxGeometry, Color, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, SRGBColorSpace, Vector3 } from 'three';
import type { HomeBoxes } from '@keyif/scene-engine';

/**
 * P3-3e-3 S3: the furniture boxes of the home views as three.js objects. One `InstancedMesh` per room (a shared unit box, one instance per
 * captured object), each with a material of its own (the overview's `look()` mutates colour, emissive and opacity per material, so a
 * shared one would dim every room alike). Pure three: no React, no R3F; the views mount the meshes with `<primitive>`.
 */
export interface RoomBoxMesh {
  spaceId: string;
  levelId: string;
  mesh: InstancedMesh;
  material: MeshStandardMaterial;
}

export interface BoxSet {
  /** By space id, in the engine's room order. */
  rooms: ReadonlyMap<string, RoomBoxMesh>;
  /** The unit box every mesh shares. */
  geometry: BoxGeometry;
}

const UP = new Vector3(0, 1, 0);

/**
 * Builds the meshes from the engine's arrays: instance matrix = centre, yaw about +Y, scale [w, h, d]; instance colour = the sRGB tone
 * converted to the linear working space three expects (`Color.setRGB(..., SRGBColorSpace)`, as the baked vertex colours). A box is never
 * a pick target (`raycast` finds nothing: R3F would otherwise raycast every instance of a room group that has a pointer handler and let
 * a box mask the floor pick), never culled by the unit box's bounds, casts no shadow. `userData.contents` lets `look()` fade and hide
 * the mesh with the stage's `contents` fraction; `material.userData.noCut` keeps the room's low-wall cut plane off it (the level band
 * still applies): boxes stand at their real full height.
 */
export function buildBoxSet(boxes: HomeBoxes): BoxSet {
  const geometry = new BoxGeometry(1, 1, 1);
  const rooms = new Map<string, RoomBoxMesh>();
  const matrix = new Matrix4();
  const position = new Vector3();
  const scale = new Vector3();
  const rotation = new Quaternion();
  const colour = new Color();
  for (const room of boxes.rooms) {
    const material = new MeshStandardMaterial({ color: '#ffffff' });
    material.userData.noCut = true;
    const mesh = new InstancedMesh(geometry, material, room.count);
    mesh.name = `home-boxes-${room.spaceId}`;
    for (let k = 0; k < room.count; k++) {
      position.set(room.centres[k * 3]!, room.centres[k * 3 + 1]!, room.centres[k * 3 + 2]!);
      scale.set(room.sizes[k * 3]!, room.sizes[k * 3 + 1]!, room.sizes[k * 3 + 2]!);
      rotation.setFromAxisAngle(UP, room.yaws[k]!);
      mesh.setMatrixAt(k, matrix.compose(position, rotation, scale));
      mesh.setColorAt(k, colour.setRGB(room.colours[k * 3]!, room.colours[k * 3 + 1]!, room.colours[k * 3 + 2]!, SRGBColorSpace));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.raycast = () => {};
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.userData.contents = true;
    rooms.set(room.spaceId, { spaceId: room.spaceId, levelId: room.levelId, mesh, material });
  }
  return { rooms, geometry };
}

/** Frees the GPU side of every mesh (its instance buffers), every material and the shared unit box. */
export function disposeBoxSet(set: BoxSet): void {
  for (const { mesh, material } of set.rooms.values()) {
    mesh.dispose();
    material.dispose();
  }
  set.geometry.dispose();
}
