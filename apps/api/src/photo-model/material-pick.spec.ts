import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { STARTER_POOL } from '../../scripts/lib/matlib/starter-pool';
import { saidColours } from './colour-words';
import type { LibraryMaterialRow } from './library-material';
import { answeredFamilies, familyOfName, isPrintName, isSeeThroughName, namedMaterial } from './material-families';
import { labToLinear, linearToLabExact } from './material-tint';
import type { PhotoMask } from './photo-mask';
import { readBoard } from './region-reach';
import { materialPicksOf, materialQuestions, PICK_ASK_AREA, pickMaterials, withoutVeil, variantOf, VARIANT_SIGNATURES, type MaterialPickInput, type PickFacts } from './material-pick';

/** OC-30 step 2: names, the region guard, plain or textured, the variant and the colour (spec S2.2 to S2.8). */
const pool: LibraryMaterialRow[] = STARTER_POOL.map((entry) => ({
  slug: entry.slug, revision: 1, libraryVersion: 'v1', source: entry.source, sourceAssetId: entry.assetId ?? null, class: entry.class, family: entry.family, tintMode: entry.tintMode,
  repeatWidthMm: 100, repeatHeightMm: 100, grainAngleDeg: null, contrast: null, params: entry.params,
}));
/** The rows the owner reviewed; OC-34's wait for him, and without them every pick stays as it was. */
const WAITING = ['glass.frosted', 'glass.fluted.frosted', 'stone.marble.black-fine', 'leather.even', 'leather.pearl'];
const rows = pool.filter((row) => !WAITING.includes(row.slug));
const lin = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
interface Slab { name: string; rgb: [number, number, number]; roughness?: number; metallic?: number; alpha?: number; size?: number }
async function glbOf(slabs: Slab[]): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  for (const slab of slabs) {
    const s = slab.size ?? 1;
    const material = doc.createMaterial(slab.name).setBaseColorFactor([lin(slab.rgb[0]), lin(slab.rgb[1]), lin(slab.rgb[2]), slab.alpha ?? 1]).setRoughnessFactor(slab.roughness ?? 0.5).setMetallicFactor(slab.metallic ?? 0);
    const prim = doc.createPrimitive().setMaterial(material).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, s, 0, 0, 0, s, 0])).setBuffer(buffer));
    scene.addChild(doc.createNode(slab.name).setMesh(doc.createMesh(slab.name).addPrimitive(prim)));
  }
  return new NodeIO().writeBinary(doc);
}
/** A 1080 x 1440 photo of one colour, with fine vertical stripes of `depth` when given. */
async function photoOf(rgb: [number, number, number], depth = 0): Promise<Buffer> {
  const w = 1080, h = 1440;
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = 1 + depth * (Math.floor(x / 4) % 2 === 0 ? 1 : -1); for (let c = 0; c < 3; c++) data[(y * w + x) * 3 + c] = Math.max(0, Math.min(245, Math.round(rgb[c]! * k))); }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}
const region = (material: string, photo: Buffer, index = 0, box = [100, 100, 300, 300]): MaterialPickInput['regions'][number] => ({ material, photo, index, region: { x0: box[0]!, y0: box[1]!, x1: box[2]!, y1: box[3]! } });
const facts = (over: Partial<PickFacts> = {}): PickFacts => ({ declaredL: 60, roughness: 0.5, lab: [60, 5, 20], contrast: 0.1, ...over });
const variant = (name: string, over: Partial<PickFacts> = {}) => { const named = familyOfName(name); return variantOf(named.family, named.finishes, facts({ coated: named.coated === true, ...over }), rows); };

describe('OC-30 step 2: what a material name says', () => {
  it.each([
    ['walnut', 'walnut'], ['ceviz', 'walnut'], ['meşe', 'oak'], ['oakWood', 'oak'], ['legwood', 'wood'], ['base_wood', 'wood'], ['grey_fabric', 'fabric'], ['kadife', 'velvet'], ['Buklet kumaş', 'boucle'],
    ['black_metal', 'metal'], ['pirinç', 'brass'], ['powder_coat', 'powder coat'], ['white_lacquer', 'lacquer'], ['mermer', 'marble'], ['gül ağacı', 'red wood'], ['white', null], ['top2', null], ['walnut_brass', null],
    ['ash_grey_fabric', 'fabric'], ['silver_fabric', 'fabric'], ['gold_velvet', 'velvet'], ['golden_oak', 'oak'], ['glass_shade', 'glass'], ['lampshade', 'linen'], ['gold', 'gold'], ['lacquered_wood', 'lacquer'], ['leather_fabric', 'leather'],
  ])('%s: %s', (name, family) => expect(familyOfName(name).family?.family ?? null).toBe(family));

  it('a species or stone beats the board it is printed on; a species under a lacquer is coated', () => {
    expect(familyOfName('oak_melamine').family?.family).toBe('oak');
    expect(familyOfName('marble_laminate').family?.family).toBe('marble');
    expect(familyOfName('lacquered_oak')).toMatchObject({ family: { family: 'oak' }, coated: true });
  });
  it('the ASCII word cam is glass when the build looks like glass, pine when it does not', () => {
    expect(familyOfName('cam', true).family?.family).toBe('glass');
    expect(familyOfName('cam', false).family?.family).toBe('pine');
    expect(familyOfName('cam_agaci', true).family?.family).toBe('pine');
    expect(familyOfName('glass', false).family?.family).toBe('glass');
  });
  it('answers are read from plain, for materials of the build only; prints keep a swatch', () => {
    expect(answeredFamilies(['body: matt lacquer', 'other: oak', 'white', 'body: gloss lacquer'], ['body', 'white'])).toEqual({ body: 'gloss lacquer' });
    expect(answeredFamilies(['body: meşe', 7], ['body'])).toEqual({ body: 'meşe' });
    expect(answeredFamilies('body: oak', ['body'])).toEqual({});
    expect([isPrintName('printed_fabric'), isPrintName('desenli kumaş'), isPrintName('grey_fabric')]).toEqual([true, true, false]);
  });
});

describe('OC-30 integration (sc-5e): the names V1 sees through', () => {
  it.each(['glass', 'smoked_glass', 'cam', 'buzlu_cam', 'füme cam', 'reeded glass', 'clear acrylic', 'şeffaf akrilik', 'transparent', 'door_glass', 'transparent pvc'])('%s', (name) => expect(isSeeThroughName(name)).toBe(true));
  it.each(['clear lacquered oak', 'clearcoat_oak', 'lacquer', 'cam ahşap', 'cam melamin', 'mirror', 'white plastic', 'boucle', 'body'])('not %s', (name) => expect(isSeeThroughName(name)).toBe(false));
  it.each(['çam', 'budaklı çam', 'naturel çam', 'açık çam'])('%s is pine unless it looks like glass; a glass finish word decides by itself', (name) => {
    expect(isSeeThroughName(name, false)).toBe(false);
    expect(isSeeThroughName(name, true)).toBe(true);
    expect(isSeeThroughName('buzlu_cam', false)).toBe(true);
  });
});

describe('OC-30 step 2: the variant', () => {
  it('every signature and every slug a rule names is a row of the starter pool', () => {
    for (const slug of Object.keys(VARIANT_SIGNATURES)) expect(pool.map((row) => row.slug)).toContain(slug);
    for (const word of ['oak rustic', 'oak light', 'walnut veined', 'marble black', 'leather black', 'woven coarse', 'fluted glass', 'smoked glass', 'steel polished', 'gold polished']) expect(variant(word).slug, word).not.toBeNull();
  });
  it('wood alone follows the photo: plain when it shows no grain, wood when it does or when no region can tell', () => {
    expect(variant('wood', { contrast: 0.03 })).toMatchObject({ slug: 'lacquer.matt', reason: 'PLAIN_MEASURED' });
    expect(variant('wood', { contrast: 0.2 }).slug).toMatch(/^wood\./);
    expect(variant('wood', { contrast: null }).slug).toMatch(/^wood\./);
  });
  it('a named species keeps its texture in a plain photo; under a lacquer its grain must show', () => {
    expect(variant('oak', { contrast: 0.02 })).toMatchObject({ slug: expect.stringMatching(/^wood\.oak\./), reason: 'QUIET' });
    expect(variant('lacquered_oak', { contrast: 0.02 }).slug).toMatch(/^lacquer\./);
    expect(variant('lacquered_oak', { contrast: 0.2 }).slug).toMatch(/^wood\.oak\./);
  });
  it('knots and streaks are not invented when no region could show a pattern', () => {
    expect(variant('walnut', { contrast: null, lab: [50, 4, 18] }).slug).toBe('wood.walnut.natural');
    expect(variant('walnut', { contrast: 0.45, lab: [50, 4, 18] }).slug).toBe('wood.walnut.streaky');
  });
  it('a plain material is never textured, whatever the contrast; its gloss comes from the word, else the roughness', () => {
    expect(variant('lacquer', { contrast: 0.5, roughness: 0.1 }).slug).toBe('lacquer.gloss');
    expect(variant('matt_lacquer', { roughness: 0.1 }).slug).toBe('lacquer.matt');
    expect(variantOf(null, [], facts({ roughness: 0.3 }), rows)).toEqual({ slug: 'lacquer.satin', reason: 'PLAIN_UNNAMED' });
  });
  it('dark iron and steel are a coat of paint; polish does not make a black marble grey; a look the pool lacks is left plain', () => {
    expect(variant('steel', { declaredL: 5 }).slug).toBe('metal.powder-coat');
    expect(variant('steel', { declaredL: 70, roughness: 0.3 }).slug).toBe('metal.steel.brushed');
    expect(variant('marble', { declaredL: 3, lab: [44, 1, 2], contrast: 0.2 }).slug).toBe('stone.marble.black-veined');
    expect(variant('granite').slug).toMatch(/^lacquer\./);
    expect(variant('copper').slug).toBeNull();
  });
});

describe('OC-30 step 2 follow-up: the pattern and the decor a name says', () => {
  /** What a name gives when the photo is calm, shows a pattern, or cannot tell. */
  const looks = (name: string, glassy = true) => {
    const named = familyOfName(name, glassy);
    return [0.02, 0.2, null].map((contrast) => variantOf(named.family, named.finishes, facts({ contrast, coated: named.coated === true, decor: named.decor === true }), rows).slug);
  };
  const always = (slug: string) => [slug, slug, slug];

  it.each(['knotty oak', 'rustic oak', 'budaklı meşe', 'light knotty oak', 'rustik ahşap', 'knotty wood', 'budaklı ceviz', 'knotty oak melamine'])('%s is knotty whatever the photo\'s contrast', (name) => expect(looks(name)).toEqual(always('wood.oak.rustic')));
  it.each([
    ['cathedral grain oak', 'wood.oak.natural'], ['cathedral walnut', 'wood.walnut.streaky'], ['damarlı ceviz', 'wood.walnut.streaky'], ['fluted glass', 'glass.fluted'], ['reeded glass', 'glass.fluted'],
    ['nervürlü cam', 'glass.fluted'], ['çıtalı cam', 'glass.fluted'], ['oluklu cam', 'glass.fluted'], ['bouclé', 'fabric.boucle'], ['tufted velvet', 'fabric.velvet'], ['siyah mermer', 'stone.marble.black-veined'], ['light cathedral oak', 'wood.oak.natural'], ['cathedral dark walnut', 'wood.walnut.streaky'],
    ['black marble with white veins', 'stone.marble.black-veined'], ['siyah beyaz damarlı mermer', 'stone.marble.black-veined'], ['beyaz damarlı siyah mermer', 'stone.marble.black-veined'], ['white marble with black veins', 'stone.marble.white-grey'], ['light oak', 'wood.oak.light'], ['light natural oak', 'wood.oak.light'],
  ])('%s: %s', (name, slug) => expect(looks(name)).toEqual(always(slug)));
  it('a straight grain is never knotty or streaked; düz alone is plain wood, so the photo decides', () => {
    for (const name of ['straight grain oak', 'düz damarlı meşe']) for (const slug of looks(name)) expect(['wood.oak.light', 'wood.oak.natural']).toContain(slug);
    expect(looks('düz damarlı ceviz')).toEqual(always('wood.walnut.natural'));
    expect(looks('düz ahşap')[0]).toMatch(/^lacquer\./);
  });
  it('a veined marble is one with veins; frosted glass is not made clear', () => {
    for (const slug of looks('veined marble')) expect(['stone.marble.black-veined', 'stone.marble.white-grey']).toContain(slug);
    for (const name of ['frosted glass', 'buzlu cam']) expect(looks(name)).toEqual([null, null, null]);
  });
  it.each(['oak-look melamine', 'oak_melamine', 'meşe melamin', 'walnut laminate', 'ceviz laminat', 'ceviz kaplama', 'wood-look laminate', 'wood_effect_mdf', 'ahşap desenli melamin', 'ahşap görünümlü suntalam', 'meşe desenli lake', 'wood-look aluminium'])(
    '%s shows its wood, calm photo or not', (name) => { for (const slug of looks(name)) expect(slug).toMatch(/^wood\./); expect(isPrintName(name)).toBe(false); });
  it.each(['marble-look MDF', 'mermer desenli', 'mermer desenli mdf', 'marble-look lacquer', 'mermer görünümlü laminat', 'stone-look laminate', 'traverten desenli melamin'])(
    '%s shows its stone, calm photo or not', (name) => { for (const slug of looks(name)) expect(slug).toMatch(/^stone\./); expect(isPrintName(name)).toBe(false); });
  it('a shade said only of the veins leaves the choice to the build\'s lightness', () => {
    const at = (declaredL: number) => { const named = familyOfName('siyah damarlı mermer'); return variantOf(named.family, named.finishes, facts({ declaredL, lab: [declaredL, 1, 1] }), rows).slug; };
    expect([at(6), at(90)]).toEqual(['stone.marble.black-veined', 'stone.marble.white-grey']);
  });
  it.each(['metal kaplama', 'krom kaplama', 'altın kaplama', 'lake kaplama', 'pvc kaplama', 'seramik kaplama', 'painted wood mdf', 'beyaz boyalı ahşap mdf', 'painted wood veneer', 'taş rengi melamin', 'stone grey mdf', 'ash grey melamine', 'slate grey laminate'])(
    '%s is a coating or a colour, not a wood or stone', (name) => { for (const slug of looks(name)) expect(slug, name).not.toMatch(/^(wood|stone)\./); });
  it('a lacquered veneer needs its grain in the photo; a veneer alone is wood', () => {
    for (const name of ['lacquered oak veneer', 'lake ceviz kaplama']) expect(looks(name).map((slug) => slug!.split('.')[0])).toEqual(['lacquer', 'wood', 'lacquer']);
    for (const slug of looks('veneer')) expect(slug).toMatch(/^wood\./);
  });
  it.each([['çam melamin', 'wood.pine'], ['kiraz melamin', 'wood.walnut.natural'], ['ash-look melamine', 'wood.oak.light'], ['ceviz folyo', 'wood.walnut.natural'], ['meşe membran', 'wood.oak.light']])('%s: %s in a calm photo', (name, slug) => expect(looks(name)[0]).toBe(slug));
  it('woodgrain laminate shows a wood; rough Turkish glass is glass and not pine', () => {
    for (const slug of looks('woodgrain laminate')) expect(slug).toMatch(/^wood\./);
    expect(looks('oluklu cam', false)).toEqual(always('glass.fluted'));
    expect(looks('füme cam', false)).toEqual(always('glass.smoked'));
    expect(looks('buzlu cam', false)).toEqual([null, null, null]);
    expect(familyOfName('cam', false).family?.family).toBe('pine');
  });
  it('prints keep their swatch: soft goods with a stone or wood motif, and a printed wood without a decor board', () => {
    for (const name of ['marble pattern rug', 'mermer desenli halı', 'marble print curtain', 'printed wood', 'floral printed wood', 'çiçek desenli ahşap', 'desenli kumaş']) expect(isPrintName(name), name).toBe(true);
    for (const name of ['printed oak laminate', 'mermer desenli mdf', 'ahşap desenli melamin', 'patterned marble laminate']) expect(isPrintName(name), name).toBe(false);
    for (const name of ['marble pattern rug', 'mermer desenli halı']) expect(looks(name)).toEqual(always('fabric.woven.fine'));
  });
  it('a word counts by where it stands: a grey stone is stone, a stone grey board is not', () => {
    for (const name of ['gri taş', 'grey stone', 'grey stone-look laminate', 'gri taş desenli laminat', 'marble patterned ceramic']) for (const slug of looks(name)) expect(slug, name).toMatch(/^stone\./);
    for (const name of ['cherry red mdf', 'kiraz kırmızısı mdf', 'ash white melamine', 'white veneer', 'beyaz kaplama']) for (const slug of looks(name)) expect(slug, name).toMatch(/^(melamine|lacquer)\./);
    expect(looks('dark veneer')).toEqual(always('wood.dark'));
    for (const slug of looks('light veneer')) expect(slug).toMatch(/^wood\./);
    for (const name of ['desenli ahşap', 'geometrik desenli ahşap']) expect(isPrintName(name), name).toBe(true);
    expect(isPrintName('ahşap desenli')).toBe(false);
  });
  it.each([
    ['brass curtain rod', 'brass'], ['perde rayı alüminyum', 'steel'], ['metal curtain rod', 'metal'], ['wood curtain rod', 'wood'], ['rattan rug', 'rattan'], ['curtain', 'fabric'], ['pvc deri', 'leather'], ['pvc rattan', 'rattan'],
    ['pvc plastic', 'plastic'], ['deri kaplama mdf', 'leather'], ['cam kapaklı mdf', 'glass'], ['buzlu cam mdf', 'glass'], ['füme cam melamin', 'glass'], ['çam kaplama', 'pine'], ['çam desenli melamin', 'pine'],
  ])('%s: %s', (name, family) => expect(familyOfName(name).family?.family).toBe(family));
  it('two shades of a marble leave it to the build\'s lightness; a stone has veins and no straight grain', () => {
    const at = (name: string, l: number) => { const named = familyOfName(name); return variantOf(named.family, named.finishes, facts({ declaredL: l, lab: [l, 1, 1] }), rows).slug; };
    expect([at('black and white marble', 6), at('black and white marble', 90)]).toEqual(['stone.marble.black-veined', 'stone.marble.white-grey']);
    expect(at('düz damarlı mermer', 78)).toBe('stone.marble.white-grey');
  });
  it('an answer about the finish keeps the grain and the decor of the name, in the first round and after a new colour', async () => {
    expect(namedMaterial('knotty_oak', 'matt oak').finishes).toEqual(['matt', 'rustic']);
    const first = await pickMaterials({ glb: await glbOf([{ name: 'marble-look mdf', rgb: [235, 235, 233] }, { name: 'ahşap desenli melamin', rgb: [180, 150, 110] }]), rows, regions: [region('ahşap desenli melamin', await photoOf([180, 150, 110]))], answers: { 'marble-look mdf': 'matt', 'ahşap desenli melamin': 'matt' } });
    expect(first.picks[0]!.slug).toBe('stone.marble.white-grey');
    expect(first.picks[1]!.slug).toMatch(/^wood\./);
    const next = await pickMaterials({ glb: await glbOf([{ name: 'marble-look mdf', rgb: [15, 15, 16] }]), rows, regions: [], kept: first.picks });
    expect(next.picks[0]!.slug).toBe('stone.marble.black-veined');
  });
  it('a dark knotty wood without a region is dark', async () => {
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'knotty dark wood', rgb: [40, 28, 20] }, { name: 'knotty black oak', rgb: [30, 28, 26] }]), rows, regions: [] });
    for (const pick of picks) { expect(pick.slug).toBe('wood.oak.rustic'); expect(pick.reference.linear[0]).toBeLessThan(0.03); }
  });
  it('plain boards, lacquer, plastic and metal stay flat; a lacquered species still needs its grain in the photo', () => {
    for (const name of ['melamine', 'beyaz melamin', 'mdf', 'laminate', 'white lacquer', 'parlak lake', 'plastic', 'desenli lake']) for (const slug of looks(name)) expect(slug, name).toMatch(/^(melamine|lacquer|plastic)\./);
    expect(looks('brushed steel')).toEqual(always('metal.steel.brushed'));
    expect(looks('meşe lake').map((slug) => slug!.split('.')[0])).toEqual(['lacquer', 'wood', 'lacquer']);
  });
  it('on a cloth a stone or wood pattern is a print', () => {
    expect(familyOfName('mermer desenli kumaş').family?.family).not.toBe('marble');
    expect(isPrintName('mermer desenli kumaş')).toBe(true);
  });
  it('an answer adds the pattern to a bare name; a knotty walnut without a region keeps the build\'s colour', async () => {
    const bare = await pickMaterials({ glb: await glbOf([{ name: 'wood', rgb: [160, 130, 95] }]), rows, regions: [], answers: { wood: 'knotty oak' } });
    expect(bare.picks[0]).toMatchObject({ slug: 'wood.oak.rustic', named: 'answer', reference: { origin: 'NO_REGION' } });
    const walnut = await pickMaterials({ glb: await glbOf([{ name: 'knotty walnut', rgb: [90, 60, 40] }]), rows, regions: [] });
    expect(walnut.picks[0]).toMatchObject({ slug: 'wood.oak.rustic', reference: { origin: 'NO_REGION_DECLARED' } });
  });
});

describe('OC-30 step 2: the pick', () => {
  const oak: Slab = { name: 'oak', rgb: [190, 160, 115] };
  it('reads the regions, refuses the wrong ones with why, and answers with the photo\'s colour', async () => {
    const good = await photoOf([185, 158, 118], 0.12), blue = await photoOf([60, 80, 170]);
    const { picks } = await pickMaterials({ glb: await glbOf([oak]), rows, regions: [region('oak', good), region('oak', blue, 1), { ...region('oak', good, 2), closeUp: true }, region('oak', good, 3)] });
    expect(picks[0]!.regions.map((row) => row.code)).toEqual(['ACCEPTED', 'REGION_COLOUR', 'REGION_CLOSE_UP', 'REGION_EXTRA']);
    expect(picks[0]).toMatchObject({ family: 'oak', named: 'name', revision: 1, reference: { origin: 'measured' }, reason: 'TEXTURE' });
    expect(picks[0]!.features.contrast).toBeGreaterThan(0.06);
  });
  it('two regions far apart in light: a lacquer takes the one nearer the build\'s colour, a wood the one nearer the library\'s', async () => {
    const light = await photoOf([125, 125, 125]), dark = await photoOf([60, 60, 60]);
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'lacquer', rgb: [70, 70, 70] }]), rows, regions: [region('lacquer', light), region('lacquer', dark, 1)] });
    expect(picks[0]!.reference).toMatchObject({ origin: 'measured', spread: 'REGION_SPREAD_PAIR' });
    expect(picks[0]!.reference.linear[0]).toBeCloseTo(lin(60), 2);
  });
  it('without a region a painted or dyed material keeps the build\'s colour; a wood takes the library\'s', async () => {
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'black_lacquer', rgb: [10, 10, 10] }, oak]), rows, regions: [] });
    expect(picks[0]!.reference).toMatchObject({ origin: 'NO_REGION_DECLARED' });
    expect(picks[0]!.reference.linear[0]).toBeCloseTo(lin(10), 4);
    expect(picks[1]!.reference).toMatchObject({ origin: 'NO_REGION', linear: rows.find((row) => row.slug === picks[1]!.slug)!.params.defaultLinear });
  });
  it('OC-39: a colour no region could show is the build\'s for a leather and for a wood far from its row\'s; a later round mends an older pick', async () => {
    const yellow: [number, number, number] = [235, 191, 5], small = await photoOf(yellow);
    const glb = await glbOf([{ name: 'yellow faux leather satin', rgb: yellow }, { name: 'green oak', rgb: [30, 110, 50] }]);
    const { picks } = await pickMaterials({ glb, rows, regions: [{ ...region('yellow faux leather satin', small), closeUp: true }], boards: true });
    for (const [i, rgb] of [yellow, [30, 110, 50]].entries()) {
      expect(picks[i]!.reference.origin).toBe('NO_REGION_DECLARED');
      picks[i]!.reference.linear.forEach((value, c) => expect(value).toBeCloseTo(lin(rgb[c]!), 2));
    }
    // The live chair's pick: the brown hide in its own colour. The next round, whatever it was asked, gives the declared yellow.
    const brown = rows.find((row) => row.slug === 'leather.smooth.brown')!;
    const old = { ...picks[0]!, slug: brown.slug, revision: brown.revision, reference: { origin: 'NO_REGION' as const, linear: [...brown.params.defaultLinear] as [number, number, number], photoContrast: null } };
    const mended = await pickMaterials({ glb, rows, regions: [], kept: [old], boards: true });
    mended.picks[0]!.reference.linear.forEach((value, c) => expect(value).toBeCloseTo(lin(yellow[c]!), 2));
    // Its mottles go too, and a declared colour near the hide's own (a dark brown, a grey) is taken as a new pick takes it.
    const { pattern: _pattern, ...bare } = old;
    for (const rgb of [yellow, [60, 40, 30], [70, 70, 75]] as [number, number, number][]) {
      const again = await pickMaterials({ glb: await glbOf([{ name: 'yellow faux leather satin', rgb }]), rows, regions: [], kept: [{ ...bare, patternOff: 'NO_BOX' as const }], boards: true });
      expect(again.picks[0]!.pattern).toEqual({ v: 1, kind: 'leather', even: true });
      expect(again.picks[0]!.patternOff).toBeUndefined();
      again.picks[0]!.reference.linear.forEach((value, c) => expect(value).toBeCloseTo(lin(rgb[c]!), 2));
    }
    // One a photo showed mottled keeps its hide.
    const mottled = await pickMaterials({ glb, rows, regions: [], kept: [{ ...bare, features: { ...bare.features, contrast: 0.3 }, patternOff: 'NO_WINDOW' as const }], boards: true });
    expect(mottled.picks[0]).toMatchObject({ patternOff: 'NO_WINDOW' });
  });
  it('an answer beats the name; a base\'s pick is kept as it was; a chosen colour is never refused for its distance', async () => {
    const glb = await glbOf([{ name: 'body', rgb: [240, 240, 240] }, oak]);
    const first = await pickMaterials({ glb, rows, regions: [], answers: { body: 'gloss lacquer' } });
    expect(first.picks[0]).toMatchObject({ slug: 'lacquer.gloss', named: 'answer' });
    const kept = { ...first.picks[1]!, slug: 'wood.oak.rustic' };
    const next = await pickMaterials({ glb, rows, regions: [region('body', await photoOf([60, 80, 170]))], kept: [kept], chosen: ['body'] });
    expect(next.picks[1]).toMatchObject({ slug: 'wood.oak.rustic', kept: true });
    expect(next.picks[0]!.regions[0]!.code).toBe('ACCEPTED');
  });
  it('questions: by itself only when no material that needs a region has one; never about metal, glass, trims or settled ones', async () => {
    const glb = await glbOf([oak, { name: 'white', rgb: [240, 240, 240] }, { name: 'chrome', rgb: [200, 200, 200], metallic: 1 }, { name: 'piping_cord', rgb: [90, 90, 90], size: 0.1 }]);
    const none = materialQuestions((await pickMaterials({ glb, rows, regions: [] })).picks);
    expect({ regions: none.regions.map((pick) => pick.material), families: none.families.map((pick) => pick.material), alone: none.alone }).toEqual({ regions: ['oak', 'white'], families: ['white'], alone: true });
    const some = materialQuestions((await pickMaterials({ glb, rows, regions: [region('white', await photoOf([236, 236, 236]))] })).picks);
    expect({ regions: some.regions.map((pick) => pick.material), alone: some.alone }).toEqual({ regions: ['oak'], alone: false });
    expect(materialQuestions((await pickMaterials({ glb, rows, regions: [], pins: [{ material: 'oak', parts: ['oak'] }], chosen: ['white'] })).picks).alone).toBe(false);
    // OC-33 (`sc-5g`): alone too when what has no region covers much of the surface; the default never does.
    const picks = (await pickMaterials({ glb, rows, regions: [region('white', await photoOf([236, 236, 236]))] })).picks;
    expect([materialQuestions(picks, PICK_ASK_AREA).alone, materialQuestions(picks, 0.9).alone, materialQuestions(picks).alone]).toEqual([true, false, false]);
  });
  it('a material only some of whose parts are pinned keeps its colour guard; one wholly pinned does not need it', async () => {
    const glb = await glbOf([oak]);
    const blue = [region('oak', await photoOf([60, 80, 170]))];
    expect((await pickMaterials({ glb, rows, regions: blue, pins: [{ material: 'oak', parts: ['leg'] }] })).picks[0]).toMatchObject({ regions: [{ code: 'REGION_COLOUR' }] });
    expect((await pickMaterials({ glb, rows, regions: blue, pins: [{ material: 'oak', parts: ['oak'] }] })).picks[0]).toMatchObject({ settled: true, reference: { origin: 'revised' } });
  });
  it('a revision that paints a material another colour gets that colour, and the revision after it keeps it', async () => {
    const fabric = (rgb: [number, number, number]): Slab => ({ name: 'fabric', rgb });
    const first = await pickMaterials({ glb: await glbOf([fabric([150, 150, 150])]), rows, regions: [region('fabric', await photoOf([140, 142, 145]))] });
    expect(first.picks[0]!.reference.origin).toBe('measured');
    const green = await pickMaterials({ glb: await glbOf([fabric([60, 120, 70])]), rows, regions: [], kept: materialPicksOf(JSON.parse(JSON.stringify(first.picks))) });
    expect(green.picks[0]).toMatchObject({ slug: 'fabric.woven.fine', kept: true, reference: { origin: 'revised' } });
    expect(green.picks[0]!.reference.linear[1]).toBeCloseTo(lin(120), 4);
    const after = await pickMaterials({ glb: await glbOf([fabric([60, 120, 70])]), rows, regions: [region('fabric', await photoOf([140, 142, 145]))], kept: materialPicksOf(JSON.parse(JSON.stringify(green.picks))) });
    expect(after.picks[0]!.reference).toEqual(green.picks[0]!.reference);
  });
  it('a revision from white to black marble, or from matt to gloss lacquer, takes the look that goes with it; a wood keeps its texture', async () => {
    const base = await pickMaterials({ glb: await glbOf([{ name: 'marble', rgb: [240, 240, 238] }, { name: 'body', rgb: [240, 240, 240], roughness: 0.6 }, oak]), rows, regions: [], answers: { body: 'lacquer' } });
    expect(base.picks.map((pick) => pick.slug).slice(0, 2)).toEqual(['stone.marble.white-grey', 'lacquer.matt']);
    const next = await pickMaterials({ glb: await glbOf([{ name: 'marble', rgb: [15, 15, 16] }, { name: 'body', rgb: [240, 240, 240], roughness: 0.1 }, { ...oak, rgb: [90, 70, 45] }]), rows, regions: [], kept: base.picks });
    expect(next.picks.map((pick) => pick.slug)).toEqual(['stone.marble.black-veined', 'lacquer.gloss', base.picks[2]!.slug]);
  });
  it('a perfectly flat region says wood is plain, not that nothing could be read', async () => {
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'wood', rgb: [200, 200, 200] }]), rows, regions: [region('wood', await photoOf([200, 200, 200]))] });
    expect(picks[0]).toMatchObject({ reason: 'PLAIN_MEASURED' });
  });
  it('stored picks read back; one that does not read is left out', async () => {
    const { picks } = await pickMaterials({ glb: await glbOf([oak]), rows, regions: [region('oak', await photoOf([185, 158, 118], 0.12))] });
    const back = materialPicksOf(JSON.parse(JSON.stringify([...picks, { material: 'x' }, null, { ...picks[0], reference: { origin: 'other', linear: [0, 0, 0] } }])));
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ material: 'oak', slug: picks[0]!.slug, revision: 1, reference: picks[0]!.reference });
    expect(materialPicksOf([{ ...picks[0], slug: '../x' }])[0]).toMatchObject({ slug: null, revision: null });
  });
});

describe('OC-30 step 6 (sc-5f): regions held to the product\'s mask', () => {
  /** The product is the left half of photo `photo`. */
  const left = (photo = 0): PhotoMask => ({ photo, width: 1080, height: 1440, data: Uint8Array.from({ length: 1080 * 1440 }, (_v, i) => (i % 1080 < 540 ? 1 : 0)) });
  const ON = [100, 100, 300, 300], OFF = [700, 100, 900, 300], EDGE = [440, 100, 640, 300];
  const grey: [number, number, number] = [150, 150, 150];
  const pick = async (regions: MaterialPickInput['regions'], over: Partial<MaterialPickInput> = {}) =>
    (await pickMaterials({ glb: await glbOf([{ name: 'grey_lacquer', rgb: grey }, { name: 'legs_lacquer', rgb: grey }]), rows, regions, masks: [left()], ...over })).picks;

  it('beside two regions on the product that agree one off it is left out; the share is recorded', async () => {
    const photo = await photoOf(grey);
    const [first] = await pick([region('grey_lacquer', photo, 0, ON), region('grey_lacquer', photo, 0, [100, 500, 300, 700]), region('grey_lacquer', photo, 0, EDGE)]);
    expect(first!.regions.map((row) => [row.code, row.onMask])).toEqual([['ACCEPTED', 1], ['ACCEPTED', 1], ['REGION_OFF_PRODUCT', expect.closeTo(0.5, 1)]]);
    expect(first).not.toHaveProperty('offProduct');
  });

  it.each([1, 2])('a mask that holds the one bad region and none of the %i good ones overrules nothing: all are used, and the agent is asked', async (good) => {
    const photo = await photoOf(grey), bad = await photoOf([112, 112, 112]);
    const regions = [region('grey_lacquer', bad, 1, ON), ...Array.from({ length: good }, (_v, i) => region('grey_lacquer', photo, 0, [700, 100 + 300 * i, 900, 300 + 300 * i])), region('legs_lacquer', photo, 0, ON)];
    const masks = [left(0), left(1)];
    const [held] = await pick(regions, { masks }), [plain] = await pick(regions, { masks: [] });
    expect(held!.regions.every((row) => row.code === 'ACCEPTED')).toBe(true);
    expect(held).toMatchObject({ offProduct: true, reference: plain!.reference });
  });

  it('when every region of a material is off the product they are used as without a mask, and asked about; believed once told', async () => {
    const photo = await photoOf(grey);
    const regions = [region('legs_lacquer', photo, 0, ON), region('grey_lacquer', photo, 0, OFF)];
    const picks = await pick(regions), plain = await pick(regions, { masks: [] });
    expect(picks[0]).toMatchObject({ offProduct: true, regions: [{ code: 'ACCEPTED', onMask: 0 }], reference: plain[0]!.reference, slug: plain[0]!.slug });
    expect(materialQuestions(picks)).toMatchObject({ offProduct: [{ material: 'grey_lacquer' }], alone: false, regions: [] });
    expect(materialQuestions(await pick(regions, { believed: ['grey_lacquer'] })).offProduct).toEqual([]);
    expect(materialQuestions(plain).offProduct).toEqual([]);
  });

  it('a mask nothing speaks for is not used: no region of the photo is on it', async () => {
    const photo = await photoOf(grey);
    const [first, second] = await pick([region('grey_lacquer', photo, 0, OFF), region('legs_lacquer', photo, 0, [700, 500, 900, 700])]);
    expect([first, second].map((entry) => [entry!.regions[0]!.code, entry!.regions[0]!.onMask, entry!.offProduct])).toEqual([['ACCEPTED', undefined, undefined], ['ACCEPTED', undefined, undefined]]);
  });

  it('nothing is left out when the regions on the product disagree with each other', async () => {
    const photo = await photoOf(grey), dark = await photoOf([112, 112, 112]);
    const regions = [region('grey_lacquer', photo, 0, ON), region('grey_lacquer', dark, 1, ON), region('grey_lacquer', await photoOf([132, 132, 132]), 2, OFF), region('legs_lacquer', photo, 2, ON)];
    const masks = [left(0), left(1), left(2)];
    const [held] = await pick(regions, { masks }), [plain] = await pick(regions, { masks: [] });
    expect(held!.regions.map((row) => row.code)).toEqual(['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
    expect(held!.reference).toEqual(plain!.reference);
  });

  it('a photo of another size than its mask, a colour the vendor chose: read as without a mask', async () => {
    const photo = await photoOf(grey);
    const regions = [region('legs_lacquer', photo, 0, ON), region('grey_lacquer', photo, 0, OFF)];
    const small: PhotoMask = { photo: 0, width: 64, height: 64, data: new Uint8Array(64 * 64) };
    expect((await pick(regions, { masks: [small] }))[0]).not.toHaveProperty('offProduct');
    expect((await pick(regions, { chosen: ['grey_lacquer'] }))[0]).not.toHaveProperty('offProduct');
  });
});

describe('OC-30 step 6b (B1): a glare veil is taken off a region\'s colour', () => {
  const brown: [number, number, number] = [0.24, 0.17, 0.09];
  const lit = (k: number, v: number): [number, number, number] => brown.map((x) => k * x + v) as [number, number, number];
  /** Linear RGB of a CIELAB colour (D65). */
  const lab = (l: number, a: number, b: number): [number, number, number] => {
    const f = (l + 16) / 116, inv = (t: number): number => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
    const [x, y, z] = [0.95047 * inv(f + a / 500), inv(f), 1.08883 * inv(f - b / 200)];
    return [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
  };
  const near = (a: readonly number[] | null, b: readonly number[]) => a!.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 3));

  it('shade alone is never a veil: the same colour under more and less light stays as it is', () => {
    const colours = [brown, lit(0.5, 0), lit(2, 0)];
    expect(withoutVeil(colours, brown)).toEqual({ colours, veils: [null, null, null] });
  });
  it('a lamp over it: what is left is the material in that light', () => {
    const out = withoutVeil([brown, lit(1.5, 0.2)], brown);
    expect(out.veils).toEqual([null, expect.closeTo(0.44, 1)]);
    near(out.colours[1]!, lit(1.5, 0));
  });
  it('a pale floor is not this material under a lamp: more white than half, or less light than the clear region', () => {
    for (const [clear, floor] of [[lab(72, 2, 13), lab(88, 0, 4)], [lab(70, 2, 12), lab(80, 0, 5)]] as const) expect(withoutVeil([clear, floor], clear)).toEqual({ colours: [[...clear], null], veils: [null, 1] });
  });
  it('a grey has no ratio to compare; the clear region needs the declared colour on its side', () => {
    const grey: [number, number, number][] = [[0.2, 0.2, 0.2], [0.5, 0.5, 0.49]];
    expect(withoutVeil(grey, grey[0]!).veils).toEqual([null, null]);
    const colours = [brown, lit(1.5, 0.2), lit(1.55, 0.2)];
    expect(withoutVeil(colours, lit(1.5, 0.2)).veils).toEqual([null, null, null]);
    expect(withoutVeil(colours, brown).veils.filter((veil) => veil !== null)).toHaveLength(2);
  });
  it.each([
    ['white', [90, 0, 3], [62, 2, 10]], ['linen', [82, 1, 7], [56, 3, 11]], ['white oak', [78, 2, 11], [55, 6, 20]], ['oak', [74, 3, 16], [58, 8, 30]],
  ] as [string, [number, number, number], [number, number, number]][])('%s: a warm shaded patch does not turn the lit one, which is the declared colour, into a veil', (_name, right, shaded) => {
    const colours = [lab(...right), lab(...shaded)];
    expect(withoutVeil(colours, lab(...right))).toEqual({ colours, veils: [null, null] });
  });
  it('a mask leaves a region out only beside two that agree: a good one taken for a veil is no agreement', async () => {
    const rgbOf = (l: number, a: number, b: number): [number, number, number] => lab(l, a, b).map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))) as [number, number, number];
    const white = rgbOf(90, 0, 3), good = await photoOf(white), shaded = await photoOf(rgbOf(62, 2, 10));
    const mask: PhotoMask = { photo: 0, width: 1080, height: 1440, data: Uint8Array.from({ length: 1080 * 1440 }, (_v, i) => (i % 1080 < 540 ? 1 : 0)) };
    const regions = [region('white_lacquer', shaded, 1), region('white_lacquer', good, 0), region('white_lacquer', good, 0, [700, 100, 900, 300])];
    const pick = async (masks: PhotoMask[]) => (await pickMaterials({ glb: await glbOf([{ name: 'white_lacquer', rgb: white }]), rows, regions, masks })).picks[0]!;
    const held = await pick([mask, { ...mask, photo: 1 }]);
    expect(held.features.lab[0]).toBeGreaterThan(85);
    expect(held.reference).toEqual((await pick([])).reference);
  });
  it('OC-34: most regions veiled against one: the one is odd, and nothing is taken off (own rows only)', () => {
    const colours = [lab(50, 3, 13), lab(79, 0.3, 9.6), lab(74, 0.7, 10.6)], declared = lab(58, 9, 27);
    expect(withoutVeil(colours, declared, true)).toEqual({ colours, veils: [null, null, null] });
    expect(withoutVeil(colours, declared).veils.filter((veil) => veil !== null)).toHaveLength(2);
  });
  it('in a pick: the lightest of what is left, the veiled region without a say in the contrast; not for a stone', async () => {
    const shade = await photoOf([96, 74, 50], 0.1), sun = await photoOf([139, 108, 74], 0.1), glare = await photoOf([205, 187, 168]);
    const pick = async (name: string) => (await pickMaterials({ glb: await glbOf([{ name, rgb: [139, 108, 74] }]), rows, regions: [region(name, shade), region(name, sun, 1), region(name, glare, 2)] })).picks[0]!;
    const oak = await pick('oak');
    expect(oak.regions.map((row) => row.veil)).toEqual([undefined, undefined, 1]);
    // The lit face (its darker stripes), not the shaded one (0.12).
    expect(oak.reference.linear[0]).toBeGreaterThan(0.18);
    expect((await pick('marble')).regions.every((row) => row.veil === undefined)).toBe(true);
  });
});

describe('OC-30 step 6b (B2): the grain of a pick', () => {
  it('a direction word beside a grain word is not a streaky pattern; a long answer keeps its directions', () => {
    expect(familyOfName('ceviz, dikey damarlı').finishes).toEqual([]);
    expect(familyOfName('damarlı ceviz').finishes).toEqual(['veined']);
    const long = 'natural light oak with visible cathedral figure, vertical grain, front to back grain';
    expect(answeredFamilies([`oak: ${long}`], ['oak'])).toEqual({ oak: long });
  });
  const boards = async (names: string[]): Promise<Uint8Array> => {
    const doc = new Document(), buffer = doc.createBuffer(), scene = doc.createScene(), material = doc.createMaterial('oak').setBaseColorFactor([lin(150), lin(120), lin(80), 1]).setRoughnessFactor(0.6).setMetallicFactor(0);
    for (const name of names) {
      const flat = name.startsWith('top');
      const p = [0, 1, 2, 3].flatMap((i) => (flat ? [i & 1 ? 0.9 : 0, 0.7, i & 2 ? 0.4 : 0] : [i & 1 ? 0.9 : 0, i & 2 ? 0.2 : 0, 0.4]));
      scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(doc.createPrimitive().setMaterial(material).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(p)).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2, 1, 3, 2])).setBuffer(buffer)))));
    }
    return new NodeIO().writeBinary(doc);
  };
  it('up and down stripes on a front turn it; the part must be known; words fill in; it is stored and read back', async () => {
    const photo = await photoOf([150, 120, 80], 0.15);
    const pick = async (names: string[], over: Partial<MaterialPickInput['regions'][number]> = {}, answers = {}) =>
      (await pickMaterials({ glb: await boards(names), rows, answers, regions: [{ ...region('oak', photo), front: true, ...over }] })).picks[0]!;
    const found = await pick(['drawer', 'top'], { part: 'drawer' });
    expect(found.grain).toEqual({ front: 'vertical', from: { front: 'measured' } });
    expect(found.regions[0]).toMatchObject({ streaks: expect.closeTo(90, 0), facing: 'front' });
    expect((await pick(['drawer', 'top'])).grain).toBeUndefined();
    expect((await pick(['drawer', 'top'], {}, { oak: 'oak, vertical grain' })).grain).toMatchObject({ front: 'vertical', from: { front: 'said' } });
    expect((await pick(['top'])).grain).toEqual({ flat: 'depth', from: { flat: 'measured' } });
    expect(materialPicksOf(JSON.parse(JSON.stringify([found])))[0]!.grain).toEqual(found.grain);
    // A pale thing found not to be this wood does not contradict its grain.
    const across = await sharp(await photoOf([178, 163, 138], 0.1)).rotate(90).png().toBuffer();
    const both = (await pickMaterials({ glb: await boards(['drawer']), rows, regions: [{ ...region('oak', photo), front: true }, { ...region('oak', across, 1), front: true }] })).picks[0]!;
    expect(both.regions[1]).toMatchObject({ code: 'ACCEPTED', veil: 1 });
    expect(both.grain).toEqual({ front: 'vertical', from: { front: 'measured' } });
  });
});

describe('OC-34: the rows that wait for a review, and the board around a box', () => {
  const look = (name: string, over: Partial<PickFacts> = {}, from = pool) => { const named = familyOfName(name, true); return variantOf(named.family, named.finishes, facts({ own: true, ...over }), from).slug; };
  it('frosted glass takes its own rows, clear and plain fluted glass do not', () => {
    expect([look('fluted frosted glass'), look('frosted glass'), look('buzlu cam'), look('fluted glass'), look('clear glass', { declaredL: 90 })]).toEqual(['glass.fluted.frosted', 'glass.frosted', 'glass.frosted', 'glass.fluted', 'glass.clear']);
    expect([look('fluted frosted glass', {}, rows), look('frosted glass', {}, rows)]).toEqual(['glass.fluted', null]);
  });
  it('black marble is the sparse one, named or measured; a white or beige one is not touched', () => {
    expect([look('black marble with fine white veins', { declaredL: 5, lab: [14, 1, 1], contrast: null }), look('marble', { declaredL: 5, lab: [44, 1, 2], contrast: 0.4 })]).toEqual(['stone.marble.black-fine', 'stone.marble.black-fine']);
    expect(look('white marble')).toBe('stone.marble.white-grey');
    expect(look('marble', { declaredL: 78, lab: [78, 3, 14], contrast: 0.1 })).toBe('stone.marble.beige');
  });

  it('a coloured or grey marble, one whose colour somebody chose, and an older version keep the row that takes a colour', () => {
    const black = { declaredL: 5, lab: [14, 1, 1], contrast: null };
    expect([look('dark green marble', { ...black, lab: [22, -14, 6] }), look('dark marble', { ...black, declaredL: 40, lab: [40, 0, 1] }), look('black marble', { ...black, chosen: true }), look('black marble', { ...black, own: false })])
      .toEqual(Array(4).fill('stone.marble.black-veined'));
  });
  it('whichever black row is in the pool, black marble is black', () => {
    const black = { declaredL: 5, lab: [14, 1, 1], contrast: null }, only = (...gone: string[]) => pool.filter((row) => !gone.includes(row.slug));
    for (const name of ['black marble', 'siyah mermer', 'marble', 'black veined marble', 'marble white veins']) {
      expect(look(name, black, only('stone.marble.black-veined')), name).toBe('stone.marble.black-fine');
      expect(look(name, black, only('stone.marble.black-fine')), name).toBe('stone.marble.black-veined');
    }
  });

  /** A photo of a streaked board (light and dark streaks 60 px wide) from x 100 to 900, on a grey floor. */
  const LIGHT: [number, number, number] = [196, 150, 100], DARK: [number, number, number] = [146, 106, 72];
  async function board(beside: [number, number, number] = [150, 150, 152]): Promise<Buffer> {
    const w = 1080, h = 1080, data = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const on = x >= 100 && x < 900 && y >= 200 && y < 800, c = on ? (Math.floor(x / 60) % 2 === 0 ? LIGHT : DARK) : beside;
      for (let i = 0; i < 3; i++) data[(y * w + x) * 3 + i] = c[i]!;
    }
    return sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  }
  const l = (rgb: readonly number[]): number => linearToLabExact(rgb.map(lin))[0];
  it('a box on one light streak: the tint takes the board, the box keeps its own report', async () => {
    const photo = await board();
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'walnut', rgb: [150, 110, 72] }]), rows, boards: true, regions: [region('walnut', photo, 0, [482, 400, 538, 520])] });
    const pick = picks[0]!, read = pick.regions[0]!;
    expect(read.lab![0]).toBeCloseTo(l(LIGHT), 0);
    const target = linearToLabExact(pick.reference.linear)[0];
    expect(target).toBeLessThan(l(LIGHT) - 5);
    expect(target).toBeGreaterThan(l(DARK) + 3);
    expect(pick.reference.photoContrast!).toBeGreaterThan(0.1);
    expect(pick.features.contrast!).toBeLessThan(0.05);
  });
  it('the board ends where another material starts, whatever its lightness, and never leaves the photo', async () => {
    for (const beside of [[150, 150, 152], [240, 240, 238], [30, 30, 32]] as [number, number, number][]) {
      const read = await readBoard(await board(beside), { x0: 130, y0: 230, x1: 430, y1: 430 });
      expect(read!.reach.x0).toBeGreaterThanOrEqual(100 - 38);
      expect(read!.reach.y0).toBeGreaterThanOrEqual(200 - 25);
      expect(linearToLabExact(read!.linear)[2]).toBeGreaterThan(15);
    }
    const edge = await readBoard(await photoOf([150, 110, 72]), { x0: 0, y0: 0, x1: 200, y1: 200 });
    expect(edge!.reach).toEqual({ x0: 0, y0: 0, x1: 400, y1: 400 });
  });
  /** A box of one wood; ten pixels to its right another thing starts. */
  const beside = async (wood: [number, number, number], other: [number, number, number], on?: (strip: { x0: number; x1: number }) => boolean) => {
    const rgb = (lab: [number, number, number]) => labToLinear(lab).map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
    const [a, b] = [rgb(wood), rgb(other)], w = 1080, h = 700, data = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) data[(y * w + x) * 3 + c] = (x < 510 ? a : b)[c]!;
    return (await readBoard(await sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer(), { x0: 300, y0: 250, x1: 500, y1: 450 }, on))!;
  };
  it.each([
    ['grey wood, beige wall', [59, 0, 5], [85, 2, 10]], ['grey wood, oak floor', [59, 0, 5], [62, 4, 16]], ['grey wood, blue-grey wall', [59, 0, 5], [70, 0, -6]], ['pale oak, warm white wall', [74, 0, 15], [90, 1, 10]],
    ['dark wood, brown leather', [20, 3, 6], [35, 10, 12]], ['pale oak, its own face in deep shade', [74, 0, 15], [48, 0, 11]], ['oak, white lacquer', [67, 0, 25], [90, 0, 2]],
  ] as [string, [number, number, number], [number, number, number]][])('%s: the board stays on its own', async (_name, wood, other) => {
    const read = await beside(wood, other);
    expect(read.reach.x1).toBeLessThanOrEqual(525);
    expect(Math.abs(linearToLabExact(read.linear)[0] - wood[0])).toBeLessThan(1.5);
  });
  it('a wooden floor of the same colour is told apart by the mask alone', async () => {
    expect((await beside([67, 0, 25], [64, 1, 24])).reach.x1).toBeGreaterThan(600);
    expect((await beside([67, 0, 25], [64, 1, 24], (strip) => strip.x1 <= 510)).reach.x1).toBeLessThanOrEqual(510);
  });
  it('a large board on the largest stored photo is read in time', async () => {
    const w = 1536, h = 2048, data = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = Math.floor(x / 90) % 2 === 0 ? LIGHT : DARK; for (let c = 0; c < 3; c++) data[(y * w + x) * 3 + c] = k[c]!; }
    const photo = await sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    const at = process.cpuUsage().user;
    expect((await readBoard(photo, { x0: 400, y0: 600, x1: 1080, y1: 1290 }))!.contrast).toBeGreaterThan(0.1);
    expect((process.cpuUsage().user - at) / 1e6).toBeLessThan(6);
  }, 60_000);
  it('two readings of a pale wood that agree both count; an older version reads the box', async () => {
    const pale = [labToLinear([74, 0, 16]), labToLinear([77, 0, 12])];
    expect(withoutVeil(pale, pale[0]!, true).veils).toEqual([null, null]);
    const photo = await board();
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'walnut', rgb: [150, 110, 72] }]), rows, regions: [region('walnut', photo, 0, [482, 400, 538, 520])] });
    expect(picks[0]!.regions[0]!.board).toBeUndefined();
    expect(linearToLabExact(picks[0]!.reference.linear)[0]).toBeCloseTo(l(LIGHT), 0);
  });
  it('R7: a leather carries its measured contrast as a ceiling, in sc-5g only, and through storage', async () => {
    const of = async (boards?: boolean) => (await pickMaterials({ glb: await glbOf([{ name: 'leather', rgb: [150, 120, 95] }]), rows, ...(boards ? { boards } : {}), regions: [region('leather', await photoOf([150, 120, 95], 0.05))] })).picks;
    const picks = await of(true);
    expect(picks[0]!.reference).toMatchObject({ calm: true, photoContrast: expect.any(Number) });
    expect(materialPicksOf(JSON.parse(JSON.stringify(picks)))[0]!.reference.calm).toBe(true);
    expect((await of())[0]!.reference.calm).toBeUndefined();
  });
  it('only wood is read on its board', async () => {
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'linen', rgb: [190, 150, 100] }]), rows, boards: true, regions: [region('linen', await board(), 0, [482, 400, 538, 520])] });
    expect(picks[0]!.regions[0]!.board).toBeUndefined();
    expect(linearToLabExact(picks[0]!.reference.linear)[0]).toBeCloseTo(l(LIGHT), 0);
  });
  it('24 large boxes on full-size photos are read well inside the pick\'s 30 s', async () => {
    const w = 1536, h = 2048, data = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = Math.floor(x / 90) % 2 === 0 ? LIGHT : DARK; for (let c = 0; c < 3; c++) data[(y * w + x) * 3 + c] = k[c]!; }
    const photo = await sharp(data, { raw: { width: w, height: h, channels: 3 } }).jpeg().toBuffer();
    const at = process.cpuUsage().user;
    for (let i = 0; i < 24; i++) expect((await readBoard(photo, { x0: 400, y0: 600, x1: 1080, y1: 1290 }))!.contrast).toBeGreaterThan(0.1);
    expect((process.cpuUsage().user - at) / 1e6).toBeLessThan(20);
  }, 60_000);

  describe('R8: what is named keeps its own kind', () => {
    const settled = (name: string) => familyOfName(name, true, true).family?.family ?? null;
    it.each([
      ['matt beige chenille woven fabric', 'chenille'], ['black powder coat steel', 'powder coat'], ['oak walnut', 'oak'], ['cotton velvet', 'velvet'], ['plastic rattan weave', 'rattan'], ['lacquered steel', 'lacquer'], ['walnut_brass', 'walnut'],
      ['woven cotton', 'woven'], ['white', null],
    ])('%s: %s', (name, family) => expect(settled(name)).toBe(family));
    it.each([
      ['walnut_top', 'brass trimmed walnut', 'walnut'], ['seat', 'brass-studded leather', 'leather'], ['seat', 'chrome framed velvet', 'velvet'], ['top', 'steel edged oak', 'oak'], ['top', 'brass rimmed marble', 'marble'],
      ['brass_cap', 'brass cap on a walnut leg', 'brass'], ['handle', 'chrome plated plastic', 'chrome'],
    ])('%s, answered %s: %s', (name, answer, family) => expect(namedMaterial(name, answer, true, true).family?.family).toBe(family));
    it('black granite is dark, whatever its polish reflects', () => expect(['stone.marble.black-veined', 'stone.marble.black-fine']).toContain(look('black granite', { declaredL: 5, lab: [45, 0, 1], contrast: 0.1 }, rows)));
    it('older versions still read two families as none', () => expect(familyOfName('matt beige chenille woven fabric').family).toBeNull());
    it('no cloth, skin, wood, stone or metal ends as paint, whatever rows are missing', () => {
      for (const name of ['matt beige chenille woven fabric', 'grey fabric', 'velvet', 'leather', 'granite', 'oak', 'rattan', 'black powder coat steel', 'copper']) for (const from of [pool, rows, rows.filter((row) => row.class !== 'fabric'), rows.filter((row) => row.class !== 'leather')]) {
        const family = familyOfName(name, true, true).family!, slug = variantOf(family, [], facts({ own: true }), from).slug;
        if (slug) expect(from.find((row) => row.slug === slug)!.class, name).toBe(family.class);
      }
      expect(look('granite')).toMatch(/^stone\./);
    });
    it('a large material that says nothing is asked about by itself', async () => {
      const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'body', rgb: [150, 120, 95] }]), rows, boards: true, regions: [region('body', await photoOf([150, 120, 95]))] });
      expect(materialQuestions(picks, PICK_ASK_AREA)).toMatchObject({ alone: true, families: [{ material: 'body' }] });
      expect(materialQuestions(picks).alone).toBe(false);
    });
  });

  const cloth = async (name: string, colours: [number, number, number][], boards = true, depth = 0) => (await pickMaterials({
    glb: await glbOf([{ name, rgb: colours[0]! }]), rows, ...(boards ? { boards } : {}), regions: await Promise.all(colours.map(async (rgb, i) => region(name, await photoOf(rgb, depth), i))),
  })).picks[0]!;
  it('R11: a loud weave takes the coarse row, a quiet one and an older version the fine one', () => {
    expect([look('woven fabric', { contrast: 0.5 }), look('woven fabric', { contrast: 0.06 }), look('woven fabric', { contrast: null }), look('woven fabric', { contrast: 0.5, own: false })])
      .toEqual(['fabric.woven.coarse', 'fabric.woven.fine', 'fabric.woven.fine', 'fabric.woven.fine']);
  });
  it('R12: regions of a cloth that disagree: between the middle one and the lightest that is not in the sun, in the hue most of them have', async () => {
    const at = async (greys: number[], boards = true) => linearToLabExact((await cloth('grey fabric', greys.map((v) => [v, v, v]), boards)).reference.linear)[0];
    const [middle, lightest] = [lin(88), lin(132)];
    expect(await at([84, 88, 132])).toBeCloseTo(linearToLabExact([0, 1, 2].map(() => (middle + lightest) / 2))[0], 0);
    expect(await at([90, 226])).toBeCloseTo(l([90, 90, 90]), 0);
    expect(await at([84, 88, 230])).toBeCloseTo(l([88, 88, 88]), 0);
    const washed = (await cloth('beige fabric', [[171, 153, 139], [173, 168, 166], [115, 103, 94]])).reference.linear;
    // The hue of the two in warm light, not the window's white one.
    expect(linearToLabExact(washed)[2]).toBeGreaterThan(8);
    const bounced = linearToLabExact((await cloth('beige fabric', [[150, 140, 125], [200, 150, 135], [120, 112, 100]])).reference.linear);
    expect(bounced[1]).toBeLessThan(4);
    expect(await at([84, 88, 132], false)).toBeCloseTo(l([88, 88, 88]), 0);
  });
  it('R13: a cloth with a known scale keeps the pattern seen across a room, through storage; not without a scale or for an older version', async () => {
    const at = async (over: Partial<MaterialPickInput>) => (await pickMaterials({ glb: await glbOf([{ name: 'woven fabric', rgb: [120, 110, 100] }]), rows, boards: true, regions: [region('woven fabric', await photoOf([120, 110, 100], 0.12), 2)], ...over })).picks;
    const seen = await at({ mmPerPx: { 2: 2 } });
    expect(seen[0]!.reference.view).toBeGreaterThan(0.02);
    expect(materialPicksOf(JSON.parse(JSON.stringify(seen)))[0]!.reference.view).toBe(seen[0]!.reference.view);
    const others: Partial<MaterialPickInput>[] = [{}, { mmPerPx: { 0: 2 } }, { mmPerPx: { 2: 2 }, boards: false }, { mmPerPx: { 2: 9 } }];
    for (const over of others) expect((await at(over))[0]!.reference.view).toBeUndefined();
  });
  it('R14: the hint\'s colour word bounds the measured colour of the material it names, and the stored pick says so', async () => {
    const at = async (hint?: string, boards = true) => (await pickMaterials({ glb: await glbOf([{ name: 'velvet', rgb: [140, 85, 88] }, { name: 'oak', rgb: [170, 130, 90] }]), rows, boards, ...(hint ? { said: saidColours(hint) } : {}), regions: [region('velvet', await photoOf([140, 85, 88])), region('oak', await photoOf([170, 130, 90]))] })).picks;
    const [plain, said] = [await at(), await at('kadife koyu kahverengi')];
    const lab = (picks: Awaited<ReturnType<typeof at>>, i: number) => linearToLabExact(picks[i]!.reference.linear);
    expect(lab(plain, 0)[1]).toBeGreaterThan(18);
    expect(lab(said, 0)[0]).toBeLessThan(35.1);
    expect(lab(said, 0)[2]).toBeGreaterThan(8);
    expect(said[1]!.reference).toEqual(plain[1]!.reference);
    expect(materialPicksOf(JSON.parse(JSON.stringify(said)))[0]!.reference.said).toBe(true);
    expect((await at('kadife koyu kahverengi', false))[0]!.reference).toEqual((await at(undefined, false))[0]!.reference);
  });
  it('R14: the word is about the largest material (of its class) or about none: not a kept, chosen, wooden or twice named one', async () => {
    const glb = await glbOf([{ name: 'velvet_cushion', rgb: [220, 180, 40] }, { name: 'velvet', rgb: [170, 100, 100], size: 3 }, { name: 'oak', rgb: [170, 130, 90], size: 2 }]);
    const at = async (hint: string, over: Partial<MaterialPickInput> = {}) => {
      const run = async (said: MaterialPickInput['said']) => (await pickMaterials({ glb, rows, boards: true, regions: [], ...over, ...(said ? { said } : {}) })).picks;
      const [plain, held] = [await run(undefined), await run(saidColours(hint))];
      return held.filter((entry, i) => JSON.stringify(entry.reference) !== JSON.stringify(plain[i]!.reference)).map((entry) => entry.material);
    };
    expect(await at('koyu gri kadife')).toEqual(['velvet']);
    expect(await at('koyu gri')).toEqual(['velvet']);
    expect(await at('koyu gri deri')).toEqual([]);
    const wooden = await glbOf([{ name: 'velvet', rgb: [170, 100, 100] }, { name: 'oak', rgb: [170, 130, 90], size: 2 }]);
    expect(await at('koyu gri', { glb: wooden })).toEqual([]);
    expect(await at('koyu gri kadife, kırmızı kadife')).toEqual([]);
    const settled = await at('koyu gri kadife', { chosen: ['velvet', 'velvet_cushion'] });
    expect(settled).toEqual([]);
  });
  it('R8: a name that says only the class does not beat an answer that says several things', () => {
    const at = (name: string, answer: string) => namedMaterial(name, answer, true, true).family?.family;
    expect([at('sofa_fabric', 'matt beige chenille woven fabric'), at('metal_legs', 'white powder coat steel'), at('walnut_top', 'brass trimmed walnut')]).toEqual(['chenille', namedMaterial('x', 'powder coat', true, true).family?.family, 'walnut']);
  });
  it('R9: brushed velvet takes its dark strokes, its sheen the light ones, and storage keeps both', async () => {
    const w = 1080, h = 1440, data = Buffer.alloc(w * h * 3), tone = [[96, 60, 60], [150, 110, 110]] as const;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) { const k = Math.abs(((x / 40) % 2) - 1); data[(y * w + x) * 3 + c] = Math.round(tone[0][c]! + k * (tone[1][c]! - tone[0][c]!)); }
    const brushed = await sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    const { picks } = await pickMaterials({ glb: await glbOf([{ name: 'velvet', rgb: [120, 82, 82] }]), rows, boards: true, regions: [region('velvet', brushed)] });
    expect(picks[0]!.reference.origin).toBe('measured');
    expect(Math.abs(linearToLabExact(picks[0]!.reference.linear)[0] - l(tone[0]))).toBeLessThan(4);
    expect(Math.abs(linearToLabExact(picks[0]!.reference.pile!)[0] - l(tone[1]))).toBeLessThan(4);
    expect(materialPicksOf(JSON.parse(JSON.stringify(picks)))[0]!.reference.pile).toEqual(picks[0]!.reference.pile);
  });
  it('R10: pearl and even leather take their rows once they are in the pool', () => {
    const leather = (over: Partial<PickFacts>, from = pool) => look('leather', { lab: [55, 4, 14], ...over }, from);
    expect([leather({ pearl: true }), leather({ contrast: 0.05 }), leather({ contrast: 0.15 }), leather({ pearl: true, own: false }), leather({ pearl: true }, rows)])
      .toEqual(['leather.pearl', 'leather.even', 'leather.smooth.brown', 'leather.smooth.brown', 'leather.smooth.brown']);
  });
  it('a gloss-only revision keeps the marble, and a colour chosen in an earlier round', async () => {
    const at = async (roughness: number, over: Partial<MaterialPickInput>) => (await pickMaterials({ glb: await glbOf([{ name: 'black_marble', rgb: [14, 14, 16], roughness }]), rows: pool, boards: true, regions: [], ...over })).picks;
    for (const [over, slug] of [[{ chosen: ['black_marble'] }, 'stone.marble.black-veined'], [{ rows }, 'stone.marble.black-veined'], [{}, 'stone.marble.black-fine']] as [Partial<MaterialPickInput>, string][]) {
      const kept = materialPicksOf(JSON.parse(JSON.stringify(await at(0.12, over))));
      expect(kept[0]!.slug).toBe(slug);
      expect((await at(0.4, { kept }))[0]!.slug).toBe(slug);
    }
    const kept = materialPicksOf(JSON.parse(JSON.stringify(await at(0.12, {}))));
    expect((await at(0.12, { kept, pins: [{ material: 'black_marble', parts: ['another'] }] }))[0]!.slug).toBe('stone.marble.black-veined');
    const hide = async (roughness: number, over: Partial<MaterialPickInput>) => (await pickMaterials({ glb: await glbOf([{ name: 'leather', rgb: [150, 120, 95], roughness }]), rows: pool, boards: true, regions: [region('leather', await photoOf([150, 120, 95], 0.02))], ...over })).picks;
    expect((await hide(0.8, { kept: await hide(0.5, { rows }) }))[0]!.slug).toBe('leather.smooth.brown');
    expect((await at(0.12, { pins: [{ material: 'black_marble', parts: ['another'] }] }))[0]!.slug).toBe('stone.marble.black-veined');
  });

  describe('OC-35: the pattern of the product\'s own photo', () => {
    /** Ribs of a cloth, 1080 x 1440. */
    const ribbed = async (rgb: readonly number[], depth = 0.12): Promise<Buffer> => {
      const w = 1080, h = 1440, data = Buffer.alloc(w * h * 3), rib = Array.from({ length: w }, (_v, x) => 1 + depth * Math.sin(x * 2.2));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) data[(y * w + x) * 3 + c] = Math.min(255, Math.round(rgb[c]! * rib[x]!));
      return sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    };
    const sofa = async (over: Partial<MaterialPickInput> = {}) => (await pickMaterials({ glb: await glbOf([{ name: 'woven fabric', rgb: [160, 140, 120] }]), rows, boards: true, mmPerPx: { 2: 0.9 }, regions: [region('woven fabric', await ribbed([160, 140, 120]), 2)], ...over })).picks[0]!;
    it('says where it is, or why not, and an older version says nothing', async () => {
      const seen = await sofa();
      expect(seen.patternOff ?? seen.regions[0]!.code).toBe('ACCEPTED');
      expect(seen.pattern).toMatchObject({ v: 1, kind: 'woven', photo: 2, mm: 0.9 });
      expect((await sofa({ mmPerPx: {} })).patternOff).toBe('NO_SCALE');
      const four = ['a', 'b', 'c', 'd'].map((id) => `woven fabric ${id}`);
      const { picks } = await pickMaterials({ glb: await glbOf(four.map((name, i) => ({ name, rgb: [160, 140, 120], size: 0.2 + 0.1 * i }))), rows, boards: true, regions: [] });
      expect(picks.map((pick) => pick.patternOff)).toEqual(['LIMIT', 'NO_BOX', 'NO_BOX', 'NO_BOX']);
      expect(materialPicksOf(JSON.parse(JSON.stringify(picks)))[0]!.patternOff).toBe('LIMIT');
      expect((await sofa({ uneven: [2] })).patternOff).toBe('NO_SCALE');
      expect((await sofa({ regions: [] })).patternOff).toBe('NO_BOX');
      const old = await sofa({ boards: false });
      expect([old.pattern, old.patternOff]).toEqual([undefined, undefined]);
    });
    it('storage and a revision keep it, under a new colour too', async () => {
      const first = await sofa(), stored = materialPicksOf(JSON.parse(JSON.stringify([first])));
      expect(stored[0]!.pattern).toEqual(first.pattern);
      expect((await sofa({ kept: stored, regions: [] })).pattern).toEqual(first.pattern);
      const blue = await sofa({ kept: stored, regions: [], glb: await glbOf([{ name: 'woven fabric', rgb: [60, 80, 140] }]) });
      expect([blue.reference.origin, blue.pattern]).toEqual(['revised', first.pattern]);
      expect(materialPicksOf([{ ...stored[0]!, pattern: { ...first.pattern, x1: 9 } }])[0]).not.toHaveProperty('pattern');
    });
    it('an even leather that shows no grain gets the drawn one, a mottled one keeps its row', async () => {
      const leather = async (depth: number, mm: number) => (await pickMaterials({ glb: await glbOf([{ name: 'leather', rgb: [150, 120, 95] }]), rows: pool, boards: true, mmPerPx: { 0: mm }, regions: [region('leather', await photoOf([150, 120, 95], depth))] })).picks[0]!;
      expect((await leather(0.005, 0.9)).pattern).toEqual({ v: 1, kind: 'leather', even: true });
      // OC-39: one too far away to show it says no more than one that shows nothing.
      expect((await leather(0.005, 3)).pattern).toEqual({ v: 1, kind: 'leather', even: true });
    });
    it('P8: a coloured leather whose boxes disagree lies towards the lightest, a grey one does not', async () => {
      const at = async (tones: [number, number, number][]) => linearToLabExact((await pickMaterials({ glb: await glbOf([{ name: 'leather', rgb: tones[0]! }]), rows: pool, boards: true, regions: await Promise.all(tones.map(async (rgb, i) => region('leather', await photoOf(rgb, 0), i))) })).picks[0]!.reference.linear)[0];
      expect(await at([[146, 126, 106], [178, 154, 124], [120, 103, 82]])).toBeGreaterThan(l([146, 126, 106]) + 3);
      expect(await at([[84, 84, 84], [88, 88, 88], [132, 132, 132]])).toBeCloseTo(l([88, 88, 88]), 0);
    });
    it('P7: a velvet\'s tone is the middle of its boxes\' dark strokes, its sheen at most 25 L* over it', async () => {
      const strokes = async (dark: number, light: number): Promise<Buffer> => {
        const w = 1080, h = 1440, data = Buffer.alloc(w * h * 3);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = dark + (light - dark) * Math.abs(((x / 40) % 2) - 1); data.set([v, v * 0.66, v * 0.62], (y * w + x) * 3); }
        return sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
      };
      const { reference } = (await pickMaterials({ glb: await glbOf([{ name: 'velvet', rgb: [120, 82, 82] }]), rows, boards: true, regions: [region('velvet', await strokes(70, 190), 0), region('velvet', await strokes(100, 190), 1)] })).picks[0]!;
      const dark = linearToLabExact(reference.linear)[0], light = linearToLabExact(reference.pile!)[0];
      expect(dark).toBeGreaterThan(l([72, 48, 45]));
      expect(dark).toBeLessThan(l([120, 79, 74]));
      expect(light - dark).toBeLessThanOrEqual(25.01);
    });
  });
});
