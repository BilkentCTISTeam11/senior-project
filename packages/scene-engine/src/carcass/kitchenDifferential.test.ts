/**
 * CV3-09b1 §4.1 — the builder move must not change a kitchen byte. For every template of the frozen Renoda line, over
 * the golden matrix of `golden.test.ts` (sizes, each option value, in a run, knob and gola handles), the full Part
 * lists (every field, not only the golden text line) and the merged slot meshes (every float) are hashed. The digests
 * in `__golden__/kitchen-digest.txt` were taken from the code before the refactor (and before the Part format grew);
 * any change here is a kitchen geometry change and needs the review `golden.test.ts` describes.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MeshData } from '../extrude';
import { partsToMeshData } from './mesh';
import { carcassLayout, type CarcassInput } from './parts';
import { defaultOptions, loadRenodaLine, sizesOf, valuesOf, type LineTemplate } from './lineData.testkit';

const data = loadRenodaLine();
const f32 = (a: ArrayLike<number>) => Array.from(a, (v) => Math.fround(v));

function digest(t: LineTemplate): string {
  const firstSlotKind = t.payload.slots?.[0]?.kind;
  const defaults = defaultOptions(t.payload);
  const hash = createHash('sha256');
  const run = (label: string, c: Partial<CarcassInput>) => {
    const layout = carcassLayout({
      moduleType: t.moduleType,
      ...(firstSlotKind ? { firstSlotKind } : {}),
      width: t.width,
      height: t.height,
      depth: t.depth,
      options: defaults,
      line: data.line,
      handle: 'bar',
      inRun: false,
      ...c,
    });
    const meshes = partsToMeshData(layout.parts);
    const slots = Object.entries(meshes).map(([slot, m]) => {
      const mesh = m as MeshData;
      return [slot, f32(mesh.positions), f32(mesh.normals), f32(mesh.uvs), Array.from(mesh.indices)];
    });
    hash.update(JSON.stringify([label, layout.variant, layout.issues, layout.parts, slots]));
  };
  for (const width of sizesOf(t.payload.params.width))
    for (const height of sizesOf(t.payload.params.height))
      for (const depth of sizesOf(t.payload.params.depth)) run(`${width}x${height}x${depth}`, { width, height, depth });
  for (const [key, declared] of Object.entries(t.payload.options))
    for (const value of valuesOf(declared)) run(`${key}=${String(value)}`, { options: { ...defaults, [key]: value } });
  run('inRun', { inRun: true });
  run('knob', { handle: 'knob' });
  run('gola', { handle: 'gola' });
  run('frontPanel', { frontPanel: true });
  return hash.digest('hex');
}

describe('CV3-09b1 kitchen carcass parts and mesh data are byte-identical to before the refactor', () => {
  it('digest per template', async () => {
    const text = data.templates.map((t) => `${t.seedKey} ${digest(t)}`).join('\n');
    await expect(`${text}\n`).toMatchFileSnapshot('./__golden__/kitchen-digest.txt');
  });
});
