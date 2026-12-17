import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE, blueprintFromDraft, buildBlueprint } from '@keyif/scene-engine/blueprint';
import { buildPhotoModelGlb } from './build.js';
import { ALL_ON, RICH_DRAFT, fronted, parseGlb, striped } from './fixtures.testutil.js';
import { GLB_GENERATOR, blueprintGlb } from './glb.js';
import { cropPhoto, composeLook, rendersSheet, LOOK_CELL_PX } from './looks.js';
import { HELD_PHOTO_PIXELS, STORED_PHOTO_PIXELS, decodePhoto, photoDecoder } from './photos.js';
import { rectifyDecoded, rectifyQuad, sampleColour, sampleDecoded } from './rectify.js';
import { swatchTile, swatchTileDecoded } from './swatch.js';
import { VIEW_NAMES } from './views.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const PLAIN = { colour: 'stated', frontPhoto: false, swatch: false } as const;

describe('photos: decoded once', () => {
  it('decodes a photo at its first read and lets it go after its last', async () => {
    const photos = [await striped(), await fronted()];
    const decoder = photoDecoder(photos, [0, 0, 1, 0]);
    const first = await decoder.take(0);
    expect(await decoder.take(0)).toBe(first);
    expect(decoder.decodes).toBe(1);
    await decoder.take(1);
    expect(await decoder.take(0)).toBe(first);
    expect(decoder.decodes).toBe(2);
    // Every announced read is spent: a further one decodes again, and is not kept.
    expect(await decoder.take(0)).not.toBe(first);
    expect(decoder.decodes).toBe(3);
    expect(await decoder.take(7)).toBeUndefined();
  });

  it('gives three sRGB channels whatever the file had, upright', async () => {
    const grey = await sharp(await striped()).greyscale().jpeg().toBuffer();
    const withAlpha = await sharp(await striped()).ensureAlpha().png().toBuffer();
    const turned = await sharp(await striped()).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect(await decodePhoto(grey)).toMatchObject({ width: 400, height: 300, channels: 3 });
    expect(await decodePhoto(withAlpha)).toMatchObject({ width: 400, height: 300, channels: 3 });
    expect(await decodePhoto(turned)).toMatchObject({ width: 300, height: 400, channels: 3 });
  });

  it('reads a one-channel greyscale photo as what it shows', async () => {
    // Left half 60, right half 200, stored with one channel.
    const w = 120;
    const h = 90;
    const pixels = Buffer.alloc(w * h);
    for (let i = 0; i < w * h; i++) pixels[i] = i % w < w / 2 ? 60 : 200;
    const grey = await sharp(pixels, { raw: { width: w, height: h, channels: 1 } }).toColourspace('b-w').png().toBuffer();
    expect((await sharp(grey).metadata()).channels).toBe(1);
    expect(await decodePhoto(grey)).toMatchObject({ width: w, height: h, channels: 3 });
    expect(await sampleColour(grey, 0.8, 0.8)).toEqual({ hex: '#c8c8c8', spread: 0 });
    expect(await sampleColour(grey, 0.2, 0.8)).toEqual({ hex: '#3c3c3c', spread: 0 });
    const straight = await rectifyQuad(grey, [[0.6, 0.6], [0.9, 0.6], [0.9, 0.9], [0.6, 0.9]], 16, 16);
    const { data } = await sharp(straight!).raw().toBuffer({ resolveWithObject: true });
    for (const at of [0, 8 * 16 * 3 + 24, 16 * 16 * 3 - 3]) expect(Math.abs(data[at]! - 200)).toBeLessThanOrEqual(3);
  });

  it('refuses a photo with more pixels than a stored photo has, unless the caller allows more', async () => {
    const over = await sharp({ create: { width: 2048, height: 2049, channels: 3, background: '#808080' } }).png({ compressionLevel: 1 }).toBuffer();
    const stored = await sharp({ create: { width: 2048, height: 2048, channels: 3, background: '#808080' } }).png({ compressionLevel: 1 }).toBuffer();
    expect(STORED_PHOTO_PIXELS).toBe(2048 * 2048);
    await expect(decodePhoto(over)).rejects.toThrow(/pixel limit/i);
    expect(await decodePhoto(stored)).toMatchObject({ width: 2048, height: 2048 });
    expect(await decodePhoto(over, { maxPixels: 2576 * 2576 })).toMatchObject({ width: 2048, height: 2049 });
    await expect(decodePhoto(stored, { maxPixels: 1024 * 1024 })).rejects.toThrow(/pixel limit/i);
    // The build takes the same limit as an option; by default it is the stored photo's.
    const draft = { ...BLUEPRINT_EXAMPLE_DRAFT };
    await expect(buildPhotoModelGlb(draft, SIZE, [over], { colour: 'sampled', frontPhoto: false, swatch: false })).rejects.toThrow(/pixel limit/i);
    const allowed = await buildPhotoModelGlb(draft, SIZE, [over], { colour: 'sampled', frontPhoto: false, swatch: false, maxPhotoPixels: 2576 * 2576 });
    expect(allowed.report).toMatchObject({ ok: true, photosDecoded: 1 });
  });

  it('keeps at most so many decoded pixels at one time, and decodes again past that', async () => {
    // Three photos of 400 x 300 = 120 000 pixels each, every one read twice, the first reads before the second ones.
    const photos = [await striped(), await striped(), await striped()];
    const reads = [0, 1, 2, 0, 1, 2];
    const roomy = photoDecoder(photos, reads);
    for (const index of reads) await roomy.take(index);
    expect(roomy.decodes).toBe(3);
    expect(HELD_PHOTO_PIXELS).toBe(4 * 2048 * 2048);
    // Room for two: the third is not kept, and is decoded again at its second read.
    const tight = photoDecoder(photos, reads, { maxHeldPixels: 250_000 });
    let most = 0;
    for (const index of reads) {
      expect(await tight.take(index)).toMatchObject({ width: 400, height: 300 });
      most = Math.max(most, tight.heldPixels);
    }
    expect(tight.decodes).toBe(4);
    expect(most).toBe(240_000);
    expect(tight.heldPixels).toBe(0);
    // No room at all: every read decodes, nothing is ever kept, and the build still comes out the same.
    const none = photoDecoder(photos, reads, { maxHeldPixels: 0 });
    for (const index of reads) await none.take(index);
    expect([none.decodes, none.heldPixels]).toEqual([6, 0]);
    const two = [await striped(), await fronted()];
    const usual = await buildPhotoModelGlb(RICH_DRAFT, SIZE, two, ALL_ON);
    const starved = await buildPhotoModelGlb(RICH_DRAFT, SIZE, two, { ...ALL_ON, maxHeldPixels: 0 });
    expect(sha(starved.glb!)).toBe(sha(usual.glb!));
    expect(starved.report.photosDecoded).toBeGreaterThan(usual.report.photosDecoded);
  });

  it('decodes a JPEG, a PNG or a WebP and nothing else', async () => {
    const base = sharp(await striped());
    for (const file of [await base.clone().jpeg().toBuffer(), await base.clone().png().toBuffer(), await base.clone().webp().toBuffer()]) {
      expect(await decodePhoto(file)).toMatchObject({ width: 400, height: 300, channels: 3 });
    }
    await expect(decodePhoto(await base.clone().tiff().toBuffer())).rejects.toThrow(/JPEG, PNG or WebP.*tiff/);
    await expect(decodePhoto(await base.clone().gif().toBuffer())).rejects.toThrow(/JPEG, PNG or WebP.*gif/);
    await expect(decodePhoto(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'))).rejects.toThrow(/JPEG, PNG or WebP.*svg/);
    await expect(decodePhoto(Buffer.from('not an image'))).rejects.toThrow();
  });

  it('reads the same pixels from a decoded photo as from the file', async () => {
    const photo = await fronted();
    const decoded = await decodePhoto(photo);
    const quad = [[0.25, 0.1], [0.75, 0.1], [0.75, 0.9], [0.25, 0.9]] as const;
    expect(sampleDecoded(decoded, 0.5, 0.5)).toEqual(await sampleColour(photo, 0.5, 0.5));
    expect(sha((await rectifyDecoded(decoded, quad, 100, 200))!)).toBe(sha((await rectifyQuad(photo, quad, 100, 200))!));
    const stripes = await striped();
    const tile = await swatchTileDecoded(await decodePhoto(stripes), [0.25, 0, 0.75, 1], 0.4, false, '#8a6a4a', 'wrap');
    expect(sha(tile!.jpeg)).toBe(sha((await swatchTile(stripes, [0.25, 0, 0.75, 1], 0.4, false, '#8a6a4a', 'wrap'))!.jpeg));
  });
});

describe('buildPhotoModelGlb', () => {
  it('builds the worked example without a photo, a render or a validation', async () => {
    const out = await buildPhotoModelGlb(BLUEPRINT_EXAMPLE_DRAFT, SIZE, [], PLAIN);
    expect(out.report).toMatchObject({ ok: true, issues: [], frontPhoto: 'none', swatches: [], photosDecoded: 0 });
    expect(Object.keys(out.report).sort()).toEqual(['bounds', 'bytes', 'colours', 'frontPhoto', 'issues', 'ms', 'notes', 'ok', 'photosDecoded', 'swatches', 'triangles']);
    expect(out.report.bytes).toBe(out.glb!.byteLength);
    const { json, total } = parseGlb(out.glb!);
    expect(total).toBe(out.glb!.byteLength);
    expect(json.asset).toEqual({ generator: GLB_GENERATOR, version: '2.0' });
    expect(json.images).toBeUndefined();
    // Not normalised: the declared box stands on the floor, centred on the origin, as the builder made it.
    expect(out.report.bounds!.min[1]).toBeCloseTo(0, 6);
  });

  it('decodes each photo once, however many materials read it', async () => {
    const draft = {
      ...RICH_DRAFT,
      // Six materials sample photo 0 and three cut a tile from it; photo 1 gives a sample and the front.
      materials: RICH_DRAFT.materials.map((m) => ({ ...m, sample: m.id === 'body' ? m.sample : { photo: 0, x: 0.3, y: 0.3 } })),
    };
    const out = await buildPhotoModelGlb(draft, SIZE, [await striped(), await fronted()], ALL_ON);
    expect(out.report.colours.filter((c) => c.sampled !== null)).toHaveLength(6);
    expect(out.report.swatches.map((s) => s.outcome)).toEqual(['used', 'used', 'used']);
    expect(out.report.frontPhoto).toBe('used');
    expect(out.report.photosDecoded).toBe(2);
    // A photo nothing reads is not decoded at all, and a photo that is missing is reported, not thrown.
    const none = await buildPhotoModelGlb(draft, SIZE, [], ALL_ON);
    expect(none.report).toMatchObject({ ok: true, photosDecoded: 0, frontPhoto: 'rejected' });
    expect(none.report.swatches.map((s) => s.outcome)).toEqual(['no-photo', 'no-photo', 'no-photo']);
  });

  it('returns plain data, the same for the same input', async () => {
    const photos = [await striped(), await fronted()];
    const a = await buildPhotoModelGlb(RICH_DRAFT, SIZE, photos, ALL_ON);
    const b = await buildPhotoModelGlb(structuredClone(RICH_DRAFT), SIZE, photos.map((p) => new Uint8Array(p)), ALL_ON);
    expect(sha(b.glb!)).toBe(sha(a.glb!));
    const copy = structuredClone({ report: a.report, blueprint: a.blueprint });
    expect(copy).toEqual({ report: a.report, blueprint: a.blueprint });
    expect(JSON.parse(JSON.stringify(a.report))).toEqual(a.report);
  });

  it('reports a draft that cannot be built instead of throwing', async () => {
    const bad = await buildPhotoModelGlb({ ...BLUEPRINT_EXAMPLE_DRAFT, materials: [] }, SIZE, [], PLAIN);
    expect(bad).toMatchObject({ glb: null, blueprint: null, report: { ok: false } });
    expect(bad.report.notes.length).toBeGreaterThan(0);
    const empty = await buildPhotoModelGlb({ ...BLUEPRINT_EXAMPLE_DRAFT, boxes: [], fronts: [] }, SIZE, [], PLAIN);
    expect(empty).toMatchObject({ glb: null, report: { ok: false, bounds: null } });
    expect(empty.blueprint).not.toBeNull();
  });
});

describe('blueprintGlb: the file written by hand', () => {
  it('is a well-formed GLB whose views, accessors and images lie inside its one buffer', async () => {
    const out = await buildPhotoModelGlb(RICH_DRAFT, SIZE, [await striped(), await fronted()], ALL_ON);
    const { json, bin, jsonLength } = parseGlb(out.glb!);
    expect(jsonLength % 4).toBe(0);
    expect(bin.length % 4).toBe(0);
    expect(json.buffers).toHaveLength(1);
    expect(pad4(json.buffers[0].byteLength)).toBe(bin.length);
    for (const view of json.bufferViews) expect(view.byteOffset + view.byteLength).toBeLessThanOrEqual(json.buffers[0].byteLength);
    // Images: the front photo first, then one tile per material that uses one; each is a JPEG where its view says.
    expect(json.images.map((image: { name: string }) => image.name)).toEqual(['front-photo', 'swatch-3', 'swatch-4', 'swatch-5']);
    for (const image of json.images) {
      const view = json.bufferViews[image.bufferView];
      expect(bin.readUInt16BE(view.byteOffset)).toBe(0xffd8);
      expect(view.byteOffset % 8).toBe(0);
    }
    const primitives = json.meshes[0].primitives as { attributes: Record<string, number>; indices: number; material: number }[];
    expect(primitives).toHaveLength(json.materials.length);
    let triangles = 0;
    for (const primitive of primitives) {
      const position = json.accessors[primitive.attributes.POSITION!];
      const view = json.bufferViews[position.bufferView];
      expect(view).toMatchObject({ byteStride: 32, target: 34962, byteLength: position.count * 32 });
      expect(json.accessors[primitive.attributes.NORMAL!]).toMatchObject({ count: position.count, byteOffset: 12 });
      expect(json.accessors[primitive.attributes.TEXCOORD_0!]).toMatchObject({ count: position.count, byteOffset: 24 });
      // min and max are those of the positions actually stored.
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < position.count; i++) {
        for (let k = 0; k < 3; k++) {
          const value = bin.readFloatLE(view.byteOffset + i * 32 + k * 4);
          min[k] = Math.min(min[k]!, value);
          max[k] = Math.max(max[k]!, value);
        }
      }
      expect(position.min).toEqual(min);
      expect(position.max).toEqual(max);
      const indices = json.accessors[primitive.indices];
      const indexView = json.bufferViews[indices.bufferView];
      expect(indexView.target).toBe(34963);
      const width = indices.componentType === 5123 ? 2 : 4;
      for (let i = 0; i < indices.count; i++) {
        const at = indexView.byteOffset + indices.byteOffset + i * width;
        expect(width === 2 ? bin.readUInt16LE(at) : bin.readUInt32LE(at)).toBeLessThan(position.count);
      }
      triangles += indices.count / 3;
    }
    expect(triangles).toBe(out.report.triangles);
    // The photo material has no colour of its own; a tiled one keeps the tile's texture and no colour factor either.
    const named = Object.fromEntries(json.materials.map((m: { name: string }) => [m.name, m]));
    expect(named.melamine_0_photo.pbrMetallicRoughness).toMatchObject({ baseColorTexture: { index: expect.any(Number) } });
    expect(named.melamine_0_photo.pbrMetallicRoughness.baseColorFactor).toBeUndefined();
    expect(json.textures.every((t: { sampler: number }) => t.sampler === 0)).toBe(true);
    expect(json.samplers).toEqual([{ wrapS: 10497, wrapT: 10497 }]);
    expect(json.scene).toBe(0);
  });

  it('divides a tiled group\'s texture coordinates by the tile\'s repeat', () => {
    const { blueprint } = blueprintFromDraft(BLUEPRINT_EXAMPLE_DRAFT, SIZE);
    const build = buildBlueprint(blueprint!, SIZE);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const plain = parseGlb(blueprintGlb(blueprint!, build));
    const tiled = parseGlb(blueprintGlb(blueprint!, build, { swatches: new Map([['body', { jpeg, repeat: 0.5 }]]) }));
    const uv = (file: ReturnType<typeof parseGlb>, vertex: number) => {
      const view = file.json.bufferViews[file.json.accessors[file.json.meshes[0].primitives[0].attributes.TEXCOORD_0].bufferView];
      return [file.bin.readFloatLE(view.byteOffset + vertex * 32 + 24), file.bin.readFloatLE(view.byteOffset + vertex * 32 + 28)];
    };
    // The tiled file lists its image's view first, so its geometry views are one further on; the bytes are compared.
    for (const vertex of [0, 1, 5]) expect(uv(tiled, vertex)).toEqual(uv(plain, vertex).map((value) => Math.fround(value / 0.5)));
    expect(tiled.json.images).toEqual([{ name: 'swatch-0', mimeType: 'image/jpeg', bufferView: 0 }]);
  });
});

describe('blueprintGlb: input it will not write', () => {
  const made = () => {
    const { blueprint } = blueprintFromDraft(BLUEPRINT_EXAMPLE_DRAFT, SIZE);
    return { blueprint: blueprint!, build: buildBlueprint(blueprint!, SIZE) };
  };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  it('throws on no group, an empty group, a vertex that is not a number and an index beyond the vertices', () => {
    const { blueprint, build } = made();
    expect(() => blueprintGlb(blueprint, build)).not.toThrow();
    expect(() => blueprintGlb(blueprint, { ...build, groups: [] })).toThrow(/at least one group/);
    const first = build.groups[0]!;
    const withMesh = (mesh: Partial<typeof first.mesh>) => ({ ...build, groups: [{ ...first, mesh: { ...first.mesh, ...mesh } }, ...build.groups.slice(1)] });
    expect(() => blueprintGlb(blueprint, withMesh({ positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) }))).toThrow(/no whole triangles/);
    expect(() => blueprintGlb(blueprint, withMesh({ indices: new Uint32Array(0) }))).toThrow(/no whole triangles/);
    expect(() => blueprintGlb(blueprint, withMesh({ normals: first.mesh.normals.slice(3) }))).toThrow(/no whole triangles/);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const positions = first.mesh.positions.slice();
      positions[4] = bad;
      expect(() => blueprintGlb(blueprint, withMesh({ positions }))).toThrow(/not a finite number/);
      const uvs = first.mesh.uvs.slice();
      uvs[1] = bad;
      expect(() => blueprintGlb(blueprint, withMesh({ uvs }))).toThrow(/not a finite number/);
    }
    const indices = first.mesh.indices.slice();
    indices[0] = first.mesh.positions.length / 3;
    expect(() => blueprintGlb(blueprint, withMesh({ indices }))).toThrow(/index beyond/);
  });

  it('throws on a tile whose repeat is zero, negative or not a number', () => {
    const { blueprint, build } = made();
    for (const repeat of [0, -0.4, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => blueprintGlb(blueprint, build, { swatches: new Map([['body', { jpeg, repeat }]]) })).toThrow(/no usable repeat/);
    }
    expect(() => blueprintGlb(blueprint, build, { swatches: new Map([['body', { jpeg, repeat: 0.4 }]]) })).not.toThrow();
  });
});

describe('looks: composing in memory', () => {
  it('puts a photo crop beside a render and lays the six views out three by two', async () => {
    const { png, crop, of } = await cropPhoto(await fronted(), { left: 0.25, top: 0.1, right: 0.75, bottom: 0.9 });
    expect(of).toEqual({ width: 400, height: 500 });
    expect(crop.width).toBeGreaterThan(200);
    const look = await sharp(await composeLook(png, await striped())).metadata();
    expect([look.width, look.height]).toEqual([LOOK_CELL_PX * 2, LOOK_CELL_PX]);
    const view = await striped();
    const sheet = await sharp(await rendersSheet(Object.fromEntries(VIEW_NAMES.map((name) => [name, view])) as Record<(typeof VIEW_NAMES)[number], Buffer>)).metadata();
    expect([sheet.width, sheet.height]).toEqual([LOOK_CELL_PX * 3, LOOK_CELL_PX * 2]);
  });
});

function pad4(length: number): number {
  return Math.ceil(length / 4) * 4;
}
