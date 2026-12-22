import { createHash } from 'node:crypto';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { pngOf, woodImage } from './__fixtures__/swatch-fixtures';
import { finishAgentGlb, type AgentFinishInput } from './agent-finish';
import { applyLibrarySlot, prepareLibrary, rungMaps } from './library-apply';
import type { AgentFinishLibraryInput, LibraryMaterialRow } from './library-material';

const io = () => new NodeIO().registerExtensions(ALL_EXTENSIONS);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/** Boxes (welded, 12 triangles) per part, materials by name; sizes in metres. */
async function boxGlb(parts: { name: string; material: string; colour?: number[]; roughness?: number; size?: [number, number, number]; at?: [number, number, number] }[]): Promise<Uint8Array> {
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
    const [ox, oy, oz] = part.at ?? [0, 0, 0];
    const p = new Float32Array([
      -w / 2, 0, -d / 2, w / 2, 0, -d / 2, w / 2, h, -d / 2, -w / 2, h, -d / 2,
      -w / 2, 0, d / 2, w / 2, 0, d / 2, w / 2, h, d / 2, -w / 2, h, d / 2,
    ].map((v, i) => v + [ox, oy, oz][i % 3]!));
    const idx = new Uint16Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(p).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer))
      .setMaterial(material);
    scene.addChild(doc.createNode(part.name).setMesh(doc.createMesh(part.name).addPrimitive(prim)));
  }
  return io().writeBinary(doc);
}

const jpeg = async (rgb: (x: number, y: number) => [number, number, number], edge: number) => {
  const data = Buffer.alloc(edge * edge * 3);
  for (let y = 0; y < edge; y++) for (let x = 0; x < edge; x++) data.set(rgb(x, y), (y * edge + x) * 3);
  return sharp(data, { raw: { width: edge, height: edge, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();
};
let maps: AgentFinishLibraryInput['maps'];
beforeAll(async () => {
  maps = {
    colour: await jpeg((x, y) => { const v = 120 + 40 * Math.sin(x / 9 + y / 200); return [v, v * 0.8, v * 0.6]; }, 256),
    normal: await jpeg((x) => [128 + Math.round(30 * Math.sin(x / 5)), 128, 240], 128),
    mr: await jpeg((x) => [255, 120 + Math.round(20 * Math.sin(x / 7)), 255], 128),
  };
});
const row = (over: Partial<LibraryMaterialRow> = {}): LibraryMaterialRow => ({
  slug: 'wood.test', revision: 1, libraryVersion: 'v1', source: 'POLYHAVEN', sourceAssetId: 'test_veneer', class: 'wood', family: 'oak', tintMode: 'GAIN',
  repeatWidthMm: 500, repeatHeightMm: 500, grainAngleDeg: 0, contrast: 0.2,
  params: { roughness: 0.5, metallic: 0, normalScale: 1, chromaKeep: 0.5, contrastMatch: true, grainRule: 'LONG_AXIS', defaultLinear: [0.3, 0.2, 0.1], extensions: { clearcoat: { roughness: 0.03 } } },
  ...over,
});
const entry = (material = 'oak', over: Partial<LibraryMaterialRow> = {}): AgentFinishLibraryInput => ({ material, row: row(over), maps });

/** A wood swatch photo with a white label in a corner (the content guard's case, f3). */
async function labelledPhoto() {
  const image = woodImage(500, 400, { base: [150, 110, 80], angle: 40 });
  for (let y = 30; y < 130; y++) for (let x = 40; x < 110; x++) image.data.set([245, 245, 240], (y * 500 + x) * 3);
  return pngOf(image);
}

describe('OC-30 step 1: finish f4 (the library)', () => {
  it('f4 without library entries gives f3\'s GLB bytes (a mixed swatch included) and f3\'s report plus version f4 and the library block', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'walnut', colour: [lin(150), lin(110), lin(80), 1] }]);
    const photo = await labelledPhoto();
    const base: AgentFinishInput = { glb, swatches: [{ material: 'walnut', photo, region: { x0: 0, y0: 0, x1: 500, y1: 400 }, widthMm: 300 }], maxBytes: 6 << 20 };
    const f2 = await finishAgentGlb({ ...base, finish: 'f2' });
    const f3 = await finishAgentGlb({ ...base, finish: 'f3' });
    const f4 = await finishAgentGlb({ ...base, finish: 'f4', libraryVersion: 'v1' });
    expect(sha(f3.glb)).not.toBe(sha(f2.glb)); // the guard changes the bytes, so a lost guard would show
    expect(sha(f4.glb)).toBe(sha(f3.glb));
    const { version: _v3, ...rest3 } = f3.report;
    const { version, library, ...rest4 } = f4.report;
    expect(version).toBe('f4');
    expect(library).toEqual({ version: 'v1', materials: [], refused: [], rung: null });
    expect(rest4).toEqual(rest3);
    expect(f3.report).not.toHaveProperty('library');
  });

  it('a library slot: three maps on TEXCOORD_0, the row\'s extensions, no swatch, no F0 clearcoat by its old roughness; the report records it', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'oak', roughness: 0.1 }, { name: 'leg', material: 'steel', roughness: 0.05 }]);
    const photo = await pngOf(woodImage(1000, 800, { base: [170, 130, 90], angle: 0 }));
    const out = await finishAgentGlb({
      glb, finish: 'f4', libraryVersion: 'v1', maxBytes: 6 << 20, library: [entry('oak')],
      swatches: [{ material: 'oak', photo, region: { x0: 0, y0: 0, x1: 400, y1: 300 }, widthMm: 300 }],
      colourRegions: [{ material: 'oak', photo, index: 0, region: { x0: 300, y0: 300, x1: 500, y1: 450 } }],
    });
    expect(out.report.error).toBeNull();
    expect(out.report.swatches).toEqual([expect.objectContaining({ material: 'oak', code: 'SWATCH_LIBRARY' })]);
    expect(out.report.clearcoat).toEqual(['steel']);
    const lib = out.report.library!;
    expect(lib.rung).toBe(0);
    expect(lib.materials[0]).toMatchObject({ material: 'oak', slug: 'wood.test', origin: 'measured', extensions: ['KHR_materials_clearcoat'], primitives: 1, edges: { colour: 256, maps: 128 } });
    expect(lib.materials[0]!.contrast!.photo).toBeGreaterThan(0);
    const doc = await io().readBinary(out.glb);
    const oak = doc.getRoot().listMaterials().find((m) => m.getName() === 'oak')!;
    expect(oak.getBaseColorTexture()).not.toBeNull();
    expect(oak.getNormalTexture()).not.toBeNull();
    expect(oak.getMetallicRoughnessTexture()).not.toBeNull();
    expect(oak.getBaseColorFactor()).toEqual([1, 1, 1, 1]);
    expect(oak.getRoughnessFactor()).toBe(1);
    expect(doc.getRoot().listTextures()).toHaveLength(3);
    expect(doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute('TEXCOORD_0')).not.toBeNull();
  });

  it('no region: the row\'s default colour (NO_REGION), never the declared one', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'oak', colour: [0.9, 0.1, 0.1, 1] }]);
    const out = await finishAgentGlb({ glb, finish: 'f4', maxBytes: 6 << 20, swatches: [], library: [entry('oak')] });
    expect(out.report.library!.materials[0]).toMatchObject({ origin: 'NO_REGION' });
    const t = out.report.library!.materials[0]!.target;
    expect(t[0]).toBeCloseTo(0.3, 2);
  });

  it('refusals: an entry for a missing material, a duplicate entry, a pinned metal', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'oak' }, { name: 'leg', material: 'brass' }]);
    const out = await finishAgentGlb({
      glb, finish: 'f4', maxBytes: 6 << 20, swatches: [], metals: ['brass'],
      library: [entry('oak'), entry('oak'), entry('nope'), entry('brass', { class: 'metal', tintMode: 'FACTOR' })],
    });
    expect(out.report.library!.refused).toEqual([
      { material: 'oak', code: 'LIBRARY_DUPLICATE' }, { material: 'nope', code: 'LIBRARY_NO_MATERIAL' }, { material: 'brass', code: 'LIBRARY_PINNED_METAL' },
    ]);
    expect(out.report.library!.materials.map((m) => m.material)).toEqual(['oak']);
  });

  it('a pin split copy inherits its material\'s entry and is tinted to the pin', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'oak' }, { name: 'leg', material: 'oak', at: [1, 0, 0] }]);
    const pin = { material: 'oak', parts: ['leg'], hex: '#804020', linear: [lin(128), lin(64), lin(32)] as [number, number, number], metallic: null, roughness: null };
    const out = await finishAgentGlb({ glb, finish: 'f4', maxBytes: 6 << 20, swatches: [], pins: [pin as never], library: [entry('oak')] });
    const copy = out.report.library!.materials.find((m) => m.material === 'oak_804020');
    expect(copy).toMatchObject({ origin: 'pinned' });
  });

  it('an unreadable map refuses its slot alone (LIBRARY_UNREADABLE); the rest of the finish goes on and the block lists no applied slot on a failure', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'oak' }, { name: 'leg', material: 'pine', at: [1, 0, 0], roughness: 0.05 }]);
    const out = await finishAgentGlb({ glb, finish: 'f4', maxBytes: 6 << 20, swatches: [], library: [{ ...entry('oak'), maps: { colour: new Uint8Array([1, 2, 3]) } }, entry('pine')] });
    expect(out.report.error).toBeNull();
    expect(out.report.library!.refused).toEqual([{ material: 'oak', code: 'LIBRARY_UNREADABLE' }]);
    expect(out.report.library!.materials.map((m) => m.material)).toEqual(['pine']);
    const tooSmall = await finishAgentGlb({ glb, finish: 'f4', maxBytes: 100, swatches: [], library: [entry('pine')] });
    expect(tooSmall.report.error).toBe('GLB_TOO_LARGE');
    expect(tooSmall.report.library!.materials).toEqual([]);
  });

  it('a split copy shares its source\'s extension properties: clearing the source keeps the copy\'s (review item 2)', async () => {
    const doc = await io().readBinary(await boxGlb([{ name: 'top', material: 'oak' }, { name: 'leg', material: 'steel', at: [1, 0, 0] }]));
    const { KHRMaterialsClearcoat } = await import('@gltf-transform/extensions');
    const oak = doc.getRoot().listMaterials()[0]!;
    oak.setExtension('KHR_materials_clearcoat', doc.createExtension(KHRMaterialsClearcoat).createClearcoat().setClearcoatFactor(1));
    const copy = oak.clone().setName('oak_804020');
    const prepared = await prepareLibrary('oak', entry('oak', { params: { ...row().params, extensions: {} } }), { origin: 'measured', linear: [0.3, 0.2, 0.1], photoContrast: null });
    applyLibrarySlot(doc, oak, prepared, await rungMaps(prepared, { colour: 1024, maps: 512 }));
    expect(oak.getExtension('KHR_materials_clearcoat')).toBeNull();
    expect(copy.getExtension('KHR_materials_clearcoat')).not.toBeNull();
  });

  it('the size ladder halves normal and MR before the colour, then drops the library textures (factors kept)', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'oak' }]);
    const big = { ...maps, colour: await jpeg((x, y) => [(x * 7 + y * 13) % 256, (x * 3) % 256, (y * 5) % 256], 1024), normal: await jpeg((x, y) => [(x * 11) % 256, (y * 7) % 256, 255], 512), mr: await jpeg((x, y) => [255, (x * y) % 256, 255], 512) };
    const first = await finishAgentGlb({ glb, finish: 'f4', maxBytes: 6 << 20, swatches: [], library: [{ ...entry('oak'), maps: big }] });
    expect(first.report.library!.rung).toBe(0);
    const capped = await finishAgentGlb({ glb, finish: 'f4', maxBytes: first.glb.byteLength - 1, swatches: [], library: [{ ...entry('oak'), maps: big }] });
    expect(capped.report.library!.rung).toBe(1);
    expect(capped.report.library!.materials[0]!.edges).toEqual({ colour: 1024, maps: 256 });
    const none = await finishAgentGlb({ glb, finish: 'f4', maxBytes: glb.byteLength + 6000, swatches: [], library: [{ ...entry('oak'), maps: big }] });
    expect(none.report.error).toBeNull();
    expect(none.report.library!.rung).toBeNull();
    const oak = (await io().readBinary(none.glb)).getRoot().listMaterials()[0]!;
    expect(oak.getBaseColorTexture()).toBeNull();
    expect(oak.getBaseColorFactor()[0]).toBeCloseTo(0.3, 2);
  });

  it('OC-34 (R7): a calm reference lowers a row that keeps its own contrast, and never raises it', async () => {
    const own = entry('hide', { contrast: 0.2, params: { ...row().params, contrastMatch: false } });
    const gamma = async (photoContrast: number | null, calm?: true) => (await prepareLibrary('hide', own, { origin: 'measured', linear: [0.3, 0.2, 0.1], photoContrast, ...(calm ? { calm } : {}) })).report.contrast!.gamma;
    expect(await gamma(0.1)).toBe(1);
    expect(await gamma(0.1, true)).toBeCloseTo(0.5, 3);
    expect(await gamma(0.4, true)).toBe(1);
    expect(await gamma(null, true)).toBe(1);
  });
  it('OC-34 (R13): a cloth\'s threads grow, at most twice, and its contrast makes up the rest, until it shows across a room as in the photo', async () => {
    const threads = await jpeg((x, y) => { const v = 120 + 50 * (((x >> 3) + (y >> 3)) % 2 ? 1 : -1); return [v, v, v]; }, 256);
    const cloth: AgentFinishLibraryInput = { material: 'tweed', row: row({ class: 'fabric', family: 'woven', repeatWidthMm: 150, repeatHeightMm: 150 }), maps: { ...maps, colour: threads } };
    const at = async (view?: number) => (await prepareLibrary('tweed', cloth, { origin: 'measured', linear: [0.2, 0.2, 0.2], photoContrast: 0.4, ...(view ? { view } : {}) })).report;
    const [plain, quiet, loud] = [await at(), await at(0.001), await at(5)];
    expect(plain.scale).toBe(1);
    expect(quiet).toMatchObject({ scale: 1, contrast: { gamma: 0.35 } });
    expect(loud).toMatchObject({ scale: 2, repeatMm: [300, 300], contrast: { gamma: 1.6 } });
  });
  it('applying a slot twice gives the same bytes as once; a re-apply replaces an f2 swatch on the slot (architect A4, A12)', async () => {
    const glb = await boxGlb([{ name: 'top', material: 'oak', colour: [lin(170), lin(130), lin(90), 1] }]);
    const prepared = await prepareLibrary('oak', entry('oak'), { origin: 'measured', linear: [0.3, 0.2, 0.1], photoContrast: 0.1 });
    const rung = await rungMaps(prepared, { colour: 1024, maps: 512 });
    const once = await io().readBinary(glb);
    applyLibrarySlot(once, once.getRoot().listMaterials()[0]!, prepared, rung);
    const onceBytes = await io().writeBinary(once);
    const twice = await io().readBinary(onceBytes);
    applyLibrarySlot(twice, twice.getRoot().listMaterials()[0]!, prepared, rung);
    expect(sha(await io().writeBinary(twice))).toBe(sha(onceBytes));
    // An f2-finished GLB with a swatch on the slot: the library replaces it, no swatch texture remains.
    const photo = await pngOf(woodImage(400, 300, { base: [170, 130, 90], angle: 0 }));
    const f2 = await finishAgentGlb({ glb, finish: 'f2', maxBytes: 6 << 20, swatches: [{ material: 'oak', photo, region: { x0: 0, y0: 0, x1: 400, y1: 300 }, widthMm: 300 }] });
    expect(f2.report.swatches[0]!.code).toBe('APPLIED');
    const doc = await io().readBinary(f2.glb);
    applyLibrarySlot(doc, doc.getRoot().listMaterials()[0]!, prepared, rung);
    expect(doc.getRoot().listTextures().map((t) => t.getName()).sort()).toEqual(['oak-lib-colour', 'oak-lib-mr', 'oak-lib-normal']);
    // The pre-finish factors are kept once, from the first finish's slot (white after f2's swatch).
    expect((doc.getRoot().listMaterials()[0]!.getExtras() as { f4Base: { baseColor: number[] } }).f4Base.baseColor).toEqual([1, 1, 1, 1]);
  });

  it('every extension and map is written, none required, and read back (the worker\'s normalizeGlb is checked on the real builds by the offline gate)', async () => {
    const glb = await boxGlb([{ name: 'seat', material: 'velvet' }, { name: 'door', material: 'glass', at: [1, 0, 0] }]);
    const velvet = entry('velvet', { class: 'fabric', grainAngleDeg: null, params: { roughness: 1, metallic: 0, normalScale: 1, chromaKeep: 0, contrastMatch: false, grainRule: 'VERTICAL', defaultLinear: [0.05, 0.16, 0.14], extensions: { sheen: { k: 1.6, roughness: 0.35 }, specular: 0.25 } } });
    const glass: AgentFinishLibraryInput = { material: 'glass', row: row({ class: 'glass', tintMode: 'FACTOR', grainAngleDeg: null, params: { roughness: 0.05, metallic: 0, normalScale: 1, chromaKeep: 0, contrastMatch: false, grainRule: null, baseLinear: [0.9, 0.95, 0.93], defaultLinear: [0.9, 0.95, 0.93], extensions: { transmission: { factor: 1, ior: 1.5, thicknessMm: 4, attenuation: [0.85, 0.95, 0.9], attenuationDistanceM: 1 } } } }), maps: { normal: maps.normal } };
    const out = await finishAgentGlb({ glb, finish: 'f4', maxBytes: 6 << 20, swatches: [], library: [velvet, glass] });
    const after = await io().readBinary(out.glb);
    const used = after.getRoot().listExtensionsUsed().map((e) => e.extensionName).sort();
    expect(used).toEqual(expect.arrayContaining(['KHR_materials_ior', 'KHR_materials_sheen', 'KHR_materials_specular', 'KHR_materials_transmission', 'KHR_materials_volume']));
    expect(after.getRoot().listExtensionsRequired()).toHaveLength(0);
    const v = after.getRoot().listMaterials().find((m) => m.getName() === 'velvet')!;
    expect(v.getBaseColorTexture()).not.toBeNull();
    expect(after.getRoot().listMaterials().find((m) => m.getName() === 'glass')!.getNormalTexture()).not.toBeNull();
  });

  it('eight library slots at full maps finish in a few seconds (the thread allows 30 s)', async () => {
    const parts = Array.from({ length: 8 }, (_, i) => ({ name: `p${i}`, material: `m${i}`, at: [i, 0, 0] as [number, number, number] }));
    const glb = await boxGlb(parts);
    const big = { ...maps, colour: await jpeg((x, y) => [(x * 7 + y * 13) % 256, (x * 3) % 256, (y * 5) % 256], 1024) };
    const t0 = Date.now();
    const out = await finishAgentGlb({ glb, finish: 'f4', maxBytes: 6 << 20, swatches: [], library: parts.map((p) => ({ ...entry(p.material), maps: big })) });
    expect(out.report.library!.materials).toHaveLength(8);
    expect(Date.now() - t0).toBeLessThan(15_000);
  }, 30_000);

  it('OC-30 step 6b: a known grain turns the broad face of the boards it speaks of and nothing else; without one the bytes are as before', async () => {
    const glb = await boxGlb([{ name: 'drawer_a', material: 'oak', size: [0.9, 0.2, 0.018], at: [0, 0.2, 0.2] }, { name: 'drawer_b', material: 'oak', size: [0.9, 0.2, 0.018], at: [0, 0.4, 0.2] }, { name: 'leg', material: 'oak', size: [0.05, 0.2, 0.05] }]);
    const run = async (grain?: AgentFinishLibraryInput['grain']) => finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20, finish: 'f4', library: [{ ...entry(), ...(grain ? { grain } : {}) }] });
    const uvs = async (bytes: Uint8Array) => Object.fromEntries((await io().readBinary(bytes)).getRoot().listNodes().map((node) => {
      const prim = node.getMesh()!.listPrimitives()[0]!, uv = prim.getAttribute('TEXCOORD_0')!, p = prim.getAttribute('POSITION')!;
      const front = Array.from({ length: p.getCount() }, (_v, i) => ({ p: p.getElement(i, []), uv: uv.getElement(i, []) })).filter((v) => Math.abs(v.p[2]! - Math.max(...Array.from({ length: p.getCount() }, (_w, j) => p.getElement(j, [])[2]!))) < 1e-6);
      return [node.getName(), front];
    }));
    const plain = await run(), turned = await run({ front: 'vertical' });
    expect(turned.report.library!.materials[0]!.grain).toEqual({ front: 'vertical', parts: 2 });
    expect(plain.report.library!.materials[0]).not.toHaveProperty('grain');
    expect(sha((await run({ side: 'vertical' })).glb)).toBe(sha(plain.glb));
    const a = await uvs(plain.glb), b = await uvs(turned.glb);
    expect(b.leg).toEqual(a.leg);
    expect(b.drawer_a).not.toEqual(a.drawer_a);
    // One sheet: the same point of both drawers (where they meet, y 0.4) has the same place in the pattern.
    const at = (list: { p: number[]; uv: number[] }[]) => new Set(list.filter((v) => Math.abs(v.p[1]! - 0.4) < 1e-6 && v.p[0]! < 0).map((v) => v.uv.map((x) => x.toFixed(4)).join()));
    expect([...at(b.drawer_a!)].some((uv) => at(b.drawer_b!).has(uv))).toBe(true);
    expect([...at(a.drawer_a!)].some((uv) => at(a.drawer_b!).has(uv))).toBe(false);
  });
});

describe('OC-35: a slot with the pattern of the product\'s photo', () => {
  const pick = { v: 1 as const, kind: 'woven' as const, photo: 0, x0: 0, y0: 0, x1: 256, y1: 256, mm: 0.8, strength: 0.1 };
  const fabric = { slug: 'fabric.test', class: 'fabric' as const, grainAngleDeg: null, params: { ...row().params, contrastMatch: false, grainRule: null, normalScale: 1.5, extensions: {} } };
  const run = async (pattern?: AgentFinishLibraryInput['pattern']) => {
    const glb = await boxGlb([{ name: 'seat', material: 'cloth' }]);
    const out = await finishAgentGlb({ glb, swatches: [], maxBytes: 6 << 20, finish: 'f4', library: [{ ...entry('cloth', fabric), reference: { origin: 'measured', linear: [0.3, 0.25, 0.2], photoContrast: 0.1 }, ...(pattern ? { pattern } : {}) }] });
    return { ...out, material: (await io().readBinary(out.glb)).getRoot().listMaterials()[0]!, report: out.report.library!.materials[0]! };
  };
  it('has the photo\'s maps at the photo\'s scale, the row\'s factors and the target\'s mean colour', async () => {
    const photo = await jpeg((x, y) => { const v = 130 + 25 * Math.sin((x >> 1) * 12.9898) + 8 * Math.sin(y * 78.2); return [v, v, v]; }, 256);
    const { material, report, glb } = await run({ pick, photo });
    expect(report).toMatchObject({ pattern: pick, repeatMm: [819.2, 819.2], edges: { colour: 1024, maps: 1024 } });
    expect([material.getMetallicRoughnessTexture(), material.getNormalScale(), material.getRoughnessFactor()]).toEqual([null, 1, 0.5]);
    const { channels } = await sharp(Buffer.from(material.getBaseColorTexture()!.getImage()!)).stats();
    expect(channels[0]!.mean).toBeGreaterThan(channels[2]!.mean + 10);
    expect(sha((await run({ pick, photo })).glb)).toBe(sha(glb));
  });
  it('keeps the row\'s own maps, byte for byte, when the photo is missing or the box is not on it', async () => {
    const plain = await run(), photo = await jpeg(() => [120, 120, 120], 64);
    for (const pattern of [{ pick }, { pick, photo }]) { const out = await run(pattern); expect(out.report.patternOff).toBe('FAILED'); expect(sha(out.glb)).toBe(sha(plain.glb)); }
  });
});
