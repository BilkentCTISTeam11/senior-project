import { describe, expect, it } from 'vitest';
import { fitToBlueprint, fitToGlb } from './blueprint';
import { fit } from './fit';
import { FIT_TEMPLATES, type FitTemplateId } from './templates';

const declared = { cantilever_chair: { width: 0.48, depth: 0.56, height: 0.82 }, cantilever_chair_v2: { width: 0.6, depth: 0.67, height: 0.85 }, four_leg_chair: { width: 0.44, depth: 0.5, height: 0.86 },
  box_cabinet: { width: 0.8, depth: 0.4, height: 0.9 }, armchair: { width: 0.74, depth: 0.78, height: 0.96 } } as const;

/** The GLB's JSON chunk. */
function gltfJson(glb: Buffer): { meshes: { primitives: unknown[] }[]; materials: { pbrMetallicRoughness: { metallicFactor?: number } }[]; asset: { version: string } } {
  expect(glb.readUInt32LE(0)).toBe(0x46546c67); // "glTF"
  expect(glb.readUInt32LE(4)).toBe(2);
  expect(glb.readUInt32LE(8)).toBe(glb.length);
  const length = glb.readUInt32LE(12);
  expect(glb.readUInt32LE(16)).toBe(0x4e4f534a); // "JSON"
  return JSON.parse(glb.subarray(20, 20 + length).toString('utf8'));
}

describe('OC-12 S3: a fitted template through the existing builder and GLB writer', () => {
  for (const id of Object.keys(FIT_TEMPLATES) as FitTemplateId[]) {
    it(`${id}: a schema-valid blueprint, a valid GLB at the fitted size, no part clamped or dropped`, () => {
      const report = fit(id, { declared: declared[id] });
      const { glb, blueprint, build } = fitToGlb(report);
      expect(blueprint.boxes.length + blueprint.cylinders.length).toBeGreaterThan(0);
      expect(build.issues.filter((i) => ['PART_CLAMPED', 'PART_DROPPED', 'NOT_ON_FLOOR', 'OFF_CENTRE'].includes(i.code))).toEqual([]);
      for (const [axis, i] of [['width', 0], ['height', 1], ['depth', 2]] as const) {
        expect(build.bounds.max[i] - build.bounds.min[i]).toBeCloseTo(report.size[axis].fitted, 3);
      }
      expect(build.triangles).toBeLessThanOrEqual(50_000);
      expect(glb.length).toBeLessThan(5 * 1024 * 1024);
      const json = gltfJson(glb);
      expect(json.asset.version).toBe('2.0');
      expect(json.meshes[0]!.primitives.length).toBe(blueprint.materials.length);
    });
  }

  it('materials: a chrome hint makes a metallic material; an unseen side is written as an uncertainty', () => {
    const report = fit('cantilever_chair', { declared: declared.cantilever_chair, opts: { materialHints: { runner: 'chrome', upright: 'chrome', bend: 'chrome', seat: 'fabric', back: 'fabric' } } });
    const blueprint = fitToBlueprint(report);
    expect(blueprint.materials.map((m) => m.preset).sort()).toEqual(['fabric', 'metal_chrome']);
    expect(blueprint.uncertain[0]).toMatch(/^Not shot: /);
    const json = gltfJson(fitToGlb(report).glb);
    // glTF's metallicFactor defaults to 1 when absent: the chrome material is metallic.
    expect(json.materials.some((m) => (m.pbrMetallicRoughness.metallicFactor ?? 1) > 0.5)).toBe(true);
    expect(json.materials.filter((m) => (m.pbrMetallicRoughness.metallicFactor ?? 1) > 0.5).length).toBe(1);
  });

  it('a measured colour per part is used instead of the preset colour', () => {
    const report = fit('box_cabinet', { declared: declared.box_cabinet });
    const body = report.parts.find((p) => p.role === 'body')!;
    const blueprint = fitToBlueprint(report, { colours: { [body.id]: '#123456' } });
    expect(blueprint.materials.some((m) => m.color === '#123456')).toBe(true);
  });
});
