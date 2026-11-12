/**
 * OC-01 — a built blueprint → GLB. One primitive per material group; the look comes from the preset, the colour from
 * the blueprint. Front faces that take the photo get a copy of their material with the rectified image as base colour.
 */
import { Document, type Material } from '@gltf-transform/core';
import { MATERIAL_LOOKS, type Blueprint, type BlueprintBuild } from '@keyif/scene-engine/blueprint';
import { writeGlb } from '../glb.js';

/** `#rrggbb` (sRGB) → linear RGB factors, as glTF stores base colour. */
export function linearFromHex(hex: string): [number, number, number] {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

/**
 * Writes the GLB of `build`. `frontTexture` is the rectified front photo (JPEG); without it, photo groups use their
 * plain material, so the model is still complete.
 */
export async function blueprintGlb(blueprint: Blueprint, build: BlueprintBuild, frontTexture?: Buffer): Promise<Buffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const texture = frontTexture
    ? doc.createTexture('front-photo').setImage(new Uint8Array(frontTexture)).setMimeType('image/jpeg')
    : null;
  const materials = new Map<string, Material>();
  const materialOf = (id: string, photo: boolean): Material => {
    const key = `${id}:${photo && texture ? 'photo' : 'plain'}`;
    const known = materials.get(key);
    if (known) return known;
    const index = blueprint.materials.findIndex((m) => m.id === id);
    const source = blueprint.materials[index]!;
    const look = MATERIAL_LOOKS[source.preset];
    const [r, g, b] = linearFromHex(source.color);
    // The name is the preset and a number, never the model's own id: the editor finds glass by words in a material's
    // name, and an id such as "pane" would turn an opaque door into glass.
    const material = doc
      .createMaterial(`${source.preset}_${index}${photo && texture ? '_photo' : ''}`)
      .setMetallicFactor(look.metallic)
      .setRoughnessFactor(look.roughness)
      .setBaseColorFactor([r, g, b, look.alpha])
      .setAlphaMode(look.alpha < 1 ? 'BLEND' : 'OPAQUE');
    if (photo && texture) material.setBaseColorTexture(texture).setBaseColorFactor([1, 1, 1, 1]);
    materials.set(key, material);
    return material;
  };

  const mesh = doc.createMesh('model');
  for (const group of build.groups) {
    const accessor = (type: 'VEC2' | 'VEC3', array: Float32Array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    mesh.addPrimitive(
      doc
        .createPrimitive()
        .setAttribute('POSITION', accessor('VEC3', group.mesh.positions))
        .setAttribute('NORMAL', accessor('VEC3', group.mesh.normals))
        .setAttribute('TEXCOORD_0', accessor('VEC2', group.mesh.uvs))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(group.mesh.indices).setBuffer(buffer))
        .setMaterial(materialOf(group.material, group.photo)),
    );
  }
  const scene = doc.createScene('scene').addChild(doc.createNode('model').setMesh(mesh));
  doc.getRoot().setDefaultScene(scene);
  return writeGlb(doc);
}
