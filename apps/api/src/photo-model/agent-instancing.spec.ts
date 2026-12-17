/**
 * OC-26: forma 0.4.6 instances identical parts (one mesh, several nodes with a transform each). The worker bakes that out
 * before `out.glb` is stored (`apps/worker/src/photo-model/sculpt-glb.ts`); these readers stay strict and are held here to
 * the real files: `forma-chair.glb` as forma wrote it, `forma-chair.baked.glb` as the worker stores it (the worker's own
 * test checks that its bake of the first gives exactly the second).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import { testReport } from './__fixtures__/agent-fixtures';
import { geometryCheck, glbFacts } from './agent-checks';
import { applySwatch } from './agent-finish';
import { glbPartMeshes, partThicknesses } from './agent-thickness';

const fixture = (name: string): Buffer => readFileSync(join(__dirname, '__fixtures__', 'oc26', name));
const RAW = fixture('forma-chair.glb');
const BAKED = fixture('forma-chair.baked.glb');
const PARTS = ['back', 'back_leg_l', 'back_leg_r', 'front_leg_l', 'front_leg_r', 'rail', 'seat'];
const MATERIAL: Record<string, string> = { back: 'wood', back_leg_l: 'steel', back_leg_r: 'steel', front_leg_l: 'wood', front_leg_r: 'wood', rail: 'steel', seat: 'wood' };
/** The chair of `forma-chair.forma`: 400 x 400 x 740 mm. */
const SIZE = { width: 0.4, depth: 0.4, height: 0.74 };
const report = () => testReport({ build: 1, wait: 'w', tries: 1, language: 'forma' }, { box: { ...SIZE, parts: PARTS.map((name) => ({ name, material: MATERIAL[name]! })) } });

describe('OC-26: a build of instanced parts', () => {
  it('as forma wrote it, the strict readers do not measure it (the bug the worker\'s bake removes)', () => {
    expect(glbFacts(RAW)).toBeNull();
    const skipped: string[] = [];
    expect(glbPartMeshes(RAW, (name) => skipped.push(name))!.map((mesh) => mesh.name)).toEqual(['back', 'back_leg_l', 'rail']);
    expect(skipped).toEqual(['back_leg_r', 'front_leg_l', 'front_leg_r', 'seat']);
  });

  it('as the worker stores it: measured, every part, and the size check passes', () => {
    const facts = glbFacts(BAKED);
    expect(facts).not.toBeNull();
    expect(facts!.parts).toEqual(PARTS);
    expect(facts!.materials.sort()).toEqual(['steel', 'wood']);
    expect(facts!.min.map((value) => Math.round(value * 1e4) / 1e4)).toEqual([-0.2, 0, -0.2]);
    expect(facts!.max.map((value) => Math.round(value * 1e4) / 1e4)).toEqual([0.2, 0.74, 0.2]);
    const check = geometryCheck(report(), facts, SIZE);
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it('the thickness check sees both legs of each pair, each where it stands', () => {
    const skipped: string[] = [];
    const meshes = glbPartMeshes(BAKED, (name) => skipped.push(name))!;
    expect(skipped).toEqual([]);
    expect(meshes.map((mesh) => mesh.name)).toEqual(PARTS);
    const byName = new Map(meshes.map((mesh) => [mesh.name, mesh]));
    const round = (values: readonly number[]) => values.map((value) => Math.round(value));
    expect([round(byName.get('back_leg_l')!.min), round(byName.get('back_leg_l')!.max)]).toEqual([[-195, 165, 0], [-165, 195, 400]]);
    expect([round(byName.get('back_leg_r')!.min), round(byName.get('back_leg_r')!.max)]).toEqual([[165, 165, 0], [195, 195, 400]]);
    expect([round(byName.get('front_leg_r')!.min), round(byName.get('front_leg_r')!.max)]).toEqual([[165, -195, 0], [195, -165, 400]]);
    expect([round(byName.get('seat')!.min), round(byName.get('seat')!.max)]).toEqual([[-200, -200, 400], [200, 200, 440]]);
    const thickness = new Map(partThicknesses(BAKED)!.map((row) => [row.part, row]));
    expect(thickness.get('seat')).toMatchObject({ mm: 40, axis: 'z' });
    expect(thickness.get('front_leg_l')!.heightMm).toBe(400);
    expect(thickness.get('front_leg_r')!.heightMm).toBe(400);
  });

  it('a swatch projects UVs on every wooden part, each from its own place (no instance borrows another\'s placement)', async () => {
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    const raw = await io.readBinary(new Uint8Array(RAW));
    const baked = await io.readBinary(new Uint8Array(BAKED));
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    // As forma wrote it: one wooden mesh used by four nodes gets one projection.
    expect(applySwatch(raw, 'wood', jpeg, [200, 200])).toBe(1);
    // Baked: back, both front legs and the seat, each its own.
    expect(applySwatch(baked, 'wood', jpeg, [200, 200])).toBe(4);
    const uvs = baked.getRoot().listNodes().filter((node) => MATERIAL[node.getName()] === 'wood')
      .map((node) => node.getMesh()!.listPrimitives()[0]!.getAttribute('TEXCOORD_0'));
    expect(uvs.every(Boolean)).toBe(true);
    // The two front legs are the same shape 360 mm apart: their side faces' UVs differ by that offset, not by nothing.
    const first = (index: number): number[] => uvs[index]!.getElement(0, []);
    expect(first(1)).not.toEqual(first(2));
  });
});
