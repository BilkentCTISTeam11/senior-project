import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from '@keyif/scene-engine/blueprint';
import { buildParametricBox, inspectGlb, readGlb, writeGlb } from '../glb.js';
import { buildPhotoModel } from './build.js';
import { linearFromHex } from './glb.js';
import { pickSpread, prepareProduct, readPrepared, readProductSpec, sharpness } from './prepare.js';
import { rectifyQuad, sampleColour, unitSquareTo, usableQuad, type Quad } from './rectify.js';
import { compareMasks, renderViews, silhouetteScore, VIEW_NAMES } from './render.js';
import { contactSheet } from './sheet.js';

const flat = (colour: string, width = 64, height = 64) =>
  sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer();
/** A grey photo with an off-white rectangle occupying x 25-75 %, y 10-90 %. */
const photo = () =>
  sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500"><rect width="400" height="500" fill="#808080"/><rect x="100" y="50" width="200" height="400" fill="#e0d8c8"/></svg>',
    ),
  )
    .jpeg({ quality: 95 })
    .toBuffer();
const PLAIN = { colour: 'stated', frontPhoto: false, render: null } as const;
const FRONT_PHOTO = { photo: 0, topLeft: { x: 0.25, y: 0.1 }, topRight: { x: 0.75, y: 0.1 }, bottomRight: { x: 0.75, y: 0.9 }, bottomLeft: { x: 0.25, y: 0.9 } };

describe('OC-01 rectify', () => {
  it('maps the unit square onto a quad and refuses unusable quads', () => {
    const quad: Quad = [[0.2, 0.1], [0.8, 0.2], [0.9, 0.9], [0.1, 0.8]];
    const map = unitSquareTo(quad)!;
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
    corners.forEach(([u, v], i) => {
      const [x, y] = map(u, v);
      expect(x).toBeCloseTo(quad[i]![0], 9);
      expect(y).toBeCloseTo(quad[i]![1], 9);
    });
    expect(usableQuad(quad)).toBe(true);
    // Counter-clockwise, bow-tie, collinear and tiny quads are refused.
    expect(usableQuad([quad[0], quad[3], quad[2], quad[1]])).toBe(false);
    expect(usableQuad([quad[0], quad[2], quad[1], quad[3]])).toBe(false);
    expect(usableQuad([[0, 0], [0.5, 0], [1, 0], [0, 1]])).toBe(false);
    expect(usableQuad([[0.5, 0.5], [0.51, 0.5], [0.51, 0.51], [0.5, 0.51]])).toBe(false);
  });

  it('straightens the marked region of a photo', async () => {
    const out = await rectifyQuad(await photo(), [[0.25, 0.1], [0.75, 0.1], [0.75, 0.9], [0.25, 0.9]], 100, 200);
    const { data, info } = await sharp(out!).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([100, 200]);
    // Away from the JPEG edge ringing, every pixel is the rectangle's colour.
    for (const [x, y] of [[10, 10], [50, 100], [90, 190]] as const) {
      const pixel = [...data.subarray((y * 100 + x) * 3, (y * 100 + x) * 3 + 3)];
      [0xe0, 0xd8, 0xc8].forEach((channel, c) => expect(Math.abs(pixel[c]! - channel)).toBeLessThanOrEqual(4));
    }
    expect(await rectifyQuad(await photo(), [[0, 0], [0, 1], [1, 1], [1, 0]], 10, 10)).toBeNull();
  });

  it('samples a flat colour and reports a busy patch', async () => {
    const image = await photo();
    const inside = await sampleColour(image, 0.5, 0.5);
    expect(inside.spread).toBeLessThan(3);
    expect(parseInt(inside.hex.slice(1, 3), 16)).toBeGreaterThan(0xd8);
    const edge = await sampleColour(image, 0.25, 0.5);
    expect(edge.spread).toBeGreaterThan(20);
  });
});

describe('OC-01 photo-model GLB', () => {
  it('converts sRGB hex to linear factors', () => {
    expect(linearFromHex('#000000')).toEqual([0, 0, 0]);
    expect(linearFromHex('#ffffff')).toEqual([1, 1, 1]);
    expect(linearFromHex('#808080')[0]).toBeCloseTo(0.2159, 3);
  });

  it('builds the worked example into a normalised GLB that passes validation at the declared size', async () => {
    const out = await buildPhotoModel(BLUEPRINT_EXAMPLE_DRAFT, SIZE, [await photo()], PLAIN);
    expect(out.report).toMatchObject({ ok: true, notes: [], issues: [], validation: [], frontPhoto: 'none', triangles: 348 });
    expect(out.report.colours[0]).toMatchObject({ material: 'body', stated: '#e9e4da', used: 'stated' });
    expect(out.report.colours[0]!.sampled).not.toBeNull();
    expect(out.report.colours[1]).toMatchObject({ material: 'mirror', sampled: null, used: 'stated' });
    expect(out.report.bytes).toBe(out.glb!.length);
    const doc = await readGlb(out.glb!);
    const facts = await inspectGlb(doc);
    expect(facts).toMatchObject({ triangleCount: 348, hasDefaultScene: true, primitivesWithoutNormals: 0 });
    // Names are the preset and a number, so no id of the model's can read as glass to the editor.
    const materials = doc.getRoot().listMaterials();
    expect(materials.map((m) => m.getName())).toEqual(['melamine_0', 'mirror_1', 'metal_brushed_2', 'melamine_3']);
    expect(materials[1]!.getMetallicFactor()).toBe(1);
    expect(doc.getRoot().listTextures()).toHaveLength(0);
  });

  it('measures a colour in the photo only when asked, and never for a mirror', async () => {
    const draft = {
      ...BLUEPRINT_EXAMPLE_DRAFT,
      materials: BLUEPRINT_EXAMPLE_DRAFT.materials.map((m) => ({ ...m, sample: { photo: 0, x: 0.5, y: 0.5 } })),
    };
    const out = await buildPhotoModel(draft, SIZE, [await photo()], { ...PLAIN, colour: 'sampled' });
    expect(out.report.colours.map((c) => [c.material, c.used])).toEqual([['body', 'sampled'], ['mirror', 'stated'], ['handle', 'sampled'], ['plinth', 'sampled']]);
    expect(parseInt(out.blueprint!.materials[0]!.color.slice(1, 3), 16)).toBeGreaterThan(0xd8);
    // A sample on an edge is not a flat colour and is not used.
    const busy = { ...draft, materials: draft.materials.map((m) => ({ ...m, sample: { photo: 0, x: 0.25, y: 0.5 } })) };
    expect((await buildPhotoModel(busy, SIZE, [await photo()], { ...PLAIN, colour: 'sampled' })).report.colours.every((c) => c.used === 'stated')).toBe(true);
  });

  it('puts the rectified front photo on matte fronts only when the option is on', async () => {
    const draft = { ...BLUEPRINT_EXAMPLE_DRAFT, fronts: [{ ...BLUEPRINT_EXAMPLE_DRAFT.fronts[0], photo: true }], frontPhoto: FRONT_PHOTO };
    const off = await buildPhotoModel(draft, SIZE, [await photo()], PLAIN);
    expect(off.report).toMatchObject({ ok: true, frontPhoto: 'off', issues: [] });
    expect((await readGlb(off.glb!)).getRoot().listTextures()).toHaveLength(0);

    const on = await buildPhotoModel(draft, SIZE, [await photo()], { ...PLAIN, frontPhoto: true });
    expect(on.report).toMatchObject({ ok: true, frontPhoto: 'used', validation: [] });
    expect(on.report.issues.map((i) => i.code)).toEqual(['PHOTO_ON_REFLECTIVE']);
    const doc = await readGlb(on.glb!);
    const textured = doc.getRoot().listMaterials().filter((m) => m.getBaseColorTexture());
    expect(textured.map((m) => m.getName())).toEqual(['melamine_0_photo']);
    const size = doc.getRoot().listTextures()[0]!.getSize()!;
    expect(size).toEqual([Math.round((1024 * 1.5) / 2.1), 1024]);
    // A photo index that does not exist leaves a complete untextured model.
    const missing = await buildPhotoModel({ ...draft, frontPhoto: { ...FRONT_PHOTO, photo: 5 } }, SIZE, [await photo()], { ...PLAIN, frontPhoto: true });
    expect(missing.report).toMatchObject({ ok: true, frontPhoto: 'rejected' });
    expect((await readGlb(missing.glb!)).getRoot().listTextures()).toHaveLength(0);
  });

  it('reports a draft that cannot be built instead of throwing', async () => {
    const bad = await buildPhotoModel({ ...BLUEPRINT_EXAMPLE_DRAFT, materials: [] }, SIZE, [], PLAIN);
    expect(bad.report.ok).toBe(false);
    expect(bad.glb).toBeNull();
    const empty = await buildPhotoModel({ ...BLUEPRINT_EXAMPLE_DRAFT, boxes: [], fronts: [] }, SIZE, [], PLAIN);
    expect(empty.report).toMatchObject({ ok: false, issues: [{ code: 'EMPTY' }] });
  });
});

describe('OC-01 prepare', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'photo-model-test-'));
    await mkdir(join(dir, 'photos'));
    await writeFile(join(dir, 'spec.json'), JSON.stringify({ name: 'Test', category: 'gardirop', width: 1.5, depth: 0.6, height: 2.1 }));
    await writeFile(join(dir, 'photos', 'b.png'), await flat('#336699', 3000, 1000));
    await writeFile(join(dir, 'photos', 'a.jpg'), await photo());
    await writeFile(join(dir, 'photos', 'notes.txt'), 'not a photo');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('writes upright, bounded JPEGs in name order with an index', async () => {
    expect(await readProductSpec(dir)).toMatchObject({ width: 1.5, depth: 0.6, height: 2.1 });
    const index = await prepareProduct(dir, { maxEdge: 1280, max: 12 });
    expect(index).toEqual([
      { file: '00.jpg', source: 'a.jpg', width: 400, height: 500 },
      { file: '01.jpg', source: 'b.png', width: 1280, height: 427 },
    ]);
    const prepared = await readPrepared(dir);
    expect(prepared.images).toHaveLength(2);
    expect((await sharp(prepared.images[1]!).metadata()).format).toBe('jpeg');
    expect(await prepareProduct(dir, { maxEdge: 1280, max: 1 })).toHaveLength(1);
  });

  it('rejects a spec with unknown or impossible fields', async () => {
    await writeFile(join(dir, 'spec.json'), JSON.stringify({ name: 'Test', category: 'x', width: 0, depth: 1, height: 1 }));
    await expect(readProductSpec(dir)).rejects.toThrow();
  });

  it('ranks sharp above blurred and spreads picks over time', async () => {
    const sharpImage = await photo();
    const blurred = await sharp(sharpImage).blur(8).toBuffer();
    expect(await sharpness(sharpImage)).toBeGreaterThan(await sharpness(blurred));
    const frames = [5, 9, 1, 2, 8, 3].map((score, index) => ({ score, index }));
    expect(pickSpread(frames, 3).map((f) => f.index)).toEqual([1, 3, 4]);
    expect(pickSpread(frames, 0)).toEqual([]);
    expect(pickSpread(frames, 10)).toHaveLength(6);
  });
});

describe('OC-01 sheet and masks', () => {
  it('lays images out in rows', async () => {
    const sheet = await contactSheet([[await flat('#ff0000'), await flat('#00ff00')], [], [await flat('#0000ff')]], 100);
    const meta = await sharp(sheet).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([2 * 100 + 3 * 8, 2 * 100 + 3 * 8, 'jpeg']);
  });

  it('measures silhouette overlap on alpha and depth difference on the red channel, in 16 bits', async () => {
    /** A 100 × 100 mask: columns [left, left + width) are solid at `depth` (0..1). */
    const mask = (left: number, width: number, depth: number) => {
      const pixels = new Uint16Array(100 * 100 * 4);
      for (let y = 0; y < 100; y++) {
        for (let x = left; x < left + width; x++) {
          pixels[(y * 100 + x) * 4] = Math.round(depth * 65535);
          pixels[(y * 100 + x) * 4 + 3] = 65535;
        }
      }
      return sharp(pixels, { raw: { width: 100, height: 100, channels: 4 } }).toColourspace('rgb16').png().toBuffer();
    };
    const radius = 1.5;
    expect(await compareMasks(await mask(0, 50, 0.4), await mask(0, 50, 0.4), radius)).toEqual({ iou: 1, depth: 0 });
    const shifted = await compareMasks(await mask(0, 50, 0.4), await mask(25, 50, 0.5), radius);
    expect(shifted.iou).toBeCloseTo(25 / 75, 6);
    // 0.1 of the depth range, which spans two radii.
    expect(shifted.depth).toBeCloseTo(0.1 * 2 * radius, 3);
    expect(await compareMasks(await mask(0, 20, 0.4), await mask(60, 20, 0.4), radius)).toEqual({ iou: 0, depth: null });
  });
});

/**
 * Needs Blender on PATH:
 *   KEYIF_BLENDER_IT=1 pnpm --filter @keyif/worker exec vitest run src/photo-model/photo-model.test.ts
 */
describe.skipIf(process.env.KEYIF_BLENDER_IT !== '1')('OC-01 Blender renders', () => {
  const tmpRoot = join(tmpdir(), 'keyif-photo-model-test');

  it('renders six views that are not blank', async () => {
    const out = await buildPhotoModel(BLUEPRINT_EXAMPLE_DRAFT, SIZE, [await photo()], PLAIN);
    const views = await renderViews(out.glb!, SIZE, { tmpRoot, sizePx: 128, samples: 4 });
    for (const view of VIEW_NAMES) {
      const meta = await sharp(views[view]).metadata();
      expect([meta.width, meta.height]).toEqual([128, 128]);
    }
    // The dark plinth, the pale body and the backdrop differ, and nothing is burnt out.
    const stats = await sharp(views.front).stats();
    expect(stats.channels[0]!.stdev).toBeGreaterThan(10);
    expect(stats.channels[0]!.mean).toBeLessThan(235);
  }, 300_000);

  it('scores a model against a reference: itself, itself turned a quarter, and a shallower box', async () => {
    const out = await buildPhotoModel(BLUEPRINT_EXAMPLE_DRAFT, SIZE, [await photo()], PLAIN);
    const options = { tmpRoot, sizePx: 128 };
    const same = await silhouetteScore(out.glb!, out.glb!, SIZE, options);
    expect(same.iou).toBeGreaterThan(0.99);
    expect(same.frontDepthCm).toBeLessThan(0.3);
    // A plain box of the declared size has the wardrobe's silhouette but not its front: plinth and handles differ.
    expect(same.box.iou).toBeGreaterThan(0.9);
    expect(same.box.frontDepthCm!).toBeGreaterThan(same.frontDepthCm!);

    // The reference is taken as it stands. A model turned a quarter no longer fits it, and one turned back to front
    // keeps its silhouette but not its front: the score must not search for the turn that fits best.
    const turn = async (quaternion: [number, number, number, number]) => {
      const doc = await readGlb(out.glb!);
      doc.getRoot().listNodes()[0]!.setRotation(quaternion);
      return silhouetteScore(await writeGlb(doc), out.glb!, SIZE, options);
    };
    const quarter = await turn([0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    expect(quarter.iou).toBeLessThan(0.8);
    const backwards = await turn([0, 1, 0, 0]);
    expect(backwards.iou).toBeGreaterThan(0.9);
    expect(backwards.iou).toBeLessThan(same.iou);
    expect(backwards.frontDepthCm!).toBeGreaterThan(same.frontDepthCm! + 0.05);
    // The box baseline is the same number whatever model it is reported with.
    expect(backwards.box).toEqual(same.box);

    // Depth is in real units: a box 10 cm shallower at the front, both centred by normalisation, sits 5 cm back.
    const cube = { width: 1, depth: 1, height: 1 };
    const shallow = await silhouetteScore(await buildParametricBox({ width: 1, depth: 0.9, height: 1 }), await buildParametricBox(cube), cube, options);
    expect(shallow.frontDepthCm).toBeCloseTo(5, 0);
    expect(shallow.views.front).toBeGreaterThan(0.99);
    expect(shallow.box).toMatchObject({ frontDepthCm: expect.closeTo(0, 0) });
  }, 600_000);
});
