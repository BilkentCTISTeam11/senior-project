/**
 * OC-10a part 1b: the build moved to `@keyif/photo-model` and its GLB is written there by hand. These tests hold the
 * worker's `buildPhotoModel` to what it stored before the move, byte for byte:
 *  - a hash recorded from the code before the move (the worked example, no photo, so nothing but our own arithmetic);
 *  - the package's writer against the writer it replaced (kept below, as it was), on a model with a front photo and
 *    tiles, where a pinned hash would also pin an image encoder. The two files differ in `asset.generator` only, and
 *    glTF-Transform does not carry that field over when it reads a file, so what the worker stores is the same.
 * The owner's chair (`corta-frame-6`, round 0) was built before and after as well: sha256 ac655805c3b3...aeb22f both
 * times, 289 964 bytes (its photos are not in the repository, so that one is not a test).
 */
import { createHash } from 'node:crypto';
import { Document, VERSION, type Material } from '@gltf-transform/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { GLB_GENERATOR, blueprintGlb, type BlueprintTextures } from '@keyif/photo-model';
import {
  BLUEPRINT_EXAMPLE_DRAFT,
  BLUEPRINT_EXAMPLE_SIZE as SIZE,
  MATERIAL_LOOKS,
  blueprintFromDraft,
  buildBlueprint,
  type Blueprint,
  type BlueprintBuild,
} from '@keyif/scene-engine/blueprint';
import { normalizeGlb, readGlb, writeGlb } from '../glb.js';
import { buildPhotoModel } from './build.js';
import { linearFromHex } from './glb.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const GLTF_TRANSFORM = `glTF-Transform ${VERSION}`;

/** `blueprintGlb` as the worker had it until OC-10a part 1b (apps/worker/src/photo-model/glb.ts at ab916d3e), unchanged. */
async function referenceGlb(blueprint: Blueprint, build: BlueprintBuild, textures: BlueprintTextures = {}): Promise<Buffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const texture = textures.front ? doc.createTexture('front-photo').setImage(new Uint8Array(textures.front)).setMimeType('image/jpeg') : null;
  const materials = new Map<string, Material>();
  const materialOf = (id: string, photo: boolean): Material => {
    const key = `${id}:${photo && texture ? 'photo' : 'plain'}`;
    const known = materials.get(key);
    if (known) return known;
    const index = blueprint.materials.findIndex((m) => m.id === id);
    const source = blueprint.materials[index]!;
    const look = MATERIAL_LOOKS[source.preset];
    const [r, g, b] = linearFromHex(source.color);
    const material = doc
      .createMaterial(`${source.preset}_${index}${photo && texture ? '_photo' : ''}`)
      .setMetallicFactor(look.metallic)
      .setRoughnessFactor(look.roughness)
      .setBaseColorFactor([r, g, b, look.alpha])
      .setAlphaMode(look.alpha < 1 ? 'BLEND' : 'OPAQUE');
    const swatch = photo ? undefined : textures.swatches?.get(id);
    if (photo && texture) material.setBaseColorTexture(texture).setBaseColorFactor([1, 1, 1, 1]);
    else if (swatch) {
      material
        .setBaseColorTexture(doc.createTexture(`swatch-${index}`).setImage(new Uint8Array(swatch.jpeg)).setMimeType('image/jpeg'))
        .setBaseColorFactor([1, 1, 1, look.alpha]);
    }
    materials.set(key, material);
    return material;
  };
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

const jpeg = (colour: string, size: number) => sharp({ create: { width: size, height: size, channels: 3, background: colour } }).jpeg().toBuffer();
const repeat = { count: 1, step: { x: 0, y: 0, z: 0 } };
/** The worked example with a front that takes the photo, a ring, a panel of cords and a glass shelf: many groups and materials (the builder's indices are always 32-bit). */
const DRAFT = {
  ...BLUEPRINT_EXAMPLE_DRAFT,
  materials: [...BLUEPRINT_EXAMPLE_DRAFT.materials, { id: 'rope', preset: 'fabric', color: '#8e8577', sample: null, swatch: null }, { id: 'pane', preset: 'glass_clear', color: '#dfe8ea', sample: null, swatch: null }],
  fronts: [{ ...BLUEPRINT_EXAMPLE_DRAFT.fronts[0], photo: true }, ...BLUEPRINT_EXAMPLE_DRAFT.fronts.slice(1)],
  frontPhoto: { photo: 0, topLeft: { x: 0.25, y: 0.1 }, topRight: { x: 0.75, y: 0.1 }, bottomRight: { x: 0.75, y: 0.9 }, bottomLeft: { x: 0.25, y: 0.9 } },
  rings: [{ id: 'hoop', role: 'frame', centre: { x: 750, y: 1200, z: 300 }, normal: { x: 0, y: 0, z: 1 }, radius: 300, tube: 15, ellipse: 1, arcStart: 0, arcEnd: 360, material: 'rope', mirror: 'none', repeat }],
  panels: [
    { id: 'seat', role: 'panel', ring: 'hoop', centre: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 0 }, halfWidth: 0, halfHeight: 0, thickness: 0, fill: { kind: 'cords', layout: 'radial', count: 12, cordRadius: 3, angle: 0, hub: 0, sag: 0, hubRadius: 30, dome: 0 }, material: 'rope', mirror: 'none', repeat },
    { id: 'shelf', role: 'top', ring: null, centre: { x: 750, y: 300, z: 300 }, normal: { x: 0, y: 1, z: 0 }, halfWidth: 200, halfHeight: 200, thickness: 20, fill: { kind: 'solid', layout: 'parallel', count: 0, cordRadius: 0, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 0 }, material: 'pane', mirror: 'none', repeat },
  ],
};

describe('OC-10a part 1b: the same GLB bytes as before the move', () => {
  it('stores the worked example exactly as the worker did before the build moved to the package', async () => {
    const out = await buildPhotoModel(BLUEPRINT_EXAMPLE_DRAFT, SIZE, [], { colour: 'stated', frontPhoto: false, swatch: false, render: null });
    expect(out.report).toMatchObject({ ok: true, bytes: 17320, validation: [] });
    // Recorded from `buildPhotoModel` at ab916d3e, before the move, on an arm64 Mac. The bytes hold float32 coordinates
    // worked out with sin and cos, whose last bit differs between arm64 and x64 builds of V8: on the x64 CI runner the
    // same build has the same length and another digest (first seen in mirror run of 1b4f2e0c). So the recorded digest
    // is held only where it was recorded; the length above and the hand-written-file comparison below hold everywhere.
    if (process.arch === 'arm64') expect(sha(out.glb!)).toBe('c24c9cc910867012a693cfb71339fa856f8535e122900d828677f3f9d8711d5d');
    expect(Object.keys(out.report)).toEqual(['ok', 'notes', 'issues', 'colours', 'frontPhoto', 'swatches', 'triangles', 'bytes', 'bounds', 'validation', 'closeups', 'ms']);
  });

  it('writes, by hand, the file glTF-Transform wrote: plain, with a front photo, with tiles, with both', async () => {
    const { blueprint } = blueprintFromDraft(DRAFT, SIZE);
    const build = buildBlueprint(blueprint!, SIZE);
    expect(build.groups.length).toBeGreaterThan(4);
    expect(build.groups.some((group) => group.photo)).toBe(true);
    const front = await jpeg('#e0d8c8', 64);
    const swatches = new Map([
      ['body', { jpeg: await jpeg('#8a6a4a', 32), repeat: 0.4 }],
      // An odd length, so the images' padding is exercised; a repeat that does not divide evenly in floats.
      ['rope', { jpeg: Buffer.concat([await jpeg('#8e8577', 16), Buffer.from([0])]), repeat: 0.016 }],
      ['pane', { jpeg: await jpeg('#dfe8ea', 8), repeat: 1.3 }],
    ]);
    const cases: Record<string, BlueprintTextures> = { plain: {}, front: { front }, tiles: { swatches }, both: { front, swatches } };
    for (const [name, textures] of Object.entries(cases)) {
      const reference = await referenceGlb(blueprint!, build, textures);
      // Apart from who it says wrote it, the file is the same, byte for byte.
      expect(sha(blueprintGlb(blueprint!, build, textures, GLTF_TRANSFORM)), name).toBe(sha(reference));
      // As the package writes it, the file says who wrote it, and is otherwise the same length and layout.
      const own = blueprintGlb(blueprint!, build, textures);
      expect(own.toString('latin1', 20, 120)).toContain(`"generator":"${GLB_GENERATOR}"`);
      // What the worker stores of it (read, normalised, written by glTF-Transform, which names itself) is the same file.
      expect(sha(await writeGlb(await normalizeGlb(await readGlb(own)))), `${name}, normalised`).toBe(sha(await writeGlb(await normalizeGlb(await readGlb(reference)))));
    }
  });

  it('builds through the wrapper what the old pipeline stored for the same draft and photo', async () => {
    // Not one flat colour: normalising turns a texture of a single colour into a colour factor.
    const pixels = Buffer.alloc(400 * 500 * 3);
    for (let i = 0; i < 400 * 500; i++) pixels.fill(96 + ((i % 400) + Math.floor(i / 400)) % 128, i * 3, i * 3 + 3);
    const photo = await sharp(pixels, { raw: { width: 400, height: 500, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
    const out = await buildPhotoModel(DRAFT, SIZE, [photo], { colour: 'stated', frontPhoto: true, swatch: true, render: null });
    expect(out.report).toMatchObject({ ok: true, frontPhoto: 'used' });
    // The old pipeline, with the texture the build put into the file: the same bytes.
    const stored = await readGlb(out.glb!);
    const texture = stored.getRoot().listTextures()[0]!.getImage()!;
    const { blueprint } = blueprintFromDraft(DRAFT, SIZE);
    const reference = await referenceGlb(blueprint!, buildBlueprint(blueprint!, SIZE), { front: Buffer.from(texture) });
    expect(sha(out.glb!)).toBe(sha(await writeGlb(await normalizeGlb(await readGlb(reference)))));
  });
});
