/**
 * OC-01 — a built blueprint → GLB. One primitive per material group; the look comes from the preset, the colour from
 * the blueprint. Front faces that take the photo get a copy of their material with the rectified image as base colour.
 *
 * OC-10a part 1b: the file is written here, by hand, with no glTF library. The build runs inside the API (one
 * `worker_threads` thread in a 1 GB container), and what a blueprint needs of glTF is small and fixed: one mesh, one
 * node, one scene, float attributes, JPEG textures. The layout is the one glTF-Transform 4.5 writes for the same
 * document (interleaved vertex views, one index view, images last), byte for byte apart from `asset.generator`, so
 * the worker, which reads this file and normalises it with glTF-Transform, stores exactly what it stored when it
 * wrote this file itself. `apps/worker/src/photo-model/build-parity.test.ts` holds that against the old writer.
 */
import { MATERIAL_LOOKS, type Blueprint, type BlueprintBuild } from '@keyif/scene-engine/blueprint';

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
  front?: Uint8Array;
  /** Per material id, a tile (JPEG) and the metres one repeat of it covers. */
  swatches?: ReadonlyMap<string, { jpeg: Uint8Array; repeat: number }>;
}

/** What `asset.generator` says of a file written here. */
export const GLB_GENERATOR = 'keyif-photo-model';

const FLOAT = 5126;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const REPEAT = 10497;
const TRIANGLES = 4;
/** Position, normal and texture coordinate of one vertex, interleaved: 3 + 3 + 2 floats. */
const VERTEX_FLOATS = 8;

const pad4 = (length: number) => Math.ceil(length / 4) * 4;
const near = (a: readonly number[], b: readonly number[]) => a.every((value, i) => Math.abs(value - b[i]!) <= 1e-5);

interface MaterialDef {
  name: string;
  alphaMode?: 'BLEND';
  pbrMetallicRoughness: { baseColorFactor?: number[]; roughnessFactor?: number; metallicFactor?: number; baseColorTexture?: { index: number } };
}

/**
 * Writes the GLB of `build`. Textures are optional: without any, the model is complete in plain colours. The model is
 * as the builder made it (the declared box's floor centre at the origin); normalising it is the render job's work.
 *
 * Throws instead of writing a file that is not valid glTF: no group, a group without vertices or indices, a
 * position, normal or texture coordinate that is not a finite number, an index beyond its group's vertices, a tile
 * whose repeat is not a positive finite number. The builder gives none of these; a caller's own input might.
 */
export function blueprintGlb(blueprint: Blueprint, build: BlueprintBuild, textures: BlueprintTextures = {}, generator: string = GLB_GENERATOR): Buffer {
  if (build.groups.length === 0) throw new Error('A GLB needs at least one group of triangles');
  for (const [id, swatch] of textures.swatches ?? []) {
    if (!(Number.isFinite(swatch.repeat) && swatch.repeat > 0)) throw new Error(`The tile of material "${id}" has no usable repeat (${swatch.repeat})`);
  }
  const images: { name: string; bytes: Uint8Array }[] = [];
  if (textures.front) images.push({ name: 'front-photo', bytes: textures.front });
  const hasFront = textures.front !== undefined;

  // A material is made the first time a group asks for it, and so is the image of its tile: both lists are in that order.
  const materials: { def: MaterialDef; image: number | null }[] = [];
  const materialIndex = new Map<string, number>();
  const materialOf = (id: string, photo: boolean): number => {
    const key = `${id}:${photo && hasFront ? 'photo' : 'plain'}`;
    const known = materialIndex.get(key);
    if (known !== undefined) return known;
    const index = blueprint.materials.findIndex((m) => m.id === id);
    const source = blueprint.materials[index]!;
    const look = MATERIAL_LOOKS[source.preset];
    const [r, g, b] = linearFromHex(source.color);
    // A part that shows the front photo has UVs across the whole front, not in metres: it never takes a tile.
    const swatch = photo ? undefined : textures.swatches?.get(id);
    let image: number | null = null;
    // The tile already carries the material's colour, so the factor only keeps the alpha.
    let factor = [r, g, b, look.alpha];
    if (photo && hasFront) {
      image = 0;
      factor = [1, 1, 1, 1];
    } else if (swatch) {
      image = images.push({ name: `swatch-${index}`, bytes: swatch.jpeg }) - 1;
      factor = [1, 1, 1, look.alpha];
    }
    const pbr: MaterialDef['pbrMetallicRoughness'] = {};
    if (!near(factor, [1, 1, 1, 1])) pbr.baseColorFactor = factor;
    if (look.roughness !== 1) pbr.roughnessFactor = look.roughness;
    if (look.metallic !== 1) pbr.metallicFactor = look.metallic;
    // The name is the preset and a number, never the model's own id: the editor finds glass by words in a material's
    // name, and an id such as "pane" would turn an opaque door into glass.
    const def: MaterialDef = { name: `${source.preset}_${index}${photo && hasFront ? '_photo' : ''}`, ...(look.alpha < 1 ? { alphaMode: 'BLEND' as const } : {}), pbrMetallicRoughness: pbr };
    materialIndex.set(key, materials.push({ def, image }) - 1);
    return materials.length - 1;
  };
  const swatchOf = (group: BlueprintBuild['groups'][number]) => (group.photo ? undefined : textures.swatches?.get(group.material));

  // The image views are listed first and their bytes come last; the accessors are listed, and laid out, as: the first
  // group's vertices, every group's indices, then the vertices of each further group.
  const groups = build.groups.map((group) => ({ group, material: materialOf(group.material, group.photo) }));
  const bufferViews: Record<string, number>[] = images.map((image) => ({ buffer: 0, byteOffset: -1, byteLength: image.bytes.byteLength }));
  const accessors: Record<string, unknown>[] = [];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const push = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.byteLength;
  };
  const bytesOf = (array: Float32Array | Uint16Array | Uint32Array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

  const attributeAccessors: number[] = [];
  const vertices = ({ group }: (typeof groups)[number]) => {
    const { positions, normals } = group.mesh;
    const swatch = swatchOf(group);
    const count = positions.length / 3;
    const whole = Number.isInteger(count) && normals.length === count * 3 && group.mesh.uvs.length === count * 2;
    if (count === 0 || !whole || group.mesh.indices.length === 0 || group.mesh.indices.length % 3 !== 0) throw new Error(`The group of material "${group.material}" has no whole triangles to write`);
    // Mesh UVs are metres; a tile that repeats every `repeat` metres needs them in tiles (the division is rounded
    // to a float first, as a typed array would).
    const uvs = swatch ? group.mesh.uvs.map((value) => value / swatch.repeat) : group.mesh.uvs;
    const data = new Float32Array(count * VERTEX_FLOATS);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        const value = positions[i * 3 + k]!;
        data[i * VERTEX_FLOATS + k] = value;
        data[i * VERTEX_FLOATS + 3 + k] = normals[i * 3 + k]!;
        if (value < min[k]!) min[k] = value;
        if (value > max[k]!) max[k] = value;
      }
      data[i * VERTEX_FLOATS + 6] = uvs[i * 2]!;
      data[i * VERTEX_FLOATS + 7] = uvs[i * 2 + 1]!;
    }
    // One pass over what was just laid out: a NaN or an infinity anywhere makes the file invalid (and its bounds a lie).
    for (let i = 0; i < data.length; i++) {
      if (!Number.isFinite(data[i]!)) throw new Error(`The group of material "${group.material}" has a vertex that is not a finite number`);
    }
    for (const index of group.mesh.indices) {
      if (index >= count) throw new Error(`The group of material "${group.material}" has an index beyond its vertices`);
    }
    const bufferView = bufferViews.length;
    attributeAccessors.push(accessors.length);
    accessors.push(
      { type: 'VEC3', componentType: FLOAT, count, max, min, bufferView, byteOffset: 0 },
      { type: 'VEC3', componentType: FLOAT, count, bufferView, byteOffset: 12 },
      { type: 'VEC2', componentType: FLOAT, count, bufferView, byteOffset: 24 },
    );
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength, byteStride: VERTEX_FLOATS * 4, target: ARRAY_BUFFER });
    push(bytesOf(data));
  };
  const indexAccessors: number[] = [];
  const indices = () => {
    const bufferView = bufferViews.length;
    const start = offset;
    for (const { group } of groups) {
      const array = group.mesh.indices;
      indexAccessors.push(accessors.length);
      // The builder gives 32-bit indices; a 16-bit list from another caller is written as what it is.
      accessors.push({ type: 'SCALAR', componentType: array instanceof Uint16Array ? 5123 : 5125, count: array.length, bufferView, byteOffset: offset - start });
      const padded = new Uint8Array(pad4(array.byteLength));
      padded.set(bytesOf(array));
      push(padded);
    }
    bufferViews.push({ buffer: 0, byteOffset: start, byteLength: offset - start, target: ELEMENT_ARRAY_BUFFER });
  };
  groups.forEach((entry, i) => {
    vertices(entry);
    if (i === 0) indices();
  });
  // Images after the geometry, each followed by zeros up to a multiple of eight bytes.
  images.forEach((image, i) => {
    bufferViews[i]!.byteOffset = offset;
    push(image.bytes);
    if (offset % 8) push(new Uint8Array(8 - (offset % 8)));
  });

  // One texture per image that a material uses, in the order the materials come; all share one sampler.
  const textureOfImage = new Map<number, number>();
  const textureDefs: { source: number; sampler: number }[] = [];
  const materialDefs = materials.map(({ def, image }) => {
    if (image === null) return def;
    let texture = textureOfImage.get(image);
    if (texture === undefined) {
      texture = textureDefs.push({ source: image, sampler: 0 }) - 1;
      textureOfImage.set(image, texture);
    }
    def.pbrMetallicRoughness.baseColorTexture = { index: texture };
    return def;
  });

  const json: Record<string, unknown> = {
    asset: { generator, version: '2.0' },
    accessors,
    bufferViews,
    samplers: textureDefs.length > 0 ? [{ wrapS: REPEAT, wrapT: REPEAT }] : [],
    textures: textureDefs,
    images: images.map((image, i) => ({ name: image.name, mimeType: 'image/jpeg', bufferView: i })),
    buffers: [offset > 0 ? { byteLength: offset } : {}],
    materials: materialDefs,
    meshes: [
      {
        name: 'model',
        primitives: groups.map(({ material }, i) => ({
          attributes: { POSITION: attributeAccessors[i]!, NORMAL: attributeAccessors[i]! + 1, TEXCOORD_0: attributeAccessors[i]! + 2 },
          mode: TRIANGLES,
          material,
          indices: indexAccessors[i]!,
        })),
      },
    ],
    nodes: [{ name: 'model', mesh: 0 }],
    scenes: [{ name: 'scene', nodes: [0] }],
    scene: 0,
  };
  for (const key of Object.keys(json)) if (Array.isArray(json[key]) && (json[key] as unknown[]).length === 0) delete json[key];

  // GLB: a 12-byte header, the JSON chunk padded with spaces, the binary chunk padded with zeros.
  const text = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonLength = pad4(text.length);
  const binLength = pad4(offset);
  const out = Buffer.alloc(12 + 8 + jsonLength + (binLength > 0 ? 8 + binLength : 0));
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(jsonLength, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  out.fill(0x20, 20, 20 + jsonLength);
  text.copy(out, 20);
  if (binLength > 0) {
    let at = 20 + jsonLength;
    out.writeUInt32LE(binLength, at);
    out.writeUInt32LE(0x004e4942, at + 4);
    at += 8;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
  }
  return out;
}
