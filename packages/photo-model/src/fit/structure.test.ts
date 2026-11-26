import { describe, expect, it } from 'vitest';
import { MATERIAL_PRESETS } from '@keyif/scene-engine/blueprint';
import recorded from './__fixtures__/structure-response.recorded.json';
import { syntheticCapture, type SceneBox } from './__fixtures__/synthetic-capture';
import { fit } from './fit';
import { materialFor } from './materials';
import { productCloud } from './depth';
import { captureDepthFrames } from './capture';
import {
  parseStructureChoice, STRUCTURE_ROLES, STRUCTURE_SCHEMA, STRUCTURE_SYSTEM, structureFitInputs, structureJsonOf, structureUserText,
} from './structure';

const valid = {
  template: 'box_cabinet', reason: 'A plain two-door sideboard on a plinth.', options: { doors: 2 },
  materials: { body: 'wood_matte', plinth: 'lacquer_matte', door: 'wood_matte' }, confidence: 0.9,
};

describe('OC-12 S5b-2: the structure choice (free part, no model call)', () => {
  it('the recorded-format answer (hand-written; not a real model output) is read and mapped to the fit\'s inputs', () => {
    const choice = parseStructureChoice(structureJsonOf(recorded.content[0]!.text));
    expect(choice).toEqual({
      template: 'cantilever_chair', reason: 'Chrome tube sled frame joined at the rear, upholstered seat and back, arm rests on the frame.',
      options: { arms: true, crossBar: 'rear' },
      materials: { runner: 'metal_chrome', bend: 'metal_chrome', upright: 'metal_chrome', arm: 'metal_chrome', seat: 'fabric', back: 'fabric' },
      confidence: 0.86,
    });
    expect(structureFitInputs(choice!)).toEqual({
      template: 'cantilever_chair_v2', options: { arms: true, crossBar: 'rear' },
      materialHints: { runner: 'metal chrome', bend: 'metal chrome', upright: 'metal chrome', arm: 'metal chrome', seat: 'fabric', back: 'fabric' },
    });
  });

  it('every preset name, given as a hint, maps back to that preset (so the choice reaches the model unchanged)', () => {
    for (const preset of MATERIAL_PRESETS) expect(materialFor('seat', preset.replace('_', ' ')).preset).toBe(preset);
  });

  it('a JSON object inside a sentence is still found; no JSON → null', () => {
    expect(parseStructureChoice(structureJsonOf(`Here it is: ${JSON.stringify(valid)} Done.`))).toMatchObject({ template: 'box_cabinet' });
    expect(structureJsonOf('no json here')).toBeNull();
  });

  it.each([
    ['an unknown template', { ...valid, template: 'sofa' }],
    ['a missing key', { template: valid.template, reason: valid.reason, options: valid.options, materials: valid.materials }],
    ['an extra key', { ...valid, sizes: { width: 1 } }],
    ['an empty reason', { ...valid, reason: '  ' }],
    ['a reason over 300 characters', { ...valid, reason: 'x'.repeat(301) }],
    ['confidence over 1', { ...valid, confidence: 1.2 }],
    ['an option of another template', { ...valid, options: { arms: true } }],
    ['5 doors', { ...valid, options: { doors: 5 } }],
    ['a material outside the list', { ...valid, materials: { body: 'bamboo' } }],
    ['a role the template does not have', { ...valid, materials: { seat: 'fabric' } }],
    ['"none" with materials', { ...valid, template: 'none', options: {}, materials: { body: 'wood_matte' } }],
  ])('refuses %s', (_name, value) => {
    expect(parseStructureChoice(value)).toBeNull();
  });

  it('"none" is a valid answer with no fit inputs (the vendor is told our team reviews it)', () => {
    const none = parseStructureChoice({ template: 'none', reason: 'A round table, no template fits.', options: {}, materials: {}, confidence: 0.7 });
    expect(none).not.toBeNull();
    expect(structureFitInputs(none!)).toBeNull();
  });

  it('the schema and system text name exactly the templates, roles and presets the reader allows', () => {
    expect(STRUCTURE_SCHEMA.properties.template.enum).toEqual(['cantilever_chair', 'four_leg_chair', 'box_cabinet', 'armchair', 'none']);
    expect(Object.keys(STRUCTURE_SCHEMA.properties.materials.properties).sort()).toEqual([...new Set(Object.values(STRUCTURE_ROLES).flat())].sort());
    for (const preset of MATERIAL_PRESETS) expect(STRUCTURE_SYSTEM).toContain(preset);
    expect(structureUserText({ templateId: 'box_cabinet', declared: { width: 0.8, depth: 0.4, height: 0.9 }, materialHints: { door: 'oak' }, againstWall: true }, 6))
      .toBe('6 photos follow (the product from several sides, then close-ups of materials).\nThe seller picked the category "box_cabinet"; it may be wrong.\nDeclared size: 80 × 40 × 90 cm (W × D × H).\nStands against a wall: yes.\nSeller\'s material hints: door: "oak".');
  });

  it('dry run end to end: a synthetic cabinet, the choice\'s options and materials reach the fit', () => {
    const cabinet: SceneBox = { centre: { x: 0, y: 0.45, z: -2 }, size: { w: 0.8, h: 0.9, d: 0.4 }, yaw: 0 };
    const capture = syntheticCapture({ boxes: [cabinet], target: cabinet.centre, declared: { width: 0.8, depth: 0.4, height: 0.9 },
      eyes: [{ x: 0, y: 1.3, z: -0.6 }, { x: -1.4, y: 1.3, z: -2 }, { x: 1.4, y: 1.3, z: -2 }, { x: 0, y: 2.4, z: -1.5 }] });
    const inputs = structureFitInputs(parseStructureChoice(valid)!)!;
    const frames = captureDepthFrames(capture.manifest, (name) => capture.files.get(name)).map((entry) => entry.frame);
    const cloud = productCloud(frames, 1, { width: 0.8, depth: 0.4 });
    const report = fit(inputs.template, { declared: { width: 0.8, depth: 0.4, height: 0.9 }, points: cloud.points, opts: { materialHints: inputs.materialHints, template: inputs.options } });
    expect(report.parts.filter((p) => p.role === 'door')).toHaveLength(2);
    expect(report.parts.find((p) => p.role === 'body')!.material).toMatchObject({ preset: 'wood_matte', source: 'hint' });
    expect(report.parts.find((p) => p.role === 'plinth')!.material).toMatchObject({ preset: 'lacquer_matte', source: 'hint' });
  });
});
