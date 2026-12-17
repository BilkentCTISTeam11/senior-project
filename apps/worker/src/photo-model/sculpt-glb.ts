/**
 * OC-26: forma 0.4.6 INSTANCES parts. Two parts that are the same mesh up to placement (two identical legs, two boxes that
 * differ only in size and place) become ONE mesh used by several nodes, each node with its own translation, rotation or
 * scale. Everything after the worker (the API's size, thickness, colour and finish steps, and Blender) reads a build's GLB
 * as "one node per part, its mesh already in place". So the worker bakes the placements into the vertices here, once,
 * before the file is described, hashed or stored:
 *
 *   - every node ends with no transform (no translation, rotation, scale or matrix in the file);
 *   - every mesh is used by at most one node (a mesh shared by several nodes is cloned for each node after the first);
 *   - each node's WORLD matrix (parents included) is applied to POSITION, NORMAL and TANGENT (`transformMesh`).
 *
 * Node names, node order and materials stay as they were; a cloned mesh is appended after the file's own meshes. The same
 * input bytes give the same output bytes. A file that needs none of this is returned as it came, byte for byte.
 */
import { MathUtils, type Mesh, type Node, type mat4 } from '@gltf-transform/core';
import { transformMesh } from '@gltf-transform/functions';
import { readGlb, writeGlb } from '../glb.js';

// prettier-ignore
const IDENTITY: mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The JSON chunk of a GLB, or null (read by hand, as `sculpt-report.ts` does). */
function glbJson(glb: Buffer): Record<string, unknown> | null {
  if (glb.length < 20 || glb.toString('latin1', 0, 4) !== 'glTF') return null;
  const length = glb.readUInt32LE(12);
  if (glb.readUInt32LE(16) !== 0x4e4f534a || length > glb.length - 20 || length > 8 * 1024 * 1024) return null;
  try {
    const value: unknown = JSON.parse(glb.toString('utf8', 20, 20 + length));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Whether the file has a node that carries a transform (any of the four keys, even an identity one: the API's thickness
 * reader skips a node that has the key at all), or a mesh used by more than one node. Null: no JSON chunk.
 */
export function glbNeedsBake(glb: Buffer): boolean | null {
  const json = glbJson(glb);
  if (!json) return null;
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const used = new Set<unknown>();
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (['translation', 'rotation', 'scale', 'matrix'].some((key) => key in node)) return true;
    if (node.mesh === undefined) continue;
    if (used.has(node.mesh)) return true;
    used.add(node.mesh);
  }
  return false;
}

export type BakeResult = { glb: Buffer; baked: boolean } | { error: 'UNREADABLE' | 'TOO_LARGE' };

/** `glb` with every node transform baked into its own mesh (see the file's comment); `maxBytes` caps the written file. */
export async function bakeNodeTransforms(glb: Buffer, maxBytes: number): Promise<BakeResult> {
  const needs = glbNeedsBake(glb);
  if (needs === null) return { error: 'UNREADABLE' };
  if (!needs) return { glb, baked: false };

  let out: Buffer;
  try {
    const doc = await readGlb(glb);
    const root = doc.getRoot();
    const nodes = root.listNodes();
    // World matrices first, from the file as it came: clearing a parent below must not change a child's placement.
    const world = new Map<Node, mat4>(nodes.map((node) => [node, node.getWorldMatrix()]));
    const owner = new Map<Mesh, Node>();
    for (const node of nodes) {
      let mesh = node.getMesh();
      if (!mesh) continue;
      if (owner.has(mesh)) {
        // The second and later users of a mesh get a copy of their own (its primitives are detached by `transformMesh`).
        mesh = mesh.clone();
        node.setMesh(mesh);
      }
      owner.set(mesh, node);
    }
    for (const [mesh, node] of owner) {
      const matrix = world.get(node)!;
      if (!MathUtils.eq(matrix, IDENTITY, 0)) transformMesh(mesh, matrix);
    }
    for (const node of nodes) node.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
    // The accessors the bake replaced are used by nothing any more: they are not written.
    for (const accessor of root.listAccessors()) if (accessor.listParents().every((parent) => parent === root)) accessor.dispose();
    out = await writeGlb(doc);
  } catch {
    return { error: 'UNREADABLE' };
  }
  if (out.length > maxBytes) return { error: 'TOO_LARGE' };
  // Held to its own promise: a file that still needs a bake is not one this can give.
  if (glbNeedsBake(out) !== false) return { error: 'UNREADABLE' };
  return { glb: out, baked: true };
}
