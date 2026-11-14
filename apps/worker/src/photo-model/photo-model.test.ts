import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from '@keyif/scene-engine/blueprint';
import { buildParametricBox, inspectGlb, readGlb, writeGlb } from '../glb.js';
import { buildPhotoModel, tubeMaterials } from './build.js';
import { linearFromHex } from './glb.js';
import { pickSpread, prepareProduct, readPrepared, readProductSpec, sharpness } from './prepare.js';
import { rectifyQuad, sampleColour, unitSquareTo, usableQuad, type Quad } from './rectify.js';
import { compareMasks, renderViews, silhouetteScore, VIEW_NAMES } from './render.js';
import { contactSheet } from './sheet.js';
import { swatchTile } from './swatch.js';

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
const PLAIN = { colour: 'stated', frontPhoto: false, swatch: true, render: null } as const;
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
    // A front photo that no part asks for is reported as such, and is not carried in the blueprint.
    const nobody = await buildPhotoModel({ ...BLUEPRINT_EXAMPLE_DRAFT, frontPhoto: FRONT_PHOTO }, SIZE, [await photo()], { ...PLAIN, frontPhoto: true });
    expect(nobody.report).toMatchObject({ ok: true, frontPhoto: 'unused' });
    expect(nobody.blueprint!.frontPhoto).toBeNull();
    expect((await readGlb(nobody.glb!)).getRoot().listTextures()).toHaveLength(0);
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

describe('OC-01 swatch', () => {
  /** A photo with vertical stripes, brighter towards the right: a pattern under uneven light. */
  const striped = () => {
    const w = 400, h = 300;
    const pixels = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const value = (Math.floor(x / 10) % 2 ? 150 : 110) * (0.7 + (0.6 * x) / w);
      pixels.fill(Math.round(value), (y * w + x) * 3, (y * w + x) * 3 + 3);
    }
    return sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  };
  const raw = async (jpeg: Buffer) => (await sharp(jpeg).raw().toBuffer({ resolveWithObject: true }));

  it('makes a seamless tile in the material\'s own colour, with the light evened out and the real scale kept', async () => {
    const tile = (await swatchTile(await striped(), [0.25, 0, 0.75, 1], 0.4, false, '#8a6a4a'))!;
    const { data, info } = await raw(tile.jpeg);
    expect([info.width, info.height]).toEqual([512, 512]);
    // The patch is 200 px wide and 300 high in the photo: its 200 px square is 0.4 m, and the tile holds it twice.
    expect(tile.repeat).toBeCloseTo(0.8, 6);
    const column = (x: number) => { let sum = 0; for (let y = 0; y < 512; y++) sum += data[(y * 512 + x) * 3]!; return sum / 512; };
    const mean = (c: number) => { let sum = 0; for (let i = c; i < data.length; i += 3) sum += data[i]!; return sum / (512 * 512); };
    // The mean is the material's colour, not the photo's grey.
    expect(Math.abs(mean(0) - 0x8a)).toBeLessThan(4);
    expect(Math.abs(mean(2) - 0x4a)).toBeLessThan(4);
    // Mirrored: the two halves answer each other, so the tile meets itself at every edge.
    for (const x of [3, 40, 120, 200]) expect(Math.abs(column(x) - column(511 - x))).toBeLessThan(3);
    // The gradient is gone: the left and the right quarter of one half are equally bright on average.
    const band = (from: number, to: number) => { let sum = 0; for (let x = from; x < to; x++) sum += column(x); return sum / (to - from); };
    expect(Math.abs(band(0, 60) - band(190, 250))).toBeLessThan(6);
    // The stripes are still there.
    expect(Math.max(...Array.from({ length: 256 }, (_, x) => column(x))) - Math.min(...Array.from({ length: 256 }, (_, x) => column(x)))).toBeGreaterThan(15);
  });

  it('turns the pattern a quarter when asked, and refuses a patch too small to repeat', async () => {
    const turned = (await swatchTile(await striped(), [0.25, 0, 0.75, 1], 0.4, true, '#8a6a4a'))!;
    const { data } = await raw(turned.jpeg);
    const row = (y: number) => { let sum = 0; for (let x = 0; x < 512; x++) sum += data[(y * 512 + x) * 3]!; return sum / 512; };
    const rows = Array.from({ length: 256 }, (_, y) => row(y));
    // Vertical stripes became horizontal: rows differ, columns no longer do.
    expect(Math.max(...rows) - Math.min(...rows)).toBeGreaterThan(15);
    expect(await swatchTile(await striped(), [0.4, 0.4, 0.5, 0.5], 0.1, false, '#8a6a4a')).toBeNull();
  });

  it('keeps a light colour: the pattern is toned down instead of clipping at white', async () => {
    for (const [colour, level] of [['#f0ece4', 0xf0], ['#ffffff', 0xff]] as const) {
      const { data } = await raw((await swatchTile(await striped(), [0.25, 0, 0.75, 1], 0.4, false, colour))!.jpeg);
      let sum = 0, low = 255;
      for (let i = 0; i < data.length; i += 3) { sum += data[i]!; low = Math.min(low, data[i]!); }
      // Before, the bright stripes clipped and the mean fell 11 levels short of #f0ece4.
      expect(Math.abs(sum / (512 * 512) - level)).toBeLessThan(4);
      // Below white there is room for a faint pattern; pure white has none.
      if (level < 0xff) expect(level - low).toBeGreaterThan(8);
    }
  });

  it('wraps a tile for a tube without mirroring it: one patch across, its edges meeting, its slant kept', async () => {
    /** Stripes slanting down to the right, as the wraps of a rope round a hoop. */
    const slanted = () => {
      const w = 400, h = 300;
      const pixels = Buffer.alloc(w * h * 3);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels.fill(Math.floor((x + y) / 12) % 2 ? 150 : 100, (y * w + x) * 3, (y * w + x) * 3 + 3);
      return sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    };
    const tile = (await swatchTile(await slanted(), [0.25, 0, 0.75, 1], 0.4, false, '#8a6a4a', 'wrap'))!;
    const { data, info } = await raw(tile.jpeg);
    expect([info.width, info.height]).toEqual([256, 256]);
    // The tile holds the 0.4 m square once across.
    expect(tile.repeat).toBeCloseTo(0.4, 6);
    const at = (x: number, y: number) => data[(y * 256 + x) * 3]!;
    let sum = 0;
    for (let i = 0; i < data.length; i += 3) sum += data[i]!;
    expect(Math.abs(sum / (256 * 256) - 0x8a)).toBeLessThan(5);
    // Its left edge continues its right edge and its top its bottom, as when it repeats.
    let seam = 0, across = 0;
    for (let k = 0; k < 256; k++) {
      seam += Math.abs(at(0, k) - at(255, k)) + Math.abs(at(k, 0) - at(k, 255));
      across += Math.abs(at(0, k) - at(128, k)) + Math.abs(at(k, 0) - at(k, 128));
    }
    expect(seam / 512).toBeLessThan(across / 512 / 2);
    // In its middle the stripes still slant one way: along the slant the colour holds, across it it changes.
    let along = 0, against = 0;
    for (let k = -20; k <= 20; k++) {
      along += Math.abs(at(128 + k, 128 - k) - at(128, 128));
      against += Math.abs(at(128 + k, 128 + k) - at(128, 128));
    }
    expect(along).toBeLessThan(against / 2);
  });

  it('wraps the tiles of materials that are only rings or cords, and mirrors every other', async () => {
    const swatch = { photo: 0, left: 0.25, top: 0, right: 0.75, bottom: 1, widthMm: 400, quarterTurn: false };
    const repeat = { count: 1, step: { x: 0, y: 0, z: 0 } };
    const draft = {
      ...BLUEPRINT_EXAMPLE_DRAFT,
      materials: [...BLUEPRINT_EXAMPLE_DRAFT.materials.map((m) => (m.id === 'body' ? { ...m, swatch } : m)), { id: 'rope', preset: 'fabric', color: '#8e8577', sample: null, swatch }, { id: 'cane', preset: 'wood_matte', color: '#a07850', sample: null, swatch }],
      rings: [{ id: 'hoop', role: 'frame', centre: { x: 750, y: 1200, z: 300 }, normal: { x: 0, y: 0, z: 1 }, radius: 300, tube: 15, ellipse: 1, arcStart: 0, arcEnd: 360, material: 'rope', mirror: 'none', repeat }],
      panels: [
        { id: 'seat', role: 'panel', ring: 'hoop', centre: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 0 }, halfWidth: 0, halfHeight: 0, thickness: 0, fill: { kind: 'cords', layout: 'radial', count: 12, cordRadius: 3, angle: 0, hub: 0, sag: 0, hubRadius: 30, dome: 0 }, material: 'rope', mirror: 'none', repeat },
        { id: 'top', role: 'top', ring: null, centre: { x: 750, y: 300, z: 300 }, normal: { x: 0, y: 1, z: 0 }, halfWidth: 200, halfHeight: 200, thickness: 20, fill: { kind: 'woven', layout: 'parallel', count: 10, cordRadius: 3, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 0 }, material: 'cane', mirror: 'none', repeat },
      ],
    };
    const blueprint = (await buildPhotoModel(draft, SIZE, [], { ...PLAIN, swatch: false })).blueprint!;
    expect([...tubeMaterials(blueprint)].sort()).toEqual(['cane', 'rope']);
    // The same material on a box as well keeps its mirrored tile.
    const shared = { ...blueprint, boxes: [...blueprint.boxes, { ...blueprint.boxes[0]!, id: 'block', material: 'rope' }] };
    expect([...tubeMaterials(shared)]).toEqual(['cane']);
    const out = await buildPhotoModel(draft, SIZE, [await striped()], PLAIN);
    const sizes = Object.fromEntries(
      (await readGlb(out.glb!)).getRoot().listMaterials().filter((m) => m.getBaseColorTexture()).map((m) => [m.getName(), m.getBaseColorTexture()!.getSize()![0]]),
    );
    expect(sizes).toEqual({ melamine_0: 512, fabric_4: 256, wood_matte_5: 256 });
    expect(out.report.swatches.find((s) => s.material === 'rope')).toMatchObject({ outcome: 'used', repeat: 0.4 });
  });

  it('reads a greyscale photo', async () => {
    const grey = await sharp(await striped()).greyscale().jpeg().toBuffer();
    const tile = await swatchTile(grey, [0.25, 0, 0.75, 1], 0.4, false, '#8a6a4a');
    expect((await sharp(tile!.jpeg).metadata()).channels).toBe(3);
  });

  it('puts the tile on the material at its real scale, and never on a reflective one', async () => {
    const swatch = { photo: 0, left: 0.25, top: 0, right: 0.75, bottom: 1, widthMm: 400, quarterTurn: false };
    const draft = { ...BLUEPRINT_EXAMPLE_DRAFT, materials: BLUEPRINT_EXAMPLE_DRAFT.materials.map((m) => ({ ...m, swatch })) };
    const out = await buildPhotoModel(draft, SIZE, [await striped()], PLAIN);
    expect(out.report.swatches.map((s) => [s.material, s.outcome])).toEqual([['body', 'used'], ['mirror', 'reflective'], ['handle', 'reflective'], ['plinth', 'used']]);
    expect(out.report.swatches[0]).toMatchObject({ repeat: 0.8, photoColour: expect.stringMatching(/^#[0-9a-f]{6}$/) });
    expect(out.report.validation).toEqual([]);
    const doc = await readGlb(out.glb!);
    const body = doc.getRoot().listMaterials().find((m) => m.getName() === 'melamine_0')!;
    expect(body.getBaseColorTexture()!.getSize()).toEqual([512, 512]);
    expect(body.getBaseColorFactor()).toEqual([1, 1, 1, 1]);
    expect(doc.getRoot().listMaterials().find((m) => m.getName() === 'mirror_1')!.getBaseColorTexture()).toBeNull();
    // UVs are in tiles: the 1.5 m wide body spans 1.5 / 0.8 repeats.
    const prim = doc.getRoot().listMeshes()[0]!.listPrimitives().find((p) => p.getMaterial() === body)!;
    const uv = prim.getAttribute('TEXCOORD_0')!.getArray()!;
    expect(Math.max(...Array.from({ length: uv.length / 2 }, (_, i) => uv[i * 2]!))).toBeCloseTo(1.5 / 0.8, 4);
    // Switched off, the same draft is plain.
    const plain = await buildPhotoModel(draft, SIZE, [await striped()], { ...PLAIN, swatch: false });
    expect(plain.report.swatches.every((s) => s.outcome === 'off')).toBe(true);
    expect((await readGlb(plain.glb!)).getRoot().listTextures()).toHaveLength(0);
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
