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

export interface BlueprintTextures {
  /** The rectified front photo (JPEG). Without it, photo groups use their plain material. */
  front?: Buffer;
  /** Per material id, a tile (JPEG) and the metres one repeat of it covers. */
  swatches?: ReadonlyMap<string, { jpeg: Buffer; repeat: number }>;
}

/** Writes the GLB of `build`. Textures are optional: without any, the model is complete in plain colours. */
export async function blueprintGlb(blueprint: Blueprint, build: BlueprintBuild, textures: BlueprintTextures = {}): Promise<Buffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const texture = textures.front
    ? doc.createTexture('front-photo').setImage(new Uint8Array(textures.front)).setMimeType('image/jpeg')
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
    // A part that shows the front photo has UVs across the whole front, not in metres: it never takes a tile.
    const swatch = photo ? undefined : textures.swatches?.get(id);
    if (photo && texture) material.setBaseColorTexture(texture).setBaseColorFactor([1, 1, 1, 1]);
    else if (swatch) {
      // The tile already carries the material's colour, so the factor only keeps the alpha.
      material
        .setBaseColorTexture(doc.createTexture(`swatch-${index}`).setImage(new Uint8Array(swatch.jpeg)).setMimeType('image/jpeg'))
        .setBaseColorFactor([1, 1, 1, look.alpha]);
    }
    materials.set(key, material);
    return material;
  };
  /** Mesh UVs are metres; a tile that repeats every `repeat` metres needs them in tiles. */
  const tiled = (uvs: Float32Array, repeat: number) => uvs.map((value) => value / repeat);

  const swatchOf = (group: BlueprintBuild['groups'][number]) => (group.photo ? undefined : textures.swatches?.get(group.material));
  const mesh = doc.createMesh('model');
  for (const group of build.groups) {
    const accessor = (type: 'VEC2' | 'VEC3', array: Float32Array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    mesh.addPrimitive(
      doc
        .createPrimitive()
        .setAttribute('POSITION', accessor('VEC3', group.mesh.positions))
        .setAttribute('NORMAL', accessor('VEC3', group.mesh.normals))
        .setAttribute('TEXCOORD_0', accessor('VEC2', swatchOf(group) ? tiled(group.mesh.uvs, swatchOf(group)!.repeat) : group.mesh.uvs))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(group.mesh.indices).setBuffer(buffer))
        .setMaterial(materialOf(group.material, group.photo)),
    );
  }
  const scene = doc.createScene('scene').addChild(doc.createNode('model').setMesh(mesh));
  doc.getRoot().setDefaultScene(scene);
  return writeGlb(doc);
}
