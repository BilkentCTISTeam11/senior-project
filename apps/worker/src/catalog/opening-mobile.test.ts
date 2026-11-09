import { describe, expect, it } from 'vitest';
import { Document } from '@gltf-transform/core';
import { readGlb } from '../glb.js';
import { inspectModelBuffer } from './inspect-core.js';
import { buildOpeningMobileGlb, mergeGlassPanes } from './opening-mobile.js';
import { buildOpeningGlb, windowParts } from './testing/opening-fixtures.js';

/** CV2-16g2a rev 2 section 8.6: the mobile derivative merges the two Glass panes into one Glass primitive and drops Spacer. */
const NAME = 'pencere-vasistas-beyaz-90x120';
const names = (glb: Buffer) => inspectModelBuffer(glb, 'x.glb', { names: true });

describe('opening mobile derivative: glass merge (CV2-16g2a)', () => {
  it('the primary has two Glass primitives and a Spacer; the merged mobile has one Glass primitive, no Spacer and the same other materials', async () => {
    const primary = await buildOpeningGlb(windowParts(NAME));
    const p = await names(primary);
    expect(p.glassPrimitiveCount).toBe(2);
    expect(p.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Sill', 'Spacer']);
    const mobile = await names(await buildOpeningMobileGlb(primary, 'merged'));
    expect(mobile.glassPrimitiveCount).toBe(1);
    expect(mobile.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Sill']);
    expect(mobile.materialNames).toEqual(['Frame', 'Glass', 'Sill']);
    // the glass names are a subset of the primary's: opening_mobile_glass_mismatch still passes in merged mode
    expect(mobile.primitiveMaterialNames!.filter((n) => n.startsWith('Glass'))).toEqual(
      p.primitiveMaterialNames!.filter((n) => n.startsWith('Glass')),
    );
  });

  it('keeps the bounds: the merged glass covers both panes', async () => {
    const primary = await buildOpeningGlb(windowParts(NAME));
    const p = await names(primary);
    const m = await names(await buildOpeningMobileGlb(primary, 'merged'));
    for (let i = 0; i < 3; i++) {
      expect(m.bounds.min[i]).toBeCloseTo(p.bounds.min[i]!, 3);
      expect(m.bounds.max[i]).toBeCloseTo(p.bounds.max[i]!, 3);
    }
    const doc = await readGlb(await buildOpeningMobileGlb(primary, 'merged'));
    const glass = doc
      .getRoot()
      .listMeshes()
      .flatMap((mesh) => mesh.listPrimitives())
      .filter((prim) => prim.getMaterial()?.getName() === 'Glass');
    expect(glass).toHaveLength(1);
    // two boxes of 24 vertices each joined
    expect(glass[0]!.getAttribute('POSITION')!.getCount()).toBe(48);
  });

  it('identical mode (g1a, g3a) is the generic derivation: nothing is merged or dropped', async () => {
    const primary = await buildOpeningGlb(windowParts(NAME));
    const p = await names(primary);
    const m = await names(await buildOpeningMobileGlb(primary, 'identical'));
    expect(m.primitiveMaterialNames).toEqual(p.primitiveMaterialNames);
    expect(m.glassPrimitiveCount).toBe(p.glassPrimitiveCount);
  });

  it('is a no-op on a model with one Glass primitive and no Spacer, and never touches its input document in place of a copy', async () => {
    const primary = await buildOpeningGlb(
      windowParts(NAME, { spacer: false }).filter((_, i) => i !== 3),
    );
    const m = await names(await buildOpeningMobileGlb(primary, 'merged'));
    expect(m.glassPrimitiveCount).toBe(1);
    expect(m.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Sill']);
  });

  it('mergeGlassPanes reports what it did and fails closed on panes it cannot join', async () => {
    const doc = await readGlb(await buildOpeningGlb(windowParts(NAME)));
    expect(mergeGlassPanes(doc)).toEqual({ glassBefore: 2, glassAfter: 1, droppedPrimitives: 1 });
    expect(mergeGlassPanes(doc)).toEqual({ glassBefore: 1, glassAfter: 1, droppedPrimitives: 0 });
    // an empty document has nothing to do
    expect(mergeGlassPanes(new Document())).toEqual({
      glassBefore: 0,
      glassAfter: 0,
      droppedPrimitives: 0,
    });
    // two panes with different vertex attributes cannot be joined
    const mixed = await readGlb(await buildOpeningGlb(windowParts(NAME)));
    const glass = mixed
      .getRoot()
      .listMeshes()[0]!
      .listPrimitives()
      .filter((prim) => prim.getMaterial()?.getName() === 'Glass');
    glass[1]!.setAttribute(
      'TEXCOORD_0',
      mixed.createAccessor().setType('VEC2').setArray(new Float32Array(48)),
    );
    expect(() => mergeGlassPanes(mixed)).toThrow('opening_mobile_glass_merge_failed');
  });
});
