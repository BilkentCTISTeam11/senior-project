import { BufferAttribute, BufferGeometry } from 'three';
import { type MeshData } from '@keyif/scene-engine';

/** RoomShell positions the ceiling mesh at ceilingHeight. Never translate the shared MeshData buffer:
 * a repeated render (including React StrictMode) would then subtract the slab height a second time. */
export function localCeilingGeometry(ceiling: MeshData, ceilingHeight: number): BufferGeometry {
  const positions = ceiling.positions.slice();
  for (let i = 1; i < positions.length; i += 3) positions[i] = positions[i]! - ceilingHeight;
  return toGeometry({ ...ceiling, positions });
}

/**
 * Engine mesh data (positions, normals, metre UVs, indices) as a three.js geometry; the caller owns and disposes it. Baked
 * occlusion (`m.ao`, CV3-09r-3) becomes a grey `color` attribute; `withAo` adds an all-white one when the mesh has none, so a
 * material with `vertexColors` never meets a geometry without the attribute (a missing attribute reads as black). The edge-band data
 * (`m.edge`, CV3-09r-2) becomes `aEdge`; `withEdge` adds a zero one (no band) for a banded material.
 */
export function toGeometry(m: MeshData, withAo = false, withEdge = false): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new BufferAttribute(m.normals, 3));
  g.setAttribute('uv', new BufferAttribute(m.uvs, 2));
  g.setIndex(new BufferAttribute(m.indices, 1));
  if (m.ao || withAo) {
    const count = m.positions.length / 3;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) colors.fill(m.ao?.[i] ?? 1, i * 3, i * 3 + 3);
    g.setAttribute('color', new BufferAttribute(colors, 3));
  }
  if (m.edge || withEdge) g.setAttribute('aEdge', new BufferAttribute(m.edge ?? new Float32Array((m.positions.length / 3) * 4), 4));
  return g;
}
