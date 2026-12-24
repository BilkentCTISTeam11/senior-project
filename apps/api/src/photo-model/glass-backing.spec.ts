import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { STARTER_POOL } from '../../scripts/lib/matlib/starter-pool';
import { backedGlass, saysClear, saysOpaque } from './glass-backing';
import type { LibraryMaterialRow } from './library-material';
import { materialPicksOf, pickMaterials, type MaterialPick, type MaterialPickInput } from './material-pick';
import { linearToLabExact } from './material-tint';

/** OC-44: glass nothing is seen through. */
type V3 = [number, number, number];
const rows: LibraryMaterialRow[] = STARTER_POOL.map((entry) => ({
  slug: entry.slug, revision: 1, libraryVersion: 'v1', source: entry.source, sourceAssetId: entry.assetId ?? null, class: entry.class, family: entry.family, tintMode: entry.tintMode,
  repeatWidthMm: 100, repeatHeightMm: 100, grainAngleDeg: null, contrast: null, params: entry.params,
}));
const lin = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const linear = (rgb: V3): V3 => [lin(rgb[0]), lin(rgb[1]), lin(rgb[2])];
interface Part { material: string; min: V3; max: V3; rgb?: V3; alpha?: number; turn?: [number, number, number, number]; more?: Part[]; scale?: V3 }
const BLACK: V3 = [5, 5, 6];
async function glbOf(parts: Part[]): Promise<Uint8Array> {
  const doc = new Document(), buffer = doc.createBuffer(), scene = doc.createScene(), made = new Map<string, ReturnType<Document['createMaterial']>>();
  for (const [i, { material, min, max, rgb = [140, 100, 60] as V3, alpha = 1, turn, more = [], scale }] of parts.entries()) {
    const glass = /glass|cam/.test(material);
    const mat = made.get(material) ?? doc.createMaterial(material).setBaseColorFactor([...linear(rgb), alpha]).setRoughnessFactor(glass ? 0.05 : 0.5).setMetallicFactor(0);
    made.set(material, mat);
    const boxes = [{ min, max }, ...more];
    const corners = boxes.flatMap((box) => Array.from({ length: 8 }, (_v, c) => [c & 1 ? box.max[0] : box.min[0], c & 2 ? box.max[1] : box.min[1], c & 4 ? box.max[2] : box.min[2]]).flat());
    const order = boxes.flatMap((_box, k) => [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5].map((v) => v + 8 * k));
    const prim = doc.createPrimitive().setMaterial(mat).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(corners)).setBuffer(buffer)).setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(order)).setBuffer(buffer));
    const node = doc.createNode(`part${i}`).setMesh(doc.createMesh(`part${i}`).addPrimitive(prim));
    if (turn) node.setRotation(turn);
    if (scale) node.setScale(scale);
    scene.addChild(node);
  }
  return new NodeIO().writeBinary(doc);
}
async function pick(parts: Part[], more: Partial<MaterialPickInput> = {}): Promise<MaterialPick> {
  const { picks } = await pickMaterials({ glb: await glbOf(parts), rows, regions: [], boards: true, ...more });
  return picks.find((one) => one.material === parts[0]!.material)!;
}
/** A 5 mm pane of 0.8 m, its underside at 455 mm. */
const pane = (material = 'black glass', over: Partial<Part> = {}): Part => ({ material, min: [-0.4, 0.455, -0.4], max: [0.4, 0.46, 0.4], rgb: BLACK, ...over });
const board = (over: Partial<Part> = {}): Part => ({ material: 'walnut', min: [-0.4, 0.43, -0.4], max: [0.4, 0.455, 0.4], ...over });
const legs: Part[] = [-0.35, 0.35].map((x) => ({ material: 'steel', min: [x - 0.03, 0, -0.35], max: [x + 0.03, 0.455, 0.35], rgb: [150, 150, 150] }));

describe('OC-44: opaque glass', () => {
  it('words', () => {
    for (const text of ['plain black gloss glass, opaque', 'opak siyah cam', 'black back-painted glass']) expect(saysOpaque(text), text).toBe(true);
    for (const text of ['black glass', 'not opaque glass', 'semi-opaque glass', 'yarı opak cam', 'opak değil', 'opak olmayan cam', 'not fully opaque glass', 'less opaque glass', 'non-opaque glass']) expect(saysOpaque(text), text).toBe(false);
    expect([saysClear('clear glass'), saysClear('şeffaf cam'), saysClear('black glass')]).toEqual([true, true, false]);
  });
  it('said opaque: a gloss surface in its own colour, wherever it is', async () => expect(await pick([pane(), ...legs], { answers: { 'black glass': 'plain black gloss glass, opaque' } })).toMatchObject({ class: 'glass', slug: 'lacquer.gloss', opaque: true }));
  it('on a solid board: opaque, also turned, and a hair above it', async () => {
    expect(await pick([pane(), board()])).toMatchObject({ slug: 'lacquer.gloss', opaque: true });
    const turn: Part['turn'] = [0.18, 0.31, 0.2, Math.sqrt(1 - 0.18 ** 2 - 0.31 ** 2 - 0.2 ** 2)];
    expect((await pick([pane('black glass', { turn }), board({ turn })])).opaque).toBe(true);
    expect((await pick([pane(), board({ min: [-0.4, 0.43, -0.4], max: [0.4, 0.453, 0.4] })])).opaque).toBe(true);
  });
  it.each<[string, Part[], string]>([
    ['a smoked top on legs', [pane('smoked glass'), ...legs], 'glass.smoked'],
    ['a dark top on legs', [pane(), ...legs], 'glass.smoked'],
    ['a top whose board covers half of it', [pane(), board({ max: [0, 0.455, 0.4] })], 'glass.smoked'],
    ['a top 3 cm over its board', [pane(), board({ min: [-0.4, 0.4, -0.4], max: [0.4, 0.425, 0.4] })], 'glass.smoked'],
    ['a vitrine door before its shelves', [{ material: 'glass', min: [-0.4, 0, 0.2], max: [0.4, 1, 0.204], rgb: [235, 240, 238] }, { material: 'walnut', min: [-0.4, 0, -0.2], max: [0.4, 1, -0.18] }, { material: 'walnut', min: [-0.4, 0.5, -0.18], max: [0.4, 0.52, 0.19] }], 'glass.clear'],
    ['clear glass kept over a wooden top', [pane('clear glass', { rgb: [235, 240, 238] }), board()], 'glass.clear'],
    ['a pane the build made see-through', [pane('glass', { rgb: [235, 240, 238], alpha: 0.4 }), board()], 'glass.clear'],
    ['light glass on a wooden top', [pane('glass', { rgb: [225, 232, 228] }), board()], 'glass.clear'],
    ['tempered glass on a wooden top', [pane('tempered glass', { rgb: [225, 232, 228] }), board()], 'glass.clear'],
    ['smoked glass on a wooden top', [pane('smoked glass'), board()], 'glass.smoked'],
    ['füme cam on a wooden top', [pane('füme cam'), board()], 'glass.smoked'],
    ['bronze glass on a wooden top', [pane('bronze glass', { rgb: [70, 50, 35] }), board()], 'glass.smoked'],
    ['opaque in words, see-through in the build', [pane('opaque glass', { rgb: [225, 232, 228], alpha: 0.4 }), board()], 'glass.clear'],
    ['two panes, one of them free', [pane(), board(), pane('black glass', { min: [-0.4, 0.1, -0.4], max: [0.4, 0.105, 0.4] })], 'glass.smoked'],
    ['a pane on another pane', [pane(), { ...board(), material: 'smoked glass' }], 'glass.smoked'],
  ])('%s stays see-through', async (_what, parts, slug) => { const got = await pick(parts); expect(got.slug).toBe(slug); expect(got.opaque).toBeUndefined(); });
  /** Two panes in one material: the top on its board, and one that hangs free beside it. */
  const lid = pane(), apron = pane('black glass', { min: [-0.4, 0.05, 0.6], max: [0.4, 0.455, 0.605] });
  it.each<[string, Part[]]>([
    ['a top on a board with a glass side in the open, one mesh', [{ ...lid, more: [apron] }, board()]],
    ['a vitrine of glass whose back alone touches wood, one mesh', [{ ...pane('black glass', { min: [-0.4, 0, -0.2], max: [0.4, 1, -0.196] }), more: [pane('black glass', { min: [-0.4, 0, 0.2], max: [0.4, 1, 0.204] })] }, board({ min: [-0.4, 0, -0.22], max: [0.4, 1, -0.2] })]],
    ['a block of glass on a board', [pane('black glass', { max: [0.4, 0.53, 0.4] }), board()]],
  ])('%s stays see-through', async (_what, parts) => expect((await pick(parts)).opaque).toBeUndefined());
  it.each(['mirror glass', 'aynalı cam'])('%s on its backboard is a mirror', async (name) => expect(await pick([pane(name, { rgb: [225, 232, 228] }), board()])).toMatchObject({ class: 'mirror', slug: 'mirror.silver' }));
  it('mirrored nodes', async () => {
    for (const scale of [[-1, 1, 1], [1, 1, -1], [-1, -1, -1], [-1, 1, -1]] as V3[]) {
      const at = scale[1] < 0 ? { min: [-0.4, -0.46, -0.4] as V3, max: [0.4, -0.455, 0.4] as V3 } : {};
      expect((await pick([pane('black glass', { scale, ...at }), board()])).opaque, `pane ${scale}`).toBe(true);
      expect((await pick([pane('black glass', { max: [0.4, 0.53, 0.4], scale: scale[1] < 0 ? [-1, 1, 1] : scale }), board()])).opaque, `block ${scale}`).toBeUndefined();
    }
  });
  it.each(['black glass gold frame', 'siyah cam altın kenarlı', 'black glass with bronze edge'])('%s: the metal is the frame\'s, not a tint', async (name) => expect((await pick([pane(name), board()])).opaque).toBe(true));
  it.each(['gold glass', 'bronz cam', 'bronze tinted glass'])('%s is a tint', async (name) => expect((await pick([pane(name, { rgb: [70, 50, 35] }), board()])).opaque).toBeUndefined());
  it('what the answer says goes before the part\'s name; a painted frame is not a painted pane', async () => {
    const light = { rgb: [225, 232, 228] as V3 };
    for (const name of ['opaque_glass', 'painted_frame_glass']) expect(await pick([pane(name, light), board()], { answers: { [name]: 'clear glass' } }), name).toMatchObject({ slug: 'glass.clear' });
    expect([saysOpaque('painted_frame_glass'), saysOpaque('boyalı cam'), saysOpaque('arkası boyalı siyah cam')]).toEqual([false, true, true]);
    expect((await pick([pane('clear_glass', light), ...legs], { answers: { clear_glass: 'white back-painted glass' } })).slug).toBe('lacquer.gloss');
    expect((await pick([pane('opaque_glass', light), ...legs], { answers: { opaque_glass: 'gloss glass' } })).slug).toBe('lacquer.gloss');
  });
  it('a clear lacquered board is a solid one', async () => expect((await pick([pane(), board({ material: 'clear lacquered oak' })])).opaque).toBe(true));
  it('many small triangles are cheap', () => {
    const doc = new Document(), buffer = doc.createBuffer(), scene = doc.createScene(), n = 110;
    const slab = (name: string, low: number, high: number) => {
      const at: number[] = [], material = doc.createMaterial(name);
      for (const [y, up] of [[low, false], [high, true]] as const) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const [x0, x1, z0, z1] = [i / n, (i + 1) / n, j / n, (j + 1) / n];
        at.push(...(up ? [x0, y, z0, x0, y, z1, x1, y, z0, x1, y, z0, x0, y, z1, x1, y, z1] : [x0, y, z0, x1, y, z0, x0, y, z1, x1, y, z0, x1, y, z1, x0, y, z1]));
      }
      scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(doc.createPrimitive().setMaterial(material).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(at)).setBuffer(buffer)))));
      return material;
    };
    const glass = slab('glass', 0.455, 0.46), wood = slab('wood', 0.43, 0.455), from = process.cpuUsage().user;
    expect([...backedGlass(doc, new Set([glass]), (one) => one === wood)]).toEqual([glass]);
    expect((process.cpuUsage().user - from) / 1e6).toBeLessThan(4);
  }, 120_000);
  it('fluted and frosted glass keep their rows', async () => {
    expect((await pick([pane('fluted glass', { rgb: [200, 205, 203] }), board()])).slug).toBe('glass.fluted');
    expect((await pick([pane('frosted glass', { rgb: [200, 205, 203] }), board()])).slug).toBe('glass.frosted');
  });
  it('black stays black under the lamps; a light pane has its measured colour', async () => {
    const photo = async (rgb: V3) => sharp({ create: { width: 1080, height: 1080, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer();
    const at = async (material: string, photos: V3[]) => Promise.all(photos.map(async (rgb, index) => ({ material, photo: await photo(rgb), index, region: { x0: 100, y0: 100, x1: 300, y1: 300 } })));
    const black = await pick([pane(), board()], { regions: await at('black glass', [[34, 34, 32], [60, 62, 60]]) });
    expect(linearToLabExact(black.reference.linear)[0]).toBeLessThan(3);
    const white = await pick([pane('opaque white glass', { rgb: [235, 235, 230] }), board()], { regions: await at('opaque white glass', [[215, 214, 205]]) });
    expect(white).toMatchObject({ slug: 'lacquer.gloss', reference: { origin: 'measured' } });
    const want = linear([215, 214, 205]);
    white.reference.linear.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 2));
  });
  it('a correction to another colour keeps it opaque; older prompt versions pick as before', async () => {
    const kept = materialPicksOf(JSON.parse(JSON.stringify([await pick([pane(), board()])])));
    expect(await pick([pane('black glass', { rgb: [30, 60, 40] }), board()], { kept, chosen: ['black glass'] })).toMatchObject({ slug: 'lacquer.gloss', opaque: true, reference: { origin: 'revised' } });
    expect((await pick([pane(), board()], { boards: false })).slug).toBe('glass.smoked');
  });
});
