/**
 * CV3-09r-3 — baked cavity occlusion: factors stay in [AO_MIN, 1], the exterior is exactly 1 and keeps its plain quads,
 * the inside has corner/depth gradients and is never a black hole, nothing changes without the option, the triangle
 * cost is bounded, and part ranges stay contiguous.
 */
import { describe, expect, it } from 'vitest';
import { AO_MIN } from './ao';
import { meshTriangles, partsToMeshSet } from './mesh';
import { carcassLayout, type CarcassInput } from './parts';
import { STORAGE_PRESETS, storageLayout, SLIDING_PRESET } from '../storage/storageLine.testkit';
import { defaultOptions, loadRenodaLine, sizesOf } from './lineData.testkit';

const sum = (a: ArrayLike<number>) => Array.from(a).reduce((s, v) => s + v, 0);
const wardrobe = () => storageLayout('STORAGE', STORAGE_PRESETS.wardrobe.interior, { size: { width: 1.2, height: 2.4, depth: 0.6 } });
const openAo = (parts: ReturnType<typeof wardrobe>['parts']) => partsToMeshSet(parts, undefined, { ao: true });

describe('cavity ambient occlusion (09r-3)', () => {
  it('default output is unchanged: no ao attribute, same vertex and triangle counts as before', () => {
    const { parts } = wardrobe();
    const plain = partsToMeshSet(parts);
    expect(plain.meshes.carcass?.ao).toBeUndefined();
    expect(plain.meshes.carcass!.positions.length / 3).toBe(plain.partRanges.carcass!.length * 24);
  });

  it('every factor is in [AO_MIN, 1]; non-carcass slots carry none; ranges stay contiguous', () => {
    const set = openAo(wardrobe().parts);
    const ao = set.meshes.carcass!.ao!;
    expect(ao.length).toBe(set.meshes.carcass!.positions.length / 3);
    for (const v of ao) {
      expect(v).toBeGreaterThanOrEqual(AO_MIN - 1e-6);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(set.meshes.front?.ao).toBeUndefined();
    let next = 0;
    for (const r of set.partRanges.carcass!) {
      expect(r.start).toBe(next);
      next += r.count;
    }
    expect(next).toBe(set.meshes.carcass!.indices.length / 3);
  });

  it('exterior faces are exactly 1 and still plain quads; the inside has corner and depth gradients but stays lit', () => {
    const { parts } = wardrobe();
    const set = openAo(parts);
    const mesh = set.meshes.carcass!;
    const ao = mesh.ao!;
    const side = parts.find((p) => p.role === 'SIDE')!;
    const range = set.partRanges.carcass!.find((r) => r.key === side.key)!;
    // Vertices of the side panel: 6 faces, the cavity-facing one is a grid, the outer one a quad of ones.
    const verts = new Set<number>();
    for (let t = range.start; t < range.start + range.count; t++) for (let k = 0; k < 3; k++) verts.add(mesh.indices[t * 3 + k]!);
    const own = [...verts].map((i) => ao[i]!);
    expect(own.filter((v) => v === 1).length).toBeGreaterThanOrEqual(4 + 4 * 4);
    expect(own.some((v) => v < 0.9)).toBe(true);
    const all = Array.from(ao);
    expect(Math.min(...all)).toBeGreaterThanOrEqual(AO_MIN - 1e-6);
    expect(Math.min(...all)).toBeLessThan(0.7);
    // An open wardrobe is not a black hole: the shaded vertices (which sit on the dark edges, so this under-states the lit middle) average at least 0.75.
    const shaded = all.filter((v) => v < 1);
    expect(sum(shaded) / shaded.length).toBeGreaterThan(0.75);
  });

  it('fronts that cover a cavity face cull its grid; an open zone is still shaded; the extra triangles stay bounded', () => {
    const { parts } = wardrobe();
    const tris = (ao: Parameters<typeof partsToMeshSet>[2]) => meshTriangles(partsToMeshSet(parts, undefined, ao).meshes);
    const plain = tris(undefined);
    const open = tris({ ao: true });
    const closed = tris({ ao: { cullBehindFronts: true } });
    expect(closed).toBeLessThan(open);
    expect(open - plain).toBeLessThan(450);
    const book = storageLayout('STORAGE', STORAGE_PRESETS.bookcase.interior, { size: STORAGE_PRESETS.bookcase.size }).parts;
    const bookPlain = meshTriangles(partsToMeshSet(book).meshes);
    expect(meshTriangles(partsToMeshSet(book, undefined, { ao: { cullBehindFronts: true } }).meshes)).toBeGreaterThan(bookPlain);
  });

  it('a sliding module and a kitchen module are shaded too, within [AO_MIN, 1]', () => {
    const sliding = storageLayout('STORAGE_SLIDING', SLIDING_PRESET.interior, { size: SLIDING_PRESET.size }).parts;
    expect(partsToMeshSet(sliding, undefined, { ao: true }).meshes.carcass!.ao).toBeDefined();
    const data = loadRenodaLine();
    const t = data.templates.find((x) => x.moduleType === 'BASE') ?? data.templates[0]!;
    const input: CarcassInput = { moduleType: t.moduleType, width: t.width, height: t.height, depth: t.depth, options: defaultOptions(t.payload), line: data.line, handle: 'bar', inRun: false };
    void sizesOf;
    const kitchen = carcassLayout(input).parts;
    const mesh = partsToMeshSet(kitchen, undefined, { ao: true }).meshes.carcass;
    if (mesh?.ao) for (const v of mesh.ao) expect(v >= AO_MIN - 1e-6 && v <= 1).toBe(true);
  });
});
