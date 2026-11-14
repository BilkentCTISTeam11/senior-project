import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE, blueprintFromDraft, buildBlueprint } from '@keyif/scene-engine/blueprint';
import { buildPhotoModelGlb } from './build.js';
import { ALL_ON, RICH_DRAFT, fronted, parseGlb, striped } from './fixtures.testutil.js';
import { GLB_GENERATOR, blueprintGlb } from './glb.js';
import { cropPhoto, composeLook, rendersSheet, LOOK_CELL_PX } from './looks.js';
import { MAX_PHOTO_PIXELS, decodePhoto, photoDecoder } from './photos.js';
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
    // A greyscale photo used to be read with three-channel offsets into one-channel data.
    const sample = await sampleColour(grey, 0.5, 0.5);
    expect(sample.hex.slice(1, 3)).toBe(sample.hex.slice(3, 5));
  });

  it('refuses a photo with more pixels than a stored photo can have', async () => {
    const side = Math.ceil(Math.sqrt(MAX_PHOTO_PIXELS)) + 8;
    const huge = await sharp({ create: { width: side, height: side, channels: 3, background: '#808080' } }).png({ compressionLevel: 1 }).toBuffer();
    await expect(decodePhoto(huge)).rejects.toThrow(/pixel limit/i);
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
