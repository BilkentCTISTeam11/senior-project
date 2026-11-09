import { BufferAttribute, BufferGeometry } from 'three';
import type { MeshData } from '@keyif/scene-engine';

/** A three.js geometry over a scene-engine `MeshData` (shared by the editor shell and the home dollhouse). */
export function toGeometry(m: MeshData): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new BufferAttribute(m.normals, 3));
  g.setAttribute('uv', new BufferAttribute(m.uvs, 2));
  g.setIndex(new BufferAttribute(m.indices, 1));
  return g;
}
