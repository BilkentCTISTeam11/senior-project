import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';
import { directionOnFacing, facingOfRegion, frameExtents, grainPickOf, grainTargets, partKindOf, saidDirection, settleGrain, woodPartsOf, type WoodPart } from './grain-direction';

/** Boxes of one material: [name, x, y, z size, x, y, z centre] in mm. */
function build(boxes: [string, number, number, number, number, number, number][]): Document {
  const doc = new Document();
  const buffer = doc.createBuffer(), scene = doc.createScene(), material = doc.createMaterial('oak');
  for (const [name, w, h, d, x, y, z] of boxes) {
    const p = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [((i & 1 ? w : -w) / 2 + x) / 1000, ((i & 2 ? h : -h) / 2 + y) / 1000, ((i & 4 ? d : -d) / 2 + z) / 1000]);
    const order = [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5];
    const prim = doc.createPrimitive().setMaterial(material).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(p)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(order)).setBuffer(buffer));
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  }
  return doc;
}
const partsOf = (boxes: Parameters<typeof build>[0]): WoodPart[] => woodPartsOf(build(boxes), new Set(['oak'])).get('oak')!;

describe('OC-30 step 6b (B2): which way wood grain runs', () => {
  it('a part is a member, a board by the way its thin side points, or a body', () => {
    expect([[45, 400, 45], [600, 90, 25], [150, 720, 150], [2000, 180, 30], [32, 32, 10]].map(partKindOf)).toEqual(['member', 'member', 'member', 'member', 'member']);
    expect(partKindOf([900, 200, 18])).toBe('front');
    expect(partKindOf([18, 1400, 280])).toBe('side');
    expect(partKindOf([1800, 18, 400])).toBe('flat');
    expect(partKindOf([950, 660, 390])).toBe('body');
    expect(frameExtents([0, 0, 0, 3, 2, 1], { kind: 'world', axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] })).toEqual([3, 2, 1]);
  });

  it('a region\'s facing: the part it names (its pieces too); without one only when the material leaves no choice', () => {
    const cabinet = partsOf([['drawer_1', 900, 200, 18, 0, 300, 200], ['side', 18, 700, 380, 460, 350, 0], ['top', 940, 18, 400, 0, 710, 0]]);
    expect(facingOfRegion(cabinet, 'drawer_1')).toBe('front');
    expect(facingOfRegion(cabinet, 'drawer')).toBe('front');
    expect(facingOfRegion(cabinet, 'top')).toBe('flat');
    expect(facingOfRegion(cabinet, 'plinth')).toBeNull();
    expect(facingOfRegion(cabinet, undefined)).toBeNull();
    expect(facingOfRegion(partsOf([['top', 900, 18, 400, 0, 700, 0], ['knob', 30, 30, 10, 0, 300, 200]]), undefined)).toBe('flat');
    // Legs of the same wood: the region may be on one.
    expect(facingOfRegion(partsOf([['top', 500, 18, 500, 0, 700, 0], ['leg', 60, 700, 60, 0, 350, 0]]), undefined)).toBeNull();
  });

  it('a body shows only its upright faces when something covers its top', () => {
    const column: [string, number, number, number, number, number, number] = ['column', 350, 340, 350, 0, 170, 0];
    expect(partsOf([column])[0]!.facing).toBeNull();
    expect(partsOf([column, ['slab', 700, 30, 700, 0, 355, 0]])[0]!.facing).toBe('body');
  });

  it('streaks on a front board seen straight on; on a turned face up and down needs more than a squeezed figure reads', () => {
    expect(directionOnFacing('front', { angle: 84, coherence: 0.4 }, true)).toEqual({ front: 'vertical' });
    expect(directionOnFacing('front', { angle: 3, coherence: 0.4 }, true)).toEqual({ front: 'horizontal' });
    expect(directionOnFacing('front', { angle: 130, coherence: 0.9 }, true)).toBeNull();
    expect(directionOnFacing('side', { angle: 88, coherence: 0.5 }, false)).toBeNull();
    expect(directionOnFacing('side', { angle: 88, coherence: 0.8 }, false)).toEqual({ side: 'vertical' });
    // A level edge that stands steep in the picture of a turned face.
    expect(directionOnFacing('front', { angle: 65, coherence: 0.9 }, false)).toBeNull();
  });

  it('a flat face: only a FRONT photo tells, and side to side needs more than a squeezed figure reads', () => {
    expect(directionOnFacing('flat', { angle: 68, coherence: 0.4 }, true)).toEqual({ flat: 'depth' });
    expect(directionOnFacing('flat', { angle: 4, coherence: 0.5 }, true)).toBeNull();
    expect(directionOnFacing('flat', { angle: 4, coherence: 0.8 }, true)).toEqual({ flat: 'width' });
    expect(directionOnFacing('flat', { angle: 68, coherence: 0.9 }, false)).toBeNull();
  });

  it('the words, English and Turkish; without a grain word, or with two opposite ones, nothing', () => {
    const up = { front: 'vertical', side: 'vertical', body: 'vertical' };
    expect(saidDirection('knotty oak, vertical grain')).toEqual(up);
    expect(saidDirection('dikey damarlı meşe')).toEqual(up);
    expect(saidDirection('walnut, front to back grain')).toEqual({ flat: 'depth' });
    expect(saidDirection('önden arkaya damarlı ceviz, yatay damar')).toEqual({ front: 'horizontal', side: 'horizontal', body: 'horizontal', flat: 'depth' });
    expect(saidDirection('vertical slats, oak')).toEqual({});
    expect(saidDirection('oak, vertical and horizontal grain')).toEqual({});
  });

  it('a clear reading wins on its own facing only; readings that contradict each other leave it to the words', () => {
    const said = saidDirection('oak, horizontal grain');
    expect(settleGrain([{ front: 'vertical' }], said)).toEqual({ front: 'vertical', side: 'horizontal', body: 'horizontal', from: { front: 'measured', side: 'said', body: 'said' } });
    expect(settleGrain([{ front: 'vertical' }, { front: 'horizontal' }], {})).toBeNull();
    expect(settleGrain([], {})).toBeNull();
    const pick = settleGrain([{ flat: 'depth' }], {});
    expect(grainPickOf(JSON.parse(JSON.stringify(pick)))).toEqual(pick);
    expect(grainPickOf({ front: 'sideways', from: 7 })).toBeNull();
  });

  it('only a board\'s broad face is turned; a member never is', () => {
    const grain = { front: 'horizontal', body: 'vertical', flat: 'depth' } as const;
    expect([...(['front', 'side', 'flat', 'body', 'member'] as const)].map((kind) => grainTargets(kind, grain))).toEqual([{ 2: 0 }, null, { 1: 90 }, { 0: 90, 1: 90, 2: 90 }, null]);
  });
});
