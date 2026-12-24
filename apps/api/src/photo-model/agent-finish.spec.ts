import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transformFileSync } from '@swc/core';
import { Document, NodeIO, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS, type Clearcoat, type Specular } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { pngOf, woodImage } from './__fixtures__/swatch-fixtures';
import { boxUv, dominantAxis, dominantFace, faceTarget, faceUv, finishAgentGlb, grainRuleOf, raisedRepeat, SWATCH_MIN_REPEAT_MM, turnTo, type AgentFinishInput } from './agent-finish';
import { FABRIC_SPECULAR_FACTOR, takesFabricSpecular } from './material-class';
import { runAgentFinish, runMaterialPick } from './photo-model-builder';

const io = () => new NodeIO().registerExtensions(ALL_EXTENSIONS);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** sRGB 0-255 to a linear glTF factor. */
const lin = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const WALNUT: [number, number, number, number] = [lin(125), lin(82), lin(52), 1];

/** A welded box (8 vertices, 12 triangles) per part, centred on x/z and on the floor, metres; materials by name with factors. */
async function boxGlb(parts: { name: string; material: string; colour?: number[]; roughness?: number; size?: [number, number, number] }[]): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  const materials = new Map<string, ReturnType<Document['createMaterial']>>();
  for (const part of parts) {
    let material = materials.get(part.material);
    if (!material) {
      material = doc.createMaterial(part.material).setBaseColorFactor((part.colour ?? [0.5, 0.5, 0.5, 1]) as [number, number, number, number]).setRoughnessFactor(part.roughness ?? 0.6).setMetallicFactor(0);
      materials.set(part.material, material);
    }
    const [w, h, d] = part.size ?? [0.8, 0.5, 0.3];
    const p = new Float32Array([
      -w / 2, 0, -d / 2, w / 2, 0, -d / 2, w / 2, h, -d / 2, -w / 2, h, -d / 2,
      -w / 2, 0, d / 2, w / 2, 0, d / 2, w / 2, h, d / 2, -w / 2, h, d / 2,
    ]);
    const n = new Float32Array(24);
    for (let v = 0; v < 8; v++) {
      const len = Math.hypot(p[v * 3]!, p[v * 3 + 1]! - h / 2, p[v * 3 + 2]!);
      n[v * 3] = p[v * 3]! / len; n[v * 3 + 1] = (p[v * 3 + 1]! - h / 2) / len; n[v * 3 + 2] = p[v * 3 + 2]! / len;
    }
    const idx = new Uint16Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(p).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(n).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer))
      .setMaterial(material);
    scene.addChild(doc.createNode(part.name).setMesh(doc.createMesh(part.name).addPrimitive(prim)));
  }
  return io().writeBinary(doc);
}

/** A flat grid of `side`² quads (2·side² triangles) facing up, 1 m square, material walnut. */
async function gridGlb(side: number, roughness = 0.6): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const count = (side + 1) ** 2;
  const p = new Float32Array(count * 3);
  for (let j = 0; j <= side; j++) for (let i = 0; i <= side; i++) p.set([i / side - 0.5, 0.4, j / side - 0.5], (j * (side + 1) + i) * 3);
  const idx = (count > 65_535 ? new Uint32Array(side * side * 6) : new Uint16Array(side * side * 6));
  let k = 0;
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const a = j * (side + 1) + i;
    idx.set([a, a + side + 1, a + 1, a + 1, a + side + 1, a + side + 2], k);
    k += 6;
  }
  const material = doc.createMaterial('walnut').setBaseColorFactor(WALNUT).setRoughnessFactor(roughness);
  const prim = doc.createPrimitive().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(p).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer)).setMaterial(material);
  doc.createScene().addChild(doc.createNode('top').setMesh(doc.createMesh('top').addPrimitive(prim)));
  return io().writeBinary(doc);
}

const primitivesOf = async (glb: Uint8Array) => {
  const doc = await io().readBinary(glb);
  const byMaterial = (name: string): Primitive[] => doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives()).filter((prim) => prim.getMaterial()?.getName() === name);
  return { doc, byMaterial };
};

let woodPhoto: Buffer;
let shinyPhoto: Buffer;
let bluePhoto: Buffer;
let overviewPhoto: Buffer;
beforeAll(async () => {
  woodPhoto = await pngOf(woodImage(900, 600));
  // An overview photo whose walnut reads (150, 105, 70) in the regions below.
  overviewPhoto = await pngOf(flatImage(1536, 2048, [150, 105, 70]));
  shinyPhoto = await pngOf(woodImage(400, 400, { base: [70, 42, 25], streak: [190, 188, 185], streakShare: 0.2 }));
  bluePhoto = await pngOf(woodImage(400, 400, { base: [60, 80, 150] }));
});
const walnutSwatch = (photo: Uint8Array | null = woodPhoto) => ({ material: 'walnut', photo, region: { x0: 50, y0: 50, x1: 850, y1: 550 }, widthMm: 400 });
const overviewRegion = (region = { x0: 200, y0: 200, x1: 600, y1: 500 }) => ({ material: 'walnut', photo: overviewPhoto, index: 2, region });
/** A raster of one colour. */
function flatImage(width: number, height: number, rgb: [number, number, number]) {
  const data = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) data.set(rgb, p * 3);
  return { data, width, height };
}
/** The first texture's image bytes in a GLB. */
const textureOf = async (glb: Uint8Array): Promise<Uint8Array> => (await io().readBinary(glb)).getRoot().listTextures()[0]!.getImage()!;

describe('OC-17 A4: finishAgentGlb', () => {
  it('OC-21c: a used candidate whose tile is under its minEdge is applied and marked lowResolution; at or over it, or without minEdge (sc-1/sc-2), no mark', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    // The 800 x 500 region makes a 640 x 400 tile (0.8 of it).
    const low = await finishAgentGlb({ glb, swatches: [{ ...walnutSwatch(), minEdge: 700 }], maxBytes: 6 << 20 });
    expect(low.report.swatches[0]).toMatchObject({ code: 'APPLIED', primitives: 1, lowResolution: { edge: 640, min: 700 } });
    const fine = await finishAgentGlb({ glb, swatches: [{ ...walnutSwatch(), minEdge: 640 }], maxBytes: 6 << 20 });
    expect(fine.report.swatches[0]).toMatchObject({ code: 'APPLIED' });
    expect(fine.report.swatches[0]).not.toHaveProperty('lowResolution');
    const old = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 });
    expect(old.report.swatches[0]).not.toHaveProperty('lowResolution');
    // The minimum of the candidate used: a refused first candidate's does not count.
    const second = await finishAgentGlb({ glb, swatches: [{ ...walnutSwatch(bluePhoto), region: { x0: 0, y0: 0, x1: 400, y1: 400 }, minEdge: 2000 }, { ...walnutSwatch(), minEdge: 600 }], maxBytes: 6 << 20 });
    expect(second.report.swatches[0]).toMatchObject({ code: 'APPLIED', candidate: 1 });
    expect(second.report.swatches[0]).not.toHaveProperty('lowResolution');
  });

  it('a GLB with nothing to do comes back as the same bytes', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    const out = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20 });
    expect(out.glb).toBe(glb);
    expect(out.report).toEqual({ clearcoat: [], swatches: [], textureEdge: null, changed: false, error: null });
  });

  it('clearcoat by the F0 rule on a material of roughness ≤ 0.12, never marked required; a matte one is untouched', async () => {
    const glb = await boxGlb([
      { name: 'top', material: 'lacquer', colour: [0.05, 0.03, 0.02, 1], roughness: 0.08 },
      { name: 'edge', material: 'edgeGloss', roughness: 0.12 },
      { name: 'legs', material: 'steel', roughness: 0.4 },
    ]);
    const out = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20 });
    expect(out.report).toMatchObject({ clearcoat: ['lacquer', 'edgeGloss'], changed: true, error: null });
    const { doc } = await primitivesOf(out.glb);
    const byName = new Map(doc.getRoot().listMaterials().map((material) => [material.getName(), material]));
    const coat = byName.get('lacquer')!.getExtension<Clearcoat>('KHR_materials_clearcoat')!;
    expect(coat.getClearcoatFactor()).toBe(1);
    expect(coat.getClearcoatRoughnessFactor()).toBeCloseTo(0.03, 6);
    // OC-22: the base under the coat is at least 0.18 (the owner's reference render).
    expect(byName.get('lacquer')!.getRoughnessFactor()).toBeCloseTo(0.18, 6);
    expect(byName.get('steel')!.getExtension('KHR_materials_clearcoat')).toBeNull();
    expect(byName.get('steel')!.getRoughnessFactor()).toBeCloseTo(0.4, 6);
    const json = JSON.parse(Buffer.from(out.glb.subarray(20, 20 + Buffer.from(out.glb).readUInt32LE(12))).toString('utf8'));
    expect(json.extensionsUsed).toContain('KHR_materials_clearcoat');
    expect(json.extensionsRequired ?? []).toEqual([]);
  });

  it('a swatch: JPEG base colour texture, colour factor white, box UVs on its primitives only, split only along the box edges, one repeat per the tile\'s real size', async () => {
    const glb = await boxGlb([
      { name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 },
      { name: 'legs', material: 'steel', roughness: 0.4, size: [0.05, 0.4, 0.05] },
    ]);
    const out = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 });
    expect(out.report.error).toBeNull();
    const [swatch] = out.report.swatches;
    expect(swatch).toMatchObject({ material: 'walnut', code: 'APPLIED', primitives: 1 });
    expect(swatch!.deltaE!).toBeLessThan(10);
    expect(out.report.textureEdge).toBeLessThanOrEqual(1024);
    const { doc, byMaterial } = await primitivesOf(out.glb);
    const walnut = doc.getRoot().listMaterials().find((material) => material.getName() === 'walnut')!;
    expect(walnut.getBaseColorFactor()).toEqual([1, 1, 1, 1]);
    const texture = walnut.getBaseColorTexture()!;
    expect(texture.getMimeType()).toBe('image/jpeg');
    expect(walnut.getBaseColorTextureInfo()!.getWrapS()).toBe(10497);
    expect((await sharp(Buffer.from(texture.getImage()!)).metadata()).format).toBe('jpeg');
    const [top] = byMaterial('walnut');
    const [legs] = byMaterial('steel');
    expect(legs!.getAttribute('TEXCOORD_0')).toBeNull();
    expect(legs!.getAttribute('POSITION')!.getCount()).toBe(8);
    // Each corner of a box touches three axes: 8 corners become 24 vertices, no more (not 36 as an un-indexed box).
    expect(top!.getAttribute('POSITION')!.getCount()).toBe(24);
    expect(top!.getAttribute('NORMAL')!.getCount()).toBe(24);
    const uv = top!.getAttribute('TEXCOORD_0')!;
    expect(uv.getCount()).toBe(24);
    // On the top face (y = 0.5 m) u runs along x: the 800 mm width is 800 / repeat repeats.
    const pos = top!.getAttribute('POSITION')!;
    const topFace: number[][] = [];
    const indices = top!.getIndices()!.getArray()!;
    for (let t = 0; t < indices.length; t += 3) {
      const corners = [0, 1, 2].map((k) => indices[t + k]!);
      if (corners.every((v) => Math.abs(pos.getElement(v, [0, 0, 0])[1]! - 0.5) < 1e-6)) for (const v of corners) topFace.push(uv.getElement(v, [0, 0]));
    }
    expect(topFace.length).toBe(6);
    const us = topFace.map((value) => value[0]!);
    const vs = topFace.map((value) => value[1]!);
    expect(Math.max(...us) - Math.min(...us)).toBeCloseTo(800 / swatch!.repeatMm![0], 3);
    expect(Math.max(...vs) - Math.min(...vs)).toBeCloseTo(300 / swatch!.repeatMm![1], 3);
    // Every index is inside the new attributes.
    expect(Math.max(...indices)).toBeLessThan(24);
  });

  it('box UVs: the axis is the geometric normal\'s largest component, and one repeat is repeatMm', () => {
    expect(dominantAxis([0, 0, 0], [1, 0, 0], [0, 0, 1])).toBe(1);
    expect(dominantAxis([0, 0, 0], [1, 0, 0], [0, 1, 0])).toBe(2);
    expect(dominantAxis([0, 0, 0], [0, 1, 0], [0, 0, 1])).toBe(0);
    expect(boxUv([500, 250, 100], 1, [250, 100])).toEqual([2, 1]);
    expect(boxUv([500, 250, 100], 2, [250, 125])).toEqual([2, -2]);
    expect(boxUv([500, 250, 100], 0, [50, 125])).toEqual([2, -2]);
  });

  it('the guards: a blue swatch for a cream material and a reflective patch keep the flat colour, recorded; the GLB is unchanged', async () => {
    const glb = await boxGlb([{ name: 'seat', material: 'cream', colour: [lin(236), lin(226), lin(204), 1], roughness: 0.8 }, { name: 'top', material: 'walnut', colour: [lin(70), lin(42), lin(25), 1] }]);
    const out = await finishAgentGlb({
      glb, maxBytes: 6 << 20,
      swatches: [
        { material: 'cream', photo: bluePhoto, region: { x0: 0, y0: 0, x1: 400, y1: 400 }, widthMm: 200 },
        { material: 'walnut', photo: shinyPhoto, region: { x0: 0, y0: 0, x1: 400, y1: 400 }, widthMm: 200 },
      ],
    });
    expect(out.report.swatches.map((swatch) => swatch.code)).toEqual(['SWATCH_COLOUR', 'SWATCH_GLARE']);
    expect(out.report.swatches[0]!.deltaE!).toBeGreaterThan(20);
    expect(out.report.swatches[0]).toMatchObject({ candidates: 1, candidate: null, window: false, region: null });
    expect(out.report.swatches[1]!.reflection!).toBeGreaterThan(0.08);
    expect(out.glb).toBe(glb);
    expect(out.report.changed).toBe(false);
  });

  it('a material the GLB lacks and an unreadable photo are recorded and skipped', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT }]);
    const out = await finishAgentGlb({ glb, maxBytes: 6 << 20, swatches: [{ ...walnutSwatch(), material: 'oak' }, walnutSwatch(null)] });
    expect(out.report.swatches.map((swatch) => swatch.code)).toEqual(['SWATCH_NO_MATERIAL', 'SWATCH_UNREADABLE']);
    expect(out.glb).toBe(glb);
  });

  it('texture fixes: up to three swatches of one material are its candidates (the first that passes is used); a fourth is a duplicate', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT }]);
    const out = await finishAgentGlb({
      glb, maxBytes: 6 << 20,
      swatches: [{ ...walnutSwatch(), material: 'oak' }, walnutSwatch(null), { ...walnutSwatch(bluePhoto), region: { x0: 0, y0: 0, x1: 400, y1: 400 } }, walnutSwatch(), walnutSwatch()],
    });
    expect(out.report.swatches.map((swatch) => swatch.code)).toEqual(['SWATCH_NO_MATERIAL', 'SWATCH_DUPLICATE', 'APPLIED']);
    expect(out.report.swatches[2]).toMatchObject({ material: 'walnut', candidates: 3, candidate: 2, window: false, region: { x0: 50, y0: 50, x1: 850, y1: 550 }, primitives: 1 });
    expect(out.report.changed).toBe(true);
  });

  it('texture fixes: the coffee table\'s pedestal (a dim photo of a light champagne paint) keeps its flat colour; the gloss top gets the grain of a clean window', async () => {
    const champagne = [lin(189), lin(171), lin(140), 1];
    const glb = await boxGlb([
      { name: 'pedestal', material: 'paint', colour: champagne, roughness: 0.4 },
      { name: 'top', material: 'lacquer', colour: [lin(86), lin(61), lin(43), 1], roughness: 0.06, size: [0.64, 0.08, 0.64] },
    ]);
    const dim = await pngOf(woodImage(300, 500, { base: [97, 88, 78], amplitude: 0.2 }));
    // The top's rectangle took in the rug (a light band on its left) as well as the grain.
    const top = woodImage(600, 400, { base: [86, 61, 43] });
    for (let y = 0; y < 400; y++) for (let x = 0; x < 200; x++) top.data.set([214, 208, 196], (y * 600 + x) * 3);
    const out = await finishAgentGlb({
      glb, maxBytes: 6 << 20,
      swatches: [
        { material: 'lacquer', photo: await pngOf(top), region: { x0: 0, y0: 0, x1: 600, y1: 400 }, widthMm: 300 },
        { material: 'paint', photo: dim, region: { x0: 0, y0: 0, x1: 300, y1: 500 }, widthMm: 120 },
      ],
    });
    const [lacquer, paint] = out.report.swatches;
    expect(paint).toMatchObject({ material: 'paint', code: 'SWATCH_COLOUR' });
    expect(paint!.deltaL!).toBeLessThan(-22);
    expect(lacquer).toMatchObject({ material: 'lacquer', code: 'APPLIED', window: true, candidate: 0 });
    expect(lacquer!.region!.x0).toBeGreaterThanOrEqual(200);
    expect(out.report.clearcoat).toEqual(['lacquer']);
  });

  it('the same input gives the same bytes (FINISH may run again after a lost lease)', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.1 }]);
    const input: AgentFinishInput = { glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 };
    const [a, b] = [await finishAgentGlb(input), await finishAgentGlb(input)];
    expect(a.report.changed).toBe(true);
    expect(sha(a.glb)).toBe(sha(b.glb));
  });

  it('the size cap: over it the texture is made at 512 px, and dropped when that is over too (clearcoat stays); a 50k-triangle top fits', async () => {
    const glb = await gridGlb(158); // 49 928 triangles
    const noisy = await pngOf(woodImage(1400, 1400, { seed: 3, amplitude: 1.6 }));
    const swatch = { material: 'walnut', photo: noisy, region: { x0: 0, y0: 0, x1: 1400, y1: 1400 }, widthMm: 600 };
    const full = await finishAgentGlb({ glb, swatches: [swatch], maxBytes: 6 << 20 });
    expect(full.report).toMatchObject({ textureEdge: 1024, changed: true });
    expect(full.glb.byteLength).toBeLessThan(6 << 20);
    const half = await finishAgentGlb({ glb, swatches: [swatch], maxBytes: full.glb.byteLength - 1 });
    expect(half.report.textureEdge).toBe(512);
    expect(half.report.swatches[0]).toMatchObject({ code: 'APPLIED', edge: 512 });
    expect(half.glb.byteLength).toBeLessThanOrEqual(full.glb.byteLength - 1);
    // Without the texture the GLB is about the build's own size (its indices are 16-bit already): the texture is dropped.
    const none = await finishAgentGlb({ glb, swatches: [swatch], maxBytes: glb.byteLength + 2000 });
    expect(none.report.swatches[0]).toMatchObject({ code: 'SWATCH_TOO_LARGE', textureBytes: null });
    expect(none.glb).toBe(glb);
    // A glossy top keeps its clearcoat when its texture is dropped.
    const glossyGlb = await gridGlb(158, 0.1);
    const glossy = await finishAgentGlb({ glb: glossyGlb, swatches: [swatch], maxBytes: glossyGlb.byteLength + 2000 });
    expect(glossy.report).toMatchObject({ clearcoat: ['walnut'], textureEdge: null, changed: true, error: null, swatches: [{ code: 'SWATCH_TOO_LARGE' }] });
    expect(glossy.glb.byteLength).toBeLessThanOrEqual(glossyGlb.byteLength + 2000);
    const { doc } = await primitivesOf(glossy.glb);
    expect(doc.getRoot().listTextures()).toHaveLength(0);
    expect(doc.getRoot().listMaterials()[0]!.getExtension('KHR_materials_clearcoat')).not.toBeNull();
    // Over the cap even without textures (never with the real cap, which the build is held to): the build's own bytes, never
    // a larger file that FINISH would refuse as BUILD_TOO_LARGE.
    const over = await finishAgentGlb({ glb: glossyGlb, swatches: [swatch], maxBytes: 1000 });
    expect(over.glb).toBe(glossyGlb);
    expect(over.report).toMatchObject({ changed: false, error: 'GLB_TOO_LARGE', swatches: [{ code: 'SWATCH_TOO_LARGE' }] });
  });

  it('a GLB that cannot be read comes back as it was, with the reason', async () => {
    const glb = new Uint8Array(Buffer.from('glTF but not really'));
    const out = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20 });
    expect(out.glb).toBe(glb);
    expect(out.report.error).toBe('GLB_UNREADABLE');
  });

  it('two materials of one name: the first is the one a swatch and the clearcoat take (one rule)', async () => {
    const glb = await boxGlb([
      { name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 },
      { name: 'shelf', material: 'walnut-2', colour: WALNUT, roughness: 0.05 },
    ]);
    // Rename the second material to the first's name.
    const doc = await io().readBinary(glb);
    doc.getRoot().listMaterials()[1]!.setName('walnut');
    const twin = await io().writeBinary(doc);
    const out = await finishAgentGlb({ glb: twin, swatches: [walnutSwatch()], maxBytes: 6 << 20 });
    expect(out.report).toMatchObject({ clearcoat: [], swatches: [{ code: 'APPLIED', primitives: 1 }] });
    const [first, second] = (await io().readBinary(out.glb)).getRoot().listMaterials();
    expect(first!.getBaseColorTexture()).not.toBeNull();
    expect(second!.getBaseColorTexture()).toBeNull();
    expect(second!.getExtension('KHR_materials_clearcoat')).toBeNull();
  });
});

describe('OC-17 A4: runAgentFinish (the thread)', () => {
  // The real entry is TypeScript, which a thread loads through tsx; these stand-in entries test the thread's handling only.
  const entry = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'finish-thread-'));
    const file = join(dir, 'entry.mjs');
    writeFileSync(file, `import { parentPort } from 'node:worker_threads';\n${body}\n`);
    return file;
  };
  const input = (): AgentFinishInput => ({ glb: new Uint8Array([1, 2, 3]), swatches: [{ material: 'm', photo: new Uint8Array([9]), region: { x0: 0, y0: 0, x1: 1, y1: 1 }, widthMm: 1 }], maxBytes: 10 });

  it('hands over copies (the caller\'s bytes stay whole) and returns the answer', async () => {
    const mine = input();
    const out = await runAgentFinish(mine, { entry: entry(`parentPort.once('message', (m) => parentPort.postMessage({ ok: true, output: { glb: new Uint8Array([...m.glb, m.swatches[0].photo[0]]), report: { changed: true } } }));`) });
    expect([...out.glb]).toEqual([1, 2, 3, 9]);
    expect([...mine.glb]).toEqual([1, 2, 3]);
    expect(mine.swatches[0]!.photo!.byteLength).toBe(1);
  });

  it('ends a thread that does not answer at its time limit (TIMEOUT)', async () => {
    await expect(runAgentFinish(input(), { entry: entry('setInterval(() => {}, 1000);'), timeoutMs: 200 })).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('the real entry, compiled to JavaScript (swc, as the API is built), finishes a GLB in its thread: a dead thread fails here', async () => {
    // Under node_modules so the compiled files find gltf-transform and sharp as the built API does.
    const out = join(__dirname, '..', '..', 'node_modules', '.cache', `oc17-finish-thread-${process.pid}`);
    mkdirSync(out, { recursive: true });
    try {
      for (const name of ['finish-thread', 'agent-finish', 'swatch-tile', 'swatch-grain', 'material-class', 'library-apply', 'library-material', 'material-tint', 'part-frame', 'material-pick', 'region-reach', 'photo-pattern', 'photo-mask', 'material-families', 'metal-tone', 'glass-backing', 'grain-direction']) {
        const { code } = transformFileSync(join(__dirname, `${name}.ts`), {
          jsc: { parser: { syntax: 'typescript' }, target: 'es2022' }, module: { type: 'commonjs' }, swcrc: false,
        });
        writeFileSync(join(out, `${name}.js`), code);
      }
      const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.1 }]);
      const done = await runAgentFinish({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 }, { entry: join(out, 'finish-thread.js'), timeoutMs: 20_000 });
      expect(done.report).toMatchObject({ changed: true, error: null, clearcoat: ['walnut'], swatches: [{ code: 'APPLIED' }] });
      const material = (await io().readBinary(done.glb)).getRoot().listMaterials()[0]!;
      expect(material.getBaseColorTexture()).not.toBeNull();
      // OC-27: the f2 path (B1, B2 and its own module) in the compiled thread as well.
      const f2 = await runAgentFinish({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2' }, { entry: join(out, 'finish-thread.js'), timeoutMs: 20_000 });
      expect(f2.report).toMatchObject({ version: 'f2', error: null, swatches: [{ code: 'APPLIED', grain: { rule: 'WOOD_LONG_AXIS' } }] });
      // OC-30 step 2: the same compiled entry answers a pick.
      const picked = await runMaterialPick({ glb, rows: [], regions: [] }, { entry: join(out, 'finish-thread.js'), timeoutMs: 20_000 });
      expect(picked.picks).toMatchObject([{ material: 'walnut', family: 'walnut', slug: null }]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 30_000);
});

/** Per triangle of a primitive: the sign of its UV area against its winding (the same sign everywhere: no face is mirrored). */
const uvAreaSigns = (prim: Primitive): number[] => {
  const pos = prim.getAttribute('POSITION')!;
  const uv = prim.getAttribute('TEXCOORD_0')!;
  const idx = prim.getIndices()!.getArray()!;
  const signs: number[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => uv.getElement(idx[t + k]!, [0, 0]));
    signs.push(Math.sign((b![0]! - a![0]!) * (c![1]! - a![1]!) - (c![0]! - a![0]!) * (b![1]! - a![1]!)));
    void pos;
  }
  return signs;
};

/**
 * For the face (axis, sign) of the box projection: the world direction along which a streak at `angle` in the tile runs on the
 * face, when the tile is turned by `turn` (the inverse of `faceUv`'s linear map, in tile pixels = mm / mm-per-px).
 */
function streakOnFace(axis: 0 | 1 | 2, sign: 1 | -1, angle: number, turn: number, repeat: [number, number] = [80, 50]): number[] {
  const others = [0, 1, 2].filter((c) => c !== axis) as [number, number];
  const at = (d: number[]) => faceUv(d, axis, sign, repeat, turn);
  const base = at([0, 0, 0]);
  const unit = (c: number) => { const p = [0, 0, 0]; p[c] = 1; return at(p); };
  const [d1, d2] = others.map(unit);
  // Columns: the change of (u * repeat[0], v * repeat[1]) per mm along each in-face world axis.
  const j = [[(d1![0] - base[0]) * repeat[0], (d2![0] - base[0]) * repeat[0]], [(d1![1] - base[1]) * repeat[1], (d2![1] - base[1]) * repeat[1]]];
  const r = (angle * Math.PI) / 180;
  const det = j[0]![0]! * j[1]![1]! - j[0]![1]! * j[1]![0]!;
  const a1 = (Math.cos(r) * j[1]![1]! - Math.sin(r) * j[0]![1]!) / det;
  const a2 = (Math.sin(r) * j[0]![0]! - Math.cos(r) * j[1]![0]!) / det;
  const world = [0, 0, 0];
  world[others[0]] = a1;
  world[others[1]] = a2;
  const len = Math.hypot(...world);
  return world.map((v) => Math.round((v / len) * 1000) / 1000);
}
const FACES: [0 | 1 | 2, 1 | -1][] = [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]];

describe('OC-27 B2 (f2): sign-aware box UVs and the grain rule', () => {
  it('the face\'s sign joins its axis; ties as dominantAxis', () => {
    expect(dominantFace([0, 0, 0], [1, 0, 0], [0, 0, 1])).toEqual({ axis: 1, sign: -1 });
    expect(dominantFace([0, 0, 0], [0, 0, 1], [1, 0, 0])).toEqual({ axis: 1, sign: 1 });
    expect(dominantFace([0, 0, 0], [1, 0, 0], [0, 1, 0])).toEqual({ axis: 2, sign: 1 });
    expect(dominantFace([0, 0, 0], [0, 1, 0], [0, 0, 1])).toEqual({ axis: 0, sign: 1 });
    expect(dominantFace([0, 0, 0], [1, 0, 0], [0, 0, 1]).axis).toBe(dominantAxis([0, 0, 0], [1, 0, 0], [0, 0, 1]));
  });

  it('from outside, every face reads the same way: cross(dP/du, dP/dv) has the same sign against the outward normal on all six (f1: +x, -z and -y are mirrored)', () => {
    const orientation = (uvOf: (p: number[]) => [number, number], axis: 0 | 1 | 2, sign: 1 | -1): number => {
      const others = [0, 1, 2].filter((c) => c !== axis);
      const base = uvOf([0, 0, 0]);
      const [d1, d2] = others.map((c) => { const p = [0, 0, 0]; p[c] = 1; const q = uvOf(p); return [q[0] - base[0], q[1] - base[1]]; });
      // The handedness of the in-face axes against the outward normal (the triple product e_a x e_b . n).
      const e = (c: number) => [0, 1, 2].map((k) => (k === c ? 1 : 0));
      const n = e(axis).map((v) => v * sign);
      const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
      const handed = Math.sign(cross(e(others[0]!), e(others[1]!)).reduce((sum, v, k) => sum + v * n[k]!, 0));
      return Math.sign(d1![0]! * d2![1]! - d2![0]! * d1![1]!) * handed;
    };
    const f2 = FACES.map(([axis, sign]) => orientation((p) => faceUv(p, axis, sign, [80, 50]), axis, sign));
    expect(new Set(f2).size).toBe(1);
    // Turning keeps it (a rotation, never a mirror).
    expect(new Set(FACES.map(([axis, sign]) => orientation((p) => faceUv(p, axis, sign, [80, 50], 37), axis, sign)))).toEqual(new Set(f2));
    const f1 = FACES.map(([axis, sign]) => orientation((p) => boxUv(p, axis, [80, 50]), axis, sign));
    expect(f1.filter((value) => value !== f2[0])).toHaveLength(3);
  });

  it('fabric (the armchair\'s streaks at 40.7°): turned so they run vertical on every vertical face and front to back on the top and bottom', () => {
    for (const [axis, sign] of FACES) {
      const streak = streakOnFace(axis, sign, 40.7, turnTo(40.7, faceTarget('FABRIC_VERTICAL', axis, [770, 530, 698])));
      const along = axis === 1 ? 2 : 1;
      expect(Math.abs(streak[along]!)).toBeCloseTo(1, 3);
    }
    // Unturned (as f1 would leave it), a vertical face shows the close-up's slant instead.
    expect(Math.abs(streakOnFace(2, 1, 40.7, 0)[1]!)).toBeLessThan(0.7);
  });

  it('wood runs along its part\'s longer extent in each face: a post\'s sides vertical, a board\'s faces along its length; an end takes the face\'s longer side', () => {
    const post = [63, 598, 62];
    for (const [axis, sign] of FACES.filter(([axis]) => axis !== 1)) {
      expect(Math.abs(streakOnFace(axis, sign, 91.5, turnTo(91.5, faceTarget('WOOD_LONG_AXIS', axis, post)))[1]!)).toBeCloseTo(1, 3);
    }
    const board = [800, 30, 300];
    for (const [axis, sign] of [[1, 1], [1, -1], [2, 1], [2, -1]] as [0 | 1 | 2, 1 | -1][]) {
      expect(Math.abs(streakOnFace(axis, sign, 160, turnTo(160, faceTarget('WOOD_LONG_AXIS', axis, board)))[0]!)).toBeCloseTo(1, 3);
    }
    // The board's ends (x faces): along the depth (300 mm), the longer of z and y.
    expect(Math.abs(streakOnFace(0, 1, 160, turnTo(160, faceTarget('WOOD_LONG_AXIS', 0, board)))[2]!)).toBeCloseTo(1, 3);
    expect(faceTarget('WOOD_LONG_AXIS', 1, [60, 600, 60])).toBe(0);
  });

  it('the turn is the shortest, in (-90, 90]; the rule comes from the material\'s name (Turkish words folded), neither or both: none', () => {
    expect(turnTo(40.7, 90)).toBeCloseTo(-49.3, 6);
    expect(turnTo(170, 0)).toBe(-10);
    expect(turnTo(0, 90)).toBe(90);
    expect(turnTo(91.5, 90)).toBeCloseTo(1.5, 6);
    expect(grainRuleOf('fabric')).toBe('FABRIC_VERTICAL');
    expect(grainRuleOf('seat_fabric')).toBe('FABRIC_VERTICAL');
    expect(grainRuleOf('Kumaş')).toBe('FABRIC_VERTICAL');
    expect(grainRuleOf('chenille_brown')).toBe('FABRIC_VERTICAL');
    expect(grainRuleOf('wood')).toBe('WOOD_LONG_AXIS');
    expect(grainRuleOf('walnut_top')).toBe('WOOD_LONG_AXIS');
    expect(grainRuleOf('CEVİZ')).toBe('WOOD_LONG_AXIS');
    expect(grainRuleOf('ash_legs')).toBe('WOOD_LONG_AXIS');
    expect(grainRuleOf('cashmere')).toBeNull();
    expect(grainRuleOf('aluminium')).toBeNull();
    expect(grainRuleOf('marble')).toBeNull();
    expect(grainRuleOf('wood_fabric')).toBeNull();
  });

  it('f2 on a GLB: the report says f2 and records B1 and B2; split by axis and sign (a box: 24 vertices, as f1); no face mirrored (f1: three are)', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    const f2 = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2' });
    expect(f2.report).toMatchObject({ version: 'f2', changed: true, error: null });
    const [swatch] = f2.report.swatches;
    // No pin, no revised colour, no colour region: the declared colour is never the target, so nothing is normalised.
    expect(swatch).toMatchObject({
      material: 'walnut', code: 'APPLIED', primitives: 1,
      normalise: { reference: null, outcome: 'NO_REFERENCE', tileGains: null }, grain: { rule: 'WOOD_LONG_AXIS', turned: true },
    });
    expect(swatch).not.toHaveProperty('measured');
    // The photo's bands run at 160°; the box's 800 mm width is its longest side.
    expect(Math.abs(swatch!.grain!.angle! - 160)).toBeLessThanOrEqual(3);
    const [top] = (await primitivesOf(f2.glb)).byMaterial('walnut');
    expect(top!.getAttribute('POSITION')!.getCount()).toBe(24);
    expect(new Set(uvAreaSigns(top!)).size).toBe(1);
    const f1 = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 });
    expect(new Set(uvAreaSigns((await primitivesOf(f1.glb)).byMaterial('walnut')[0]!)).size).toBe(2);
    expect(f1.report).not.toHaveProperty('version');
    expect(f1.report.swatches[0]).not.toHaveProperty('normalise');
    // Not normalised: the texture is f1's, byte for byte (only the UVs differ).
    expect(sha(await textureOf(f2.glb))).toBe(sha(await textureOf(f1.glb)));
  });

  it('f1 named explicitly is the finish as it was: the same bytes and report as no version at all', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }, { name: 'legs', material: 'steel', roughness: 0.05, size: [0.05, 0.4, 0.05] }]);
    const none = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 });
    const f1 = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f1' });
    expect(sha(f1.glb)).toBe(sha(none.glb));
    expect(f1.report).toEqual(none.report);
  });

  it('f2 reference order (§4.2a correction 4): pin > revised this round > measured > none; a pin on a copy leaves the original unpinned', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: [0.5, 0.5, 0.5, 1], roughness: 0.6 }, { name: 'side', material: 'walnut', colour: [0.5, 0.5, 0.5, 1], roughness: 0.6, size: [0.1, 0.1, 0.1] }]);
    const pin = (parts: string[]) => ({ material: 'walnut', parts, hex: '#7d5234', linear: [WALNUT[0], WALNUT[1], WALNUT[2]] as [number, number, number], metallic: null, roughness: null });
    const regions = [overviewRegion()];
    const own = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2', pins: [pin(['top', 'side'])], revised: ['walnut'], colourRegions: regions });
    expect(own.report.swatches[0]).toMatchObject({ code: 'APPLIED', normalise: { reference: 'pinned', outcome: 'NORMALISE' } });
    expect(own.report.swatches[0]).not.toHaveProperty('measured');
    const copy = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2', pins: [pin(['top'])] });
    expect(copy.report.split).toEqual(['walnut_7d5234']);
    expect(copy.report.swatches[0]!.normalise).toMatchObject({ reference: null, outcome: 'NO_REFERENCE' });
    // A colour this round's revision released or changed: the declared colour (here the grey) is the target, ahead of regions.
    const walnutGlb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    const revised = await finishAgentGlb({ glb: walnutGlb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2', revised: ['walnut'], colourRegions: regions });
    expect(revised.report.swatches[0]).toMatchObject({ code: 'APPLIED', normalise: { reference: 'revised', outcome: 'NORMALISE' } });
    expect(revised.report.swatches[0]).not.toHaveProperty('measured');
    const measured = await finishAgentGlb({ glb: walnutGlb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2', revised: ['oak'], colourRegions: regions });
    expect(measured.report.swatches[0]).toMatchObject({ code: 'APPLIED', normalise: { reference: 'measured', outcome: 'NORMALISE' } });
  });

  it('f2 measured: the regions\' colour is the target and recorded (per region, combined, declared distance); close-up and extra regions are refused unread', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    const out = await finishAgentGlb({
      glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2',
      colourRegions: [overviewRegion(), { ...overviewRegion(), index: 9, closeUp: true }, overviewRegion({ x0: 900, y0: 900, x1: 1200, y1: 1200 }), overviewRegion(), { ...overviewRegion(), material: 'oak' }],
    });
    const [swatch] = out.report.swatches;
    expect(swatch).toMatchObject({ code: 'APPLIED', normalise: { reference: 'measured', outcome: 'NORMALISE', capped: false } });
    expect(swatch!.measured!.regions.map((row) => row.code)).toEqual(['MEASURED', 'REGION_CLOSE_UP', 'MEASURED', 'REGION_EXTRA']);
    expect(swatch!.measured!.regions[1]).toEqual({ photo: 9, x0: 200, y0: 200, x1: 600, y1: 500, code: 'REGION_CLOSE_UP', colour: null });
    expect(swatch!.measured).toMatchObject({ colour: [150, 105, 70], spread: 0, code: null, declaredFar: false });
    expect(swatch!.measured!.declaredDeltaE!).toBeGreaterThan(3);
    // The texture's mean colour is the measured one.
    const image = await sharp(await textureOf(out.glb)).raw().toBuffer();
    const mean = [0, 1, 2].map((c) => { let sum = 0; for (let i = c; i < image.length; i += 3) sum += lin(image[i]!); return sum / (image.length / 3); });
    for (const [c, want] of [150, 105, 70].entries()) expect(Math.abs(mean[c]! / lin(want) - 1)).toBeLessThan(0.04);
  });

  it('f2 measured far from the declared colour: declaredFar is recorded; gains out of range keep the f1 guards and the f1 texture', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    const light = await pngOf(flatImage(1536, 2048, [205, 165, 125]));
    const out = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2', colourRegions: [{ material: 'walnut', photo: light, index: 0, region: { x0: 200, y0: 200, x1: 600, y1: 500 } }] });
    const [swatch] = out.report.swatches;
    expect(swatch).toMatchObject({ code: 'APPLIED', normalise: { reference: 'measured', outcome: 'GAIN_OUT_OF_RANGE', tileGains: null }, measured: { declaredFar: true } });
    expect(swatch!.measured!.declaredDeltaE!).toBeGreaterThan(15);
    const f1 = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 });
    expect(sha(await textureOf(out.glb))).toBe(sha(await textureOf(f1.glb)));
    // No readable region: no colour, no reference.
    const none = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2', colourRegions: [{ material: 'walnut', photo: null, index: 0, region: { x0: 200, y0: 200, x1: 600, y1: 500 } }] });
    expect(none.report.swatches[0]).toMatchObject({ normalise: { reference: null, outcome: 'NO_REFERENCE' }, measured: { colour: null, regions: [{ code: 'REGION_UNREADABLE' }] } });
  });

  it('f1 ignores colour regions and revised colours: the same bytes and report as without them', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    const plain = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20 });
    const extra = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, colourRegions: [overviewRegion()], revised: ['walnut'] });
    expect(sha(extra.glb)).toBe(sha(plain.glb));
    expect(extra.report).toEqual(plain.report);
  });

  it('f2 is deterministic: the same input gives the same bytes', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }]);
    const a = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2' });
    const b = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2' });
    expect(sha(a.glb)).toBe(sha(b.glb));
  });
});

describe('OC-27 §5.0b (f2): the matte fabric specular', () => {
  const FABRIC: [number, number, number, number] = [lin(64), lin(38), lin(30), 1];
  /** The GLB's JSON chunk (extensionsUsed, extensionsRequired). */
  const jsonOf = (glb: Uint8Array): { extensionsUsed?: string[]; extensionsRequired?: string[] } => {
    const bytes = Buffer.from(glb);
    return JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))) as { extensionsUsed?: string[]; extensionsRequired?: string[] };
  };
  const specularOf = async (glb: Uint8Array): Promise<Record<string, number>> => Object.fromEntries((await io().readBinary(glb)).getRoot().listMaterials()
    .flatMap((material) => { const ext = material.getExtension<Specular>('KHR_materials_specular'); return ext ? [[material.getName(), ext.getSpecularFactor()] as const] : []; }));

  it('the rule: soft class, not leather or suede (Turkish too), roughness >= 0.7; metals and rigid or mixed names never', () => {
    expect(FABRIC_SPECULAR_FACTOR).toBe(0.25);
    for (const name of ['fabric', 'seat_fabric', 'chenille', 'Kumaş', 'bouclé', 'velvet', 'upholstery', 'linen', 'foam']) expect(takesFabricSpecular(name, 0, 0.9), name).toBe(true);
    for (const name of ['leather', 'suede', 'deri', 'Süet', 'nubuk', 'faux_leather', 'walnut', 'wood', 'steel', 'glass', 'marble', 'paint', 'wood_fabric']) expect(takesFabricSpecular(name, 0, 0.9), name).toBe(false);
    expect(takesFabricSpecular('fabric', 0, 0.7)).toBe(true);
    expect(takesFabricSpecular('fabric', 0, 0.69)).toBe(false);
    expect(takesFabricSpecular('fabric', 0.95, 0.9)).toBe(false);
    // `deri` is a word, not a part of one.
    expect(takesFabricSpecular('fabric_derived', 0, 0.9)).toBe(true);
  });

  it('f2 writes KHR_materials_specular 0.25 on each matte fabric (not required) and lists it; leather, satin, glossy, metal and wood are left as they are', async () => {
    const glb = await boxGlb([
      { name: 'shell', material: 'fabric', colour: FABRIC, roughness: 0.9 },
      { name: 'seat', material: 'seat_fabric', colour: FABRIC, roughness: 0.75, size: [0.6, 0.1, 0.5] },
      { name: 'arm_pad', material: 'leather', colour: FABRIC, roughness: 0.9, size: [0.1, 0.1, 0.5] },
      { name: 'cushion', material: 'satin_fabric', colour: FABRIC, roughness: 0.5, size: [0.4, 0.1, 0.4] },
      { name: 'trim', material: 'glossy_fabric', colour: FABRIC, roughness: 0.1, size: [0.05, 0.05, 0.5] },
      { name: 'legs', material: 'wood', colour: WALNUT, roughness: 0.9, size: [0.05, 0.2, 0.05] },
    ]);
    const out = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20, finish: 'f2' });
    expect(out.report).toMatchObject({ version: 'f2', changed: true, error: null, specular: ['fabric', 'seat_fabric'], clearcoat: ['glossy_fabric'] });
    expect(await specularOf(out.glb)).toEqual({ fabric: 0.25, seat_fabric: 0.25 });
    expect(jsonOf(out.glb).extensionsUsed).toContain('KHR_materials_specular');
    expect(jsonOf(out.glb).extensionsRequired ?? []).not.toContain('KHR_materials_specular');
    // A fabric pinned as a metal (a vendor's metal finish) is a metal: no specular.
    const pinned = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20, finish: 'f2', pins: [{ material: 'fabric', parts: ['shell'], hex: '#888888', linear: [0.25, 0.25, 0.25], metallic: 1, roughness: 0.9 }] });
    expect(pinned.report.specular).toEqual(['seat_fabric']);
    // A released metal (by name) too.
    expect((await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20, finish: 'f2', metals: ['fabric'] })).report.specular).toEqual(['seat_fabric']);
  });

  it('f1 writes no specular: a fabric GLB with nothing else to do comes back as the same bytes, and with a swatch its file names no specular', async () => {
    const glb = await boxGlb([{ name: 'shell', material: 'fabric', colour: FABRIC, roughness: 0.9 }]);
    for (const finish of [undefined, 'f1'] as const) {
      const out = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20, ...(finish ? { finish } : {}) });
      expect(out.glb).toBe(glb);
      expect(out.report).toEqual({ clearcoat: [], swatches: [], textureEdge: null, changed: false, error: null });
    }
    const swatch = { ...walnutSwatch(), material: 'fabric' };
    const f1 = await finishAgentGlb({ glb, swatches: [swatch], maxBytes: 6 << 20 });
    expect(f1.report.swatches[0]).toMatchObject({ material: 'fabric' });
    expect(f1.report).not.toHaveProperty('specular');
    expect(jsonOf(f1.glb).extensionsUsed ?? []).not.toContain('KHR_materials_specular');
    expect(await specularOf(f1.glb)).toEqual({});
    // f2 with the same swatch: the swatch as f2 makes it, and the specular.
    const f2 = await finishAgentGlb({ glb, swatches: [swatch], maxBytes: 6 << 20, finish: 'f2' });
    expect(f2.report.specular).toEqual(['fabric']);
    expect(f2.report.swatches[0]!.code).toBe(f1.report.swatches[0]!.code);
    expect(await specularOf(f2.glb)).toEqual({ fabric: 0.25 });
  });

  it('the box-product control: a walnut product under f2 gets no specular and no report field (its finish is as before)', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT, roughness: 0.6 }, { name: 'legs', material: 'walnut', colour: WALNUT, roughness: 0.6, size: [0.05, 0.4, 0.05] }]);
    const bare = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20, finish: 'f2' });
    expect(bare.glb).toBe(glb);
    expect(bare.report).not.toHaveProperty('specular');
    const textured = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2' });
    expect(textured.report).not.toHaveProperty('specular');
    expect(jsonOf(textured.glb).extensionsUsed ?? []).not.toContain('KHR_materials_specular');
  });
});

describe('OC-27 §5.0f (f2): the least texture repeat per material class', () => {
  it('the rule: wood 40 mm, fabric 20 mm on the shorter side, both sides by one factor; other materials and repeats at or over the least are left', () => {
    expect(SWATCH_MIN_REPEAT_MM).toEqual({ WOOD_LONG_AXIS: 40, FABRIC_VERTICAL: 20 });
    // Paid run 5e548f91's wood: 15.2 mm (its width_mm 38 on a 640 px region, halved by a window, less the band).
    expect(raisedRepeat('wood', [15.2, 15.2])).toEqual({ repeatMm: [40, 40], minMm: 40 });
    expect(raisedRepeat('Ceviz', [16, 10])).toEqual({ repeatMm: [64, 40], minMm: 40 });
    expect(raisedRepeat('chenille', [12, 18])).toEqual({ repeatMm: [20, 30], minMm: 20 });
    // Repeats the owner has seen: run 4a58fb15's wood 49.6 and fabric 80, the sehpa's walnut 160-200, run 5e548f91's fabric 56.
    for (const [material, repeat] of [['wood', 49.6], ['fabric', 80], ['walnut', 160], ['walnut', 200], ['fabric', 56], ['wood', 40], ['fabric', 20]] as const) {
      expect(raisedRepeat(material, [repeat, repeat]), `${material} ${repeat}`).toBeNull();
    }
    for (const material of ['steel', 'marble', 'paint', 'wood_fabric']) expect(raisedRepeat(material, [5, 5]), material).toBeNull();
  });

  it('f2 raises a wood swatch\'s small repeat and records what it asked; the UVs use the raised one; f1 keeps the repeat as it was, with no record', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: WALNUT }, { name: 'legs', material: 'steel', colour: [0.6, 0.6, 0.6, 1], size: [0.05, 0.5, 0.05] }]);
    const swatch = { ...walnutSwatch(), widthMm: 20 };
    const f1 = await finishAgentGlb({ glb, swatches: [swatch], maxBytes: 6 << 20 });
    expect(f1.report.swatches[0]).toMatchObject({ code: 'APPLIED', repeatMm: [16, 10] });
    expect(f1.report.swatches[0]).not.toHaveProperty('repeatRaised');
    const f2 = await finishAgentGlb({ glb, swatches: [swatch], maxBytes: 6 << 20, finish: 'f2' });
    expect(f2.report.swatches[0]).toMatchObject({ code: 'APPLIED', repeatMm: [64, 40], repeatRaised: { askedMm: [16, 10], minMm: 40 } });
    // The top face (y = 0.5 m): the 800 mm width is 800 / 64 repeats across (the face's longer side), not 800 / 16.
    const { byMaterial } = await primitivesOf(f2.glb);
    const [top] = byMaterial('walnut');
    const uv = top!.getAttribute('TEXCOORD_0')!;
    const pos = top!.getAttribute('POSITION')!;
    const spans: number[] = [];
    const indices = top!.getIndices()!.getArray()!;
    const face: number[][] = [];
    for (let t = 0; t < indices.length; t += 3) {
      const corners = [0, 1, 2].map((k) => indices[t + k]!);
      if (corners.every((v) => Math.abs(pos.getElement(v, [0, 0, 0])[1]! - 0.5) < 1e-6)) for (const v of corners) face.push(uv.getElement(v, [0, 0]));
    }
    for (const c of [0, 1]) spans.push(Math.max(...face.map((value) => value[c]!)) - Math.min(...face.map((value) => value[c]!)));
    expect(Math.max(...spans)).toBeLessThanOrEqual(800 / 40 + 1e-6);
    expect(Math.max(...spans)).toBeGreaterThan(800 / 64 - 1e-6);
    // A wide enough width is left as it was.
    const wide = await finishAgentGlb({ glb, swatches: [walnutSwatch()], maxBytes: 6 << 20, finish: 'f2' });
    expect(wide.report.swatches[0]).not.toHaveProperty('repeatRaised');
  });
});
