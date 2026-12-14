import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { boxesGlb } from './__fixtures__/oc21-glb';
import {
  colourDemandOf, colourDemandsOf, colourDemandsText, colourFailures, colourPins, COLOUR_MAX_DELTA_E, demandDeltaE, fold, glbMaterialColours, textureRequestMaterials, type ColourDemand,
} from './agent-colour';
import { finishAgentGlb } from './agent-finish';
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';

/** OC-21 B: exact colours from the vendor's words, the finish-time gate and what FINISH sets (no paid call). */
const lin = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const CHAMPAGNE: [number, number, number] = [lin(0xcd), lin(0xb6), lin(0x96)];
const report = (parts: [string, string][]): Pick<PhotoModelSculptReport, 'parts'> => ({
  parts: parts.map(([name, material]) => ({ name, material, tris: 12, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: 1, volume: 1, bboxMin: [0, 0, 0], bboxMax: [1, 1, 1] })),
});
const table = (legs: { color?: [number, number, number]; metallic?: number; roughness?: number } = {}) => boxesGlb([
  { name: 'top', material: 'walnut', boxes: [{ min: [-320, -320, 600], max: [320, 320, 630] }] },
  { name: 'legs', material: 'leg_metal', boxes: [{ min: [-300, -300, 0], max: [-270, -270, 600] }] },
], [{ name: 'walnut', color: [0.05, 0.02, 0.01], roughness: 0.08 }, { name: 'leg_metal', ...legs }]);

describe('OC-21 B: colour demands in the vendor\'s words', () => {
  it('reads the revision "ayak şampanya altını #CDB696 olsun": the legs, champagne gold, metallic', () => {
    const [demand] = colourDemandsOf([{ text: 'ayak şampanya altını #CDB696 olsun', source: 'request' }]);
    expect(demand).toEqual({ hex: '#CDB696', srgb: [0.804, 0.714, 0.588], part: 'legs', metal: 'champagne', source: 'request' });
    expect(colourDemandsText([demand!])).toContain('- legs: #CDB696 (champagne, metallic): mat("<name>", color=(0.804, 0.714, 0.588), metallic=1, roughness=0.35)');
  });

  it('reads English, a hex with no part, several clauses, and a later demand for the same part over an earlier one', () => {
    expect(colourDemandsOf([{ text: 'Legs in brushed brass #b5a642, top walnut', source: 'hint' }])).toMatchObject([{ hex: '#B5A642', part: 'legs', metal: 'brass' }]);
    expect(colourDemandsOf([{ text: 'Renk: #112233', source: 'hint' }])).toMatchObject([{ part: null, metal: null }]);
    // A product name's bare hex (a code, maybe) is not a demand; with a part or a finish word it is.
    expect(colourDemandsOf([{ text: 'Sandalye #204518', source: 'product' }])).toEqual([]);
    expect(colourDemandsOf([{ text: 'Sehpa, ayak pirinç #B5A642', source: 'product' }])).toMatchObject([{ part: 'legs', metal: 'brass' }]);
    expect(colourDemandsOf([{ text: 'Tabla #FFFFFF, ayaklar krom #C0C0C0', source: 'hint' }])).toMatchObject([{ part: 'top', hex: '#FFFFFF', metal: null }, { part: 'legs', metal: 'chrome' }]);
    const later = colourDemandsOf([{ text: 'ayaklar altın #D4AF37', source: 'hint' }, { text: 'ayak şampanya altını #CDB696 olsun', source: 'request' }]);
    expect(later).toMatchObject([{ hex: '#CDB696', source: 'request' }]);
    expect(colourDemandsOf([{ text: 'no colour here #12345 or #1234567', source: 'hint' }])).toEqual([]);
    expect(fold('ŞAMPANYA ALTINI')).toBe('sampanya altini');
  });

  it('whole words only, with Turkish endings; a part named in the clause before carries to its colour', () => {
    // "altında" is "under", not gold; "toplam" is not a top.
    expect(colourDemandsOf([{ text: 'masanın altında #112233 renk', source: 'hint' }])).toMatchObject([{ part: null, metal: null }]);
    expect(colourDemandsOf([{ text: 'toplam #112233', source: 'hint' }])).toMatchObject([{ part: null }]);
    expect(colourDemandsOf([{ text: 'ayakları altını #D4AF37', source: 'hint' }])).toMatchObject([{ part: 'legs', metal: 'gold' }]);
    expect(colourDemandsOf([{ text: 'ayak, şampanya altını #CDB696', source: 'request' }])).toMatchObject([{ part: 'legs', metal: 'champagne', hex: '#CDB696' }]);
    // A clause that already gave a colour hands nothing on.
    expect(colourDemandsOf([{ text: 'tabla #FFFFFF, #000000', source: 'hint' }]).map((demand) => demand.part)).toEqual(['top', null]);
  });

  it('a stored demand reads back; anything else is dropped', () => {
    const [demand] = colourDemandsOf([{ text: 'ayak şampanya altını #CDB696', source: 'request' }]);
    expect(colourDemandOf(JSON.parse(JSON.stringify(demand)))).toEqual(demand);
    expect(colourDemandOf({ ...demand, hex: '#cdb696' })).toBeNull();
    expect(colourDemandOf({ ...demand, part: 'wings' })).toBeNull();
  });
});

describe('OC-21 B: the finish-time gate and the pins', () => {
  const [legs] = colourDemandsOf([{ text: 'ayak şampanya altını #CDB696 olsun', source: 'request' }]) as [ColourDemand];

  it('refuses legs that are not the hex or not metallic, and a build with no part named for it; passes the exact colour', () => {
    const r = report([['top', 'walnut'], ['legs', 'leg_metal']]);
    expect(colourFailures([legs], r, glbMaterialColours(table({ color: [0.5, 0.5, 0.5], metallic: 1 })))[0]).toContain('the legs must be #CDB696 (champagne, metallic): material leg_metal is not; use mat("<name>", color=(0.804, 0.714, 0.588), metallic=1, roughness=0.35)');
    expect(colourFailures([legs], r, glbMaterialColours(table({ color: CHAMPAGNE, metallic: 0 })))).toHaveLength(1);
    expect(colourFailures([legs], r, glbMaterialColours(table({ color: CHAMPAGNE, metallic: 1 })))).toEqual([]);
    expect(colourFailures([legs], report([['top', 'walnut'], ['frame', 'leg_metal']]), glbMaterialColours(table()))[0]).toContain('no part of the build is named for it');
    // A pedestal table's "ayak" is its base.
    expect(colourFailures([legs], report([['top', 'walnut'], ['pedestal', 'leg_metal']]), glbMaterialColours(table()))[0]).toContain('material leg_metal is not');
    // Within ΔE 3: a near colour passes, a clearly different one does not.
    expect(demandDeltaE([0xcd, 0xb6, 0x96], legs)).toBeLessThan(0.1);
    expect(demandDeltaE([0xd4, 0xaf, 0x37], legs)).toBeGreaterThan(COLOUR_MAX_DELTA_E);
  });

  it('pins the legs\' material to the hex with the champagne preset; a demand with no part pins nothing', () => {
    const r = report([['top', 'walnut'], ['legs', 'leg_metal']]);
    const [pin] = colourPins([legs], r);
    expect(pin).toMatchObject({ material: 'leg_metal', parts: ['legs'], hex: '#CDB696', metallic: 1, roughness: 0.35 });
    pin!.linear.forEach((value, at) => expect(value).toBeCloseTo(CHAMPAGNE[at]!, 2));
    const [any] = colourDemandsOf([{ text: '#0D0502', source: 'hint' }]);
    expect(colourPins([any!], r)).toEqual([]);
  });

  it('a material shared with parts the vendor did not name is split: only the named parts\' copy is pinned', async () => {
    const glb = boxesGlb([
      { name: 'top', material: 'oak', boxes: [{ min: [-320, -320, 600], max: [320, 320, 630] }] },
      { name: 'legs', material: 'oak', boxes: [{ min: [-300, -300, 0], max: [-270, -270, 600] }] },
    ], [{ name: 'oak', color: [0.3, 0.2, 0.1], roughness: 0.4 }]);
    const pins = colourPins([legs], report([['top', 'oak'], ['legs', 'oak']]));
    expect(pins).toMatchObject([{ material: 'oak', parts: ['legs'] }]);
    const out = await finishAgentGlb({ glb, maxBytes: 6 * 1024 * 1024, pins, swatches: [] });
    expect(out.report).toMatchObject({ pinned: ['oak'], split: ['oak_CDB696'] });
    const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(out.glb);
    const materialOf = (node: string) => doc.getRoot().listNodes().find((entry) => entry.getName() === node)!.getMesh()!.listPrimitives()[0]!.getMaterial()!;
    expect(materialOf('top').getName()).toBe('oak');
    expect(materialOf('top').getBaseColorFactor()[0]).toBeCloseTo(0.3, 5);
    expect(materialOf('legs').getName()).toBe('oak_CDB696');
    expect([materialOf('legs').getMetallicFactor(), materialOf('legs').getRoughnessFactor()]).toEqual([1, 0.35]);
  });

  it('FINISH sets the pin on the GLB: the colour, metallic 1 and the preset roughness, no clearcoat, no photo swatch on the metal', async () => {
    const glb = table({ color: [0.5, 0.5, 0.5], metallic: 0, roughness: 0.05 });
    const pins = colourPins([legs], report([['top', 'walnut'], ['legs', 'leg_metal']]));
    const photo = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#cdb696' } }).png().toBuffer();
    const out = await finishAgentGlb({ glb, maxBytes: 6 * 1024 * 1024, pins, swatches: [{ material: 'leg_metal', photo, region: { x0: 0, y0: 0, x1: 128, y1: 128 }, widthMm: 50 }] });
    expect(out.report).toMatchObject({ changed: true, pinned: ['leg_metal'], clearcoat: ['walnut'], swatches: [{ material: 'leg_metal', code: 'SWATCH_PINNED_METAL' }] });
    const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(out.glb);
    const metal = doc.getRoot().listMaterials().find((material) => material.getName() === 'leg_metal')!;
    metal.getBaseColorFactor().slice(0, 3).forEach((value, at) => expect(value).toBeCloseTo(CHAMPAGNE[at]!, 3));
    expect([metal.getMetallicFactor(), metal.getRoughnessFactor()]).toEqual([1, 0.35]);
    expect(metal.getExtension('KHR_materials_clearcoat')).toBeNull();
  });

  it('a pinned non-metal keeps a swatch only when the swatch matches the given colour', async () => {
    const [white] = colourDemandsOf([{ text: 'tabla #F2EFE8', source: 'hint' }]) as [ColourDemand];
    const glb = table();
    const pins = colourPins([white], report([['top', 'walnut'], ['legs', 'leg_metal']]));
    const dark = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#3a2414' } }).png().toBuffer();
    const out = await finishAgentGlb({ glb, maxBytes: 6 * 1024 * 1024, pins, swatches: [{ material: 'walnut', photo: dark, region: { x0: 0, y0: 0, x1: 128, y1: 128 }, widthMm: 50 }] });
    expect(out.report.swatches).toMatchObject([{ material: 'walnut', code: 'SWATCH_COLOUR' }]);
    expect(out.report.pinned).toEqual(['walnut']);
  });
});

describe('OC-21c: a revision sentence about texture', () => {
  const parts = [{ name: 'top', material: 'walnut' }, { name: 'legs', material: 'steel' }, { name: 'apron', material: 'walnut' }];
  it('Turkish and English texture words with a part: that part\'s materials; with no part: all; without a texture word: none', () => {
    expect(textureRequestMaterials('Tablanın damarları daha belirgin olsun.', parts)).toEqual(['walnut']);
    expect(textureRequestMaterials('Ayakların kaplaması mat olsun', parts)).toEqual(['steel']);
    expect(textureRequestMaterials('The top grain looks faint.', parts)).toEqual(['walnut']);
    expect(textureRequestMaterials('Walnut texture is blurry', parts)).toEqual(['walnut']);
    expect(textureRequestMaterials('Ahşap dokusu bulanık.', parts)).toEqual(['walnut', 'steel']);
    expect(textureRequestMaterials('Desenli olmalı', parts)).toEqual(['walnut', 'steel']);
    expect(textureRequestMaterials('Tabla daha kalın olmalı.', parts)).toEqual([]);
    expect(textureRequestMaterials(null, parts)).toEqual([]);
  });
});
