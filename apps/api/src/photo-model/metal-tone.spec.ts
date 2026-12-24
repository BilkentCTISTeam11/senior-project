import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { STARTER_POOL } from '../../scripts/lib/matlib/starter-pool';
import { finishAgentGlb } from './agent-finish';
import type { LibraryMaterialRow } from './library-material';
import { materialPicksOf, pickMaterials, type MaterialPick, type MaterialPickInput } from './material-pick';
import { METAL_TONES, metalColour, metalWords, type MetalTone } from './metal-tone';
import { linearToLabExact } from './material-tint';

/** OC-44: a warm metal has its own colour. Pool and photos as in `material-pick.spec.ts`. */
type Rgb = [number, number, number];
const rows: LibraryMaterialRow[] = STARTER_POOL.map((entry) => ({
  slug: entry.slug, revision: 1, libraryVersion: 'v1', source: entry.source, sourceAssetId: entry.assetId ?? null, class: entry.class, family: entry.family, tintMode: entry.tintMode,
  repeatWidthMm: 100, repeatHeightMm: 100, grainAngleDeg: null, contrast: null, params: entry.params,
}));
const lin = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const linear = (rgb: Rgb): Rgb => rgb.map(lin) as Rgb;
interface Build { rgb: Rgb; photo?: Rgb | Rgb[]; metallic?: number; roughness?: number; answer?: string; more?: Partial<MaterialPickInput> }
async function glbOf(name: string, { rgb, metallic = 0.8, roughness = 0.4 }: Build): Promise<Uint8Array> {
  const doc = new Document(), buffer = doc.createBuffer();
  const material = doc.createMaterial(name).setBaseColorFactor([...linear(rgb), 1]).setRoughnessFactor(roughness).setMetallicFactor(metallic);
  const prim = doc.createPrimitive().setMaterial(material).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer));
  doc.createScene().addChild(doc.createNode('part').setMesh(doc.createMesh('part').addPrimitive(prim)));
  return new NodeIO().writeBinary(doc);
}
const photoOf = (rgb: Rgb): Promise<Buffer> => sharp({ create: { width: 1080, height: 1080, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer();
async function pick(name: string, build: Build): Promise<MaterialPick> {
  const photos = build.photo === undefined ? [] : Array.isArray(build.photo[0]) ? build.photo as Rgb[] : [build.photo as Rgb];
  const regions = await Promise.all(photos.map(async (rgb, index) => ({ material: name, photo: await photoOf(rgb), index, region: { x0: 100, y0: 100, x1: 300, y1: 300 } })));
  const { picks } = await pickMaterials({ glb: await glbOf(name, build), rows, regions, boards: true, ...(build.answer ? { answers: { [name]: build.answer } } : {}), ...build.more });
  return picks[0]!;
}
const look = (colour: readonly number[]) => { const [l, a, b] = linearToLabExact(colour); return { l, hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, q: Math.hypot(a, b) / (l + 16) }; };
const isA = (tone: MetalTone, colour: readonly number[]): void => {
  const { l, hue, q } = look(colour), can = METAL_TONES[tone];
  for (const [v, [lo, hi]] of [[l, can.l], [hue, can.hue], [q, can.q]] as const) { expect(v).toBeGreaterThanOrEqual(lo - 0.6); expect(v).toBeLessThanOrEqual(hi + 0.6); }
};
/** What the builds declared and the photos measured on the TV unit. */
const GOLD: Build = { rgb: [156, 132, 94], photo: [175, 155, 120] }, BRONZE: Build = { rgb: [115, 100, 82], photo: [142, 129, 112] };
const GREY: Rgb = [150, 151, 154];

describe('OC-44: what a name says of a metal', () => {
  it.each<[string, MetalTone | null, string | null, boolean]>([
    ['satin gold metal', 'gold', null, true], ['altın metal', 'gold', null, true], ['pirinç ayak', 'brass', null, true], ['bakır', 'copper', null, true], ['champagne gold metal', 'champagne', null, true], ['rose gold metal', 'rose gold', null, true],
    ['brushed steel', null, 'steel', true], ['krom', null, 'krom', true], ['metal', null, null, true], ['gold plated steel', 'gold', 'steel', true], ['nickel plated brass', null, 'nickel', true], ['nikel kaplama pirinç', null, 'nikel', true],
    ['gold stainless steel', 'gold', 'stainless', false], ['şampanya alüminyum', 'champagne', 'aluminyum', false], ['steel with brass caps', 'brass', 'steel', false], ['metal and gold', 'gold', 'metal', false], ['altın çerçeveli metal', 'gold', 'metal', false],
  ])('%s: %s, %s, %s', (name, tone, other, sure) => expect(metalWords(name)).toEqual({ tone, other, sure }));
});

describe('OC-44: the row and the colour of a warm metal', () => {
  it('the TV unit: gold feet and bronze grips are gold and bronze, not steel', async () => {
    const gold = await pick('satin gold metal', GOLD), bronze = await pick('satin bronze metal', BRONZE);
    expect([gold.slug, gold.family, bronze.slug, bronze.family]).toEqual(['metal.brass.brushed', 'gold', 'metal.brass.brushed', 'red metal']);
    isA('gold', gold.reference.metal!);
    isA('bronze', bronze.reference.metal!);
    // The bronze is one the metal can have: the photo's colour as it is.
    bronze.reference.metal!.forEach((v, i) => expect(v).toBeCloseTo(linear([142, 129, 112])[i]!, 2));
    expect(look(gold.reference.metal!).q).toBeGreaterThan(look(bronze.reference.metal!).q);
  });
  it.each<[string, MetalTone]>([
    ['gold metal', 'gold'], ['gold', 'gold'], ['brass', 'brass'], ['bronze', 'bronze'], ['bronz metal', 'bronze'], ['copper metal', 'copper'], ['copper', 'copper'], ['champagne metal', 'champagne'], ['champagne aluminium', 'champagne'], ['rose gold metal', 'rose gold'],
  ])('%s', async (name, tone) => { const got = await pick(name, GOLD); expect(got).toMatchObject({ class: 'metal', slug: 'metal.brass.brushed' }); isA(tone, got.reference.metal!); });
  it('the answer goes before the name, and a bare answer leaves the name its say', async () => {
    isA('bronze', (await pick('legs', { ...BRONZE, answer: 'satin bronze metal' })).reference.metal!);
    isA('gold', (await pick('gold_leg', { ...GOLD, answer: 'satin metal' })).reference.metal!);
    expect((await pick('gold_leg', { rgb: GREY, photo: GREY, answer: 'brushed steel' })).slug).toBe('metal.steel.brushed');
  });
  it('polished: the polished row; without the warm rows the grey one of the same maps', async () => {
    expect((await pick('polished bronze metal', { ...BRONZE, roughness: 0.1 })).slug).toBe('metal.gold.polished');
    expect(await pick('gold metal', { ...GOLD, more: { rows: rows.filter((row) => !/brass|gold/.test(row.slug)) } })).toMatchObject({ slug: 'metal.steel.brushed', reference: { metal: expect.any(Array) } });
  });
  it('metal alone is warm when the build and the photo both say so', async () => {
    const got = await pick('satin metal', GOLD);
    expect(got).toMatchObject({ family: 'metal', slug: 'metal.brass.brushed' });
    isA('warm', got.reference.metal!);
    expect((await pick('metal', { rgb: GOLD.rgb })).reference.metal).toBeDefined();
  });
  it('one reading a lamp whitens, or a warm floor reddens, does not set the hue', () => {
    const own = linear([170, 130, 85]), mixed = metalColour('gold', own, [own, linear([200, 192, 180]), own]);
    expect(look(mixed).q).toBeCloseTo(look(own).q, 2);
    expect(look(metalColour('gold', own, [own, linear([170, 105, 80]), own])).hue).toBeCloseTo(look(own).hue, 0);
  });
  it('of two readings the one the spread guard chose counts, not the shaded one', async () => {
    const got = look((await pick('gold metal', { rgb: GOLD.rgb, photo: [[175, 155, 120], [135, 108, 73]] })).reference.metal!), photo = look(linear([175, 155, 120]));
    expect(Math.abs(got.hue - photo.hue)).toBeLessThan(2);
    expect(Math.abs(got.q - photo.q)).toBeLessThan(0.02);
  });
  it('the measured colour of a dark satin bronze and of a satin gold is kept (two sofas\' legs, the TV unit\'s feet)', async () => {
    const same = (metal: readonly number[], rgb: Rgb): void => { const got = look(metal), photo = look(linear(rgb)); expect(Math.abs(got.l - photo.l)).toBeLessThan(0.6); expect(Math.abs(got.q - photo.q)).toBeLessThan(0.03); };
    for (const [declared, photo] of [[[102, 85, 72], [87, 77, 67]], [[102, 85, 72], [90, 77, 69]], [[94, 82, 71], [88, 75, 59]]] as [Rgb, Rgb][]) {
      const got = await pick('satin bronze metal', { rgb: declared, photo });
      expect(got.slug).toBe('metal.brass.brushed');
      same(got.reference.metal!, photo);
    }
    same((await pick('satin bronze metal', { rgb: [102, 85, 72], photo: [[87, 77, 67], [90, 77, 69], [88, 75, 59]] })).reference.metal!, [88, 77, 67]);
    same((await pick('satin gold metal', GOLD)).reference.metal!, [175, 155, 120]);
  });
  it('a region in black shadow gives no black metal', async () => {
    for (const [tone, least] of [['bronze', 29], ['gold', 59]] as const) expect(look(metalColour(tone, linear([6, 5, 4]))).l).toBeGreaterThan(least);
    const shadow: Rgb = [44, 37, 29];
    isA('bronze', (await pick('satin bronze metal', { ...BRONZE, photo: shadow })).reference.metal!);
    // So far from the gold the build declares, the region is not taken at all: the row's own gold.
    expect(await pick('satin gold metal', { ...GOLD, photo: shadow })).toMatchObject({ slug: 'metal.brass.brushed', reference: { origin: 'NO_REGION_DECLARED' } });
  });
  it('a bronze declared as dark as it is measured is bronze; black is black', async () => {
    const got = await pick('satin bronze metal', { rgb: [87, 77, 67], photo: [87, 77, 67] });
    expect(got.slug).toBe('metal.brass.brushed');
    got.reference.metal!.forEach((v, i) => expect(v).toBeCloseTo(linear([87, 77, 67])[i]!, 2));
    for (const [name, rgb] of [['black metal', [30, 30, 30]], ['black bronze metal', [40, 39, 38]], ['metal', [78, 77, 76]], ['bronze metal', [78, 78, 78]], ['dark gold metal', [80, 70, 50]]] as [string, Rgb][]) expect((await pick(name, { rgb, photo: rgb })).slug, name).toBe('metal.powder-coat');
  });
  it('a shaded region takes a bronze at most 10 L* under what the build declares', async () => {
    const got = await pick('satin bronze metal', { rgb: [140, 115, 85], photo: [62, 50, 37] });
    expect(look(got.reference.metal!).l).toBeCloseTo(look(linear([140, 115, 85])).l - 10, 0);
  });
  it('a grey or blue reading of a gold still gives a gold', () => { for (const rgb of [[150, 150, 150], [120, 140, 190], [250, 250, 250], [20, 20, 20]] as Rgb[]) isA('gold', metalColour('gold', linear(rgb))); });
  it('gold and brass without a region keep their row\'s colour', async () => { for (const name of ['gold', 'brass']) expect((await pick(name, { rgb: GOLD.rgb })).reference.metal).toBeUndefined(); });
  it('a metallic paint in a metal\'s colour is that metal (the coffee table\'s leg ends and edge)', async () => {
    const copper = await pick('satin copper', { rgb: [168, 117, 82], metallic: 0.6, photo: [[191, 145, 109], [122, 90, 69], [164, 141, 115]], answer: 'plain satin copper metallic paint' });
    expect(copper).toMatchObject({ class: 'metal', slug: 'metal.brass.brushed' });
    isA('copper', copper.reference.metal!);
    expect(await pick('warm bronze satin lacquer', { rgb: [163, 110, 64], metallic: 0.3, photo: [196, 160, 120], answer: 'plain satin bronze metallic lacquer, warm brown, no grain' })).toMatchObject({ class: 'metal', reference: { metal: expect.any(Array) } });
  });
});

describe('OC-44: a name of two things: the declared colour says which', () => {
  const WHITE: Rgb = [235, 235, 230];
  it.each(['brushed nickel brass', 'steel legs gold caps', 'altın detaylı çelik', 'altın uçlu çelik ayak', 'steel tips gold', 'gold stainless steel', 'gold steel', 'altın demir ayak', 'altın kenarlı metal', 'metal with gold caps', 'champagne aluminium'])('%s: grey stays grey, gold is gold', async (name) => {
    const grey = await pick(name, { rgb: GREY, photo: [185, 170, 140] }), warm = await pick(name, GOLD);
    expect(grey.slug).toMatch(/^metal\.(steel\.brushed|powder-coat)$/);
    expect(grey.reference.metal).toBeUndefined();
    expect(warm).toMatchObject({ slug: 'metal.brass.brushed', reference: { metal: expect.any(Array) } });
  });
  it.each([['nickel plated brass', 'metal.steel.brushed'], ['nikel kaplama pirinç', 'metal.steel.brushed'], ['chrome-plated brass', 'metal.chrome'], ['chrome gold', 'metal.chrome']])('%s: what one sees is not warm, whatever the build declares', async (name, slug) => {
    for (const build of [GOLD, { rgb: GREY }]) { const got = await pick(name, build); expect(got.slug).toBe(slug); expect(got.reference.metal).toBeUndefined(); }
  });
  it.each(['white lacquer gold metal handles', 'beyaz lake altın metal çerçeveli', 'champagne painted metal'])('%s in white is no gold', async (name) => {
    for (const metallic of [0, 0.6]) { const got = await pick(name, { rgb: WHITE, metallic }); expect(got.reference.metal).toBeUndefined(); expect(got.slug).not.toMatch(/brass|gold/); }
  });
  it.each<[string, Rgb, MetalTone]>([
    ['gold metal frame', [200, 190, 170], 'gold'], ['brass metal handles', [185, 175, 155], 'brass'], ['bronze metal frame', [110, 103, 95], 'bronze'], ['altın renkli metal', [200, 190, 170], 'gold'], ['altın tonlu metal', [200, 190, 170], 'gold'],
    ['altın kaplamalı metal', [200, 190, 170], 'gold'], ['gold coloured metal', [200, 190, 170], 'gold'], ['altın metal çerçeve', [200, 190, 170], 'gold'],
  ])('%s: the tone stands before metal, so a pale build does not matter', async (name, rgb, tone) => {
    const got = await pick(name, { rgb, photo: rgb });
    expect(got.slug).toBe('metal.brass.brushed');
    isA(tone, got.reference.metal!);
  });
  it.each(['white metal gold legs', 'beyaz metal altın ayak', 'metal legs with gold'])('%s: metal stands elsewhere, so white stays white and gold is gold', async (name) => {
    expect((await pick(name, { rgb: WHITE, photo: WHITE })).reference.metal).toBeUndefined();
    expect((await pick(name, { rgb: WHITE })).slug).toBe('metal.steel.brushed');
    expect((await pick(name, GOLD)).slug).toBe('metal.brass.brushed');
  });
  it('a plating covers what is named after it', async () => {
    for (const name of ['brass with nickel plated caps', 'brass with chrome plated caps', 'pirinç, nikel kaplama uçlu']) {
      expect((await pick(name, GOLD)).slug, name).toBe('metal.brass.brushed');
      expect((await pick(name, { rgb: GREY })).slug, name).toMatch(/^metal\.(steel\.brushed|chrome)$/);
    }
  });
  it('a paint is a metal only when it is a metallic one', async () => {
    expect((await pick('champagne painted metal', { ...GOLD, metallic: 0 })).class).toBe('lacquer');
    expect((await pick('champagne metalik lake', { ...GOLD, metallic: 0 })).class).toBe('metal');
  });
});

describe('OC-44: what stays as it was', () => {
  /** A grey metal under the showroom's lamps: the build says grey, the photo reads warm. */
  const LAMPS: Build = { rgb: GREY, photo: [185, 170, 140] };
  it.each([['brushed steel', 'metal.steel.brushed'], ['chrome', 'metal.chrome'], ['aluminium', 'metal.steel.brushed'], ['paslanmaz çelik', 'metal.steel.brushed'], ['silver metal', 'metal.steel.brushed'], ['satin metal', 'metal.steel.brushed']])('%s in warm light: %s', async (name, slug) => {
    const got = await pick(name, LAMPS);
    expect(got.slug).toBe(slug);
    expect(got.reference.metal).toBeUndefined();
  });
  it('a metal said to be steel or chrome stays grey even when the build declares it warm', async () => {
    for (const name of ['steel', 'chrome', 'aluminium', 'silver metal']) expect((await pick(name, GOLD)).reference.metal, name).toBeUndefined();
  });
  it.each(['satin dark bronze metal', 'black metal', 'dark gold metal', 'black steel'])('%s, dark: a coat of paint in the measured colour', async (name) => {
    const got = await pick(name, { rgb: [69, 61, 48], photo: [49, 40, 25] });
    expect(got).toMatchObject({ slug: 'metal.powder-coat', reference: { origin: 'measured' } });
    expect(got.reference.metal).toBeUndefined();
  });
  it.each([['gold velvet', 'fabric'], ['altın meşe', 'wood'], ['bakır rengi kadife', 'fabric'], ['bronz ayna', 'mirror'], ['şampanya lake', 'lacquer'], ['bronze glass', 'glass'], ['golden oak', 'wood'], ['copper leather', 'leather'], ['champagne lacquer', 'lacquer'], ['gold powder coat', 'metal'], ['altın rengi kumaş', 'fabric'], ['bronze plastic', 'plastic'], ['walnut with brass inlay', 'wood']])('%s is a colour of its %s', async (name, cls) => {
    const got = await pick(name, { ...GOLD, metallic: 0 });
    expect(got.class).toBe(cls);
    expect(got.reference.metal).toBeUndefined();
  });
  it('bronz cam is glass', async () => expect(await pick('bronz cam', { ...GOLD, metallic: 0, roughness: 0.05 })).toMatchObject({ class: 'glass' }));
  it('older prompt versions pick as before', async () => {
    expect(await pick('satin gold metal', { ...GOLD, more: { boards: false } })).toMatchObject({ family: 'metal', slug: 'metal.steel.brushed' });
    expect((await pick('copper', { ...GOLD, more: { boards: false } })).slug).toBeNull();
  });
});

describe('OC-44: revisions and the finish', () => {
  it('a correction keeps the metal\'s colour, and a colour the vendor chose goes before the name', async () => {
    const first = await pick('satin gold metal', GOLD), kept = materialPicksOf(JSON.parse(JSON.stringify([first])));
    expect((await pick('satin gold metal', { rgb: GOLD.rgb, more: { kept } })).reference.metal).toEqual(first.reference.metal);
    const copper = await pick('satin gold metal', { rgb: [190, 120, 90], more: { kept, chosen: ['satin gold metal'] } });
    copper.reference.metal!.forEach((v, i) => expect(v).toBeCloseTo(linear([190, 120, 90])[i]!, 3));
    expect(await pick('satin gold metal', { rgb: GREY, more: { kept, chosen: ['satin gold metal'] } })).toMatchObject({ slug: 'metal.steel.brushed' });
    const steel = materialPicksOf(JSON.parse(JSON.stringify([await pick('steel', { rgb: GREY })])));
    expect((await pick('steel', { rgb: GOLD.rgb, more: { kept: steel, chosen: ['steel'] } })).slug).toBe('metal.brass.brushed');
  });
  it('a pick stored before this rule stays as it is, also with a new gloss; a new colour is the metal\'s', async () => {
    const stored = (material: string, over: object) => materialPicksOf([{ material, family: 'metal', class: 'metal', named: 'name', slug: 'metal.steel.brushed', revision: 1, reason: 'METAL', reference: { origin: 'measured', linear: linear([175, 155, 120]), photoContrast: null }, declared: { linear: linear(GOLD.rgb), roughness: 0.4 }, regions: [], features: { lab: [64, 3, 20], contrast: null }, area: 0.1, ...over }]);
    const paint = { family: 'lacquer', class: 'lacquer', slug: 'lacquer.satin', reason: 'PLAIN_CLASS', answer: 'plain satin copper metallic paint' };
    for (const [name, over, slug] of [['satin gold metal', {}, /^metal\.(steel|chrome)/], ['satin bronze metal', {}, /^metal\.(steel|chrome)/], ['satin copper', paint, /^lacquer\./]] as const) {
      const kept = stored(name, over);
      expect(kept).toHaveLength(1);
      for (const roughness of [0.4, 0.75, 0.1]) {
        const got = await pick(name, { rgb: GOLD.rgb, roughness, more: { kept } });
        expect(got.slug, `${name} ${roughness}`).toMatch(slug);
        expect(got.reference.metal).toBeUndefined();
      }
      const painted = await pick(name, { rgb: [190, 120, 90], more: { kept, chosen: [name] } });
      expect(painted.slug).toBe('metal.brass.brushed');
      painted.reference.metal!.forEach((v, i) => expect(v).toBeCloseTo(linear([190, 120, 90])[i]!, 3));
    }
  });
  it('a new gloss changes neither the metal nor the pane a pick was read as', async () => {
    for (const [name, rgb, slug] of [['brushed nickel brass', GREY, 'metal.steel.brushed'], ['gold steel', GREY, 'metal.steel.brushed'], ['gold steel', GOLD.rgb, 'metal.brass.brushed'], ['brass', GOLD.rgb, 'metal.brass.brushed']] as const) {
      const kept = materialPicksOf(JSON.parse(JSON.stringify([await pick(name, { rgb: [...rgb], roughness: 0.4 })])));
      expect((await pick(name, { rgb: [...rgb], roughness: 0.8, more: { kept } })).slug, name).toBe(slug);
    }
    const [old] = materialPicksOf(JSON.parse(JSON.stringify([await pick('brass', { rgb: GREY })])));
    expect((await pick('gold steel', { rgb: GREY, roughness: 0.8, more: { kept: [{ ...old!, material: 'gold steel' }] } })).slug).toBe('metal.brass.brushed');
    const pane = materialPicksOf(JSON.parse(JSON.stringify([await pick('glass', { rgb: [225, 232, 228], metallic: 0, roughness: 0.05 })]))).map((one) => ({ ...one, material: 'mirror glass' }));
    expect((await pick('mirror glass', { rgb: [225, 232, 228], metallic: 0, roughness: 0.4, more: { kept: pane } })).slug).toBe('glass.clear');
  });
  it('the finished GLB has the metal\'s colour, and a colour chosen in this round exactly', async () => {
    const glb = await glbOf('gold metal', GOLD), got = await pick('gold metal', GOLD), row = rows.find((one) => one.slug === got.slug)!;
    const of = async (revised: string[]) => {
      const out = await finishAgentGlb({ glb, maxBytes: 6 << 20, swatches: [], finish: 'f4', libraryVersion: 'v1', revised, library: [{ material: 'gold metal', row, maps: {}, reference: got.reference as never }] });
      return { report: out.report.library!.materials[0]!, material: (await new NodeIO().readBinary(out.glb)).getRoot().listMaterials()[0]! };
    };
    const { report, material } = await of([]);
    expect(material.getMetallicFactor()).toBe(1);
    got.reference.metal!.forEach((v, i) => { expect(material.getBaseColorFactor()[i]).toBeCloseTo(v, 5); expect(report.target[i]).toBeCloseTo(v, 3); });
    (await of(['gold metal'])).material.getBaseColorFactor().slice(0, 3).forEach((v, i) => expect(v).toBeCloseTo(linear(GOLD.rgb)[i]!, 5));
  });
});
