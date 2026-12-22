import { describe, expect, it } from 'vitest';
import { boxesGlb, type GlbPart } from './__fixtures__/oc21-glb';
import { glbPartMeshes } from './agent-thickness';
import { TWIN_TOLERANCE_MM, twinPairs, twinRead } from './agent-twins';

const part = (name: string, min: [number, number, number], max: [number, number, number]): GlbPart => ({ name, material: 'oak', boxes: [{ min, max }] });
const pairsOf = (parts: readonly GlbPart[]) => twinPairs(glbPartMeshes(boxesGlb(parts))!);
/** A box mirrored across x = 0. */
const mirror = (name: string, source: GlbPart): GlbPart => ({ name, material: source.material, boxes: source.boxes.map((box) => ({ min: [-box.max[0], box.min[1], box.min[2]], max: [-box.min[0], box.max[1], box.max[2]] })) });
const ARM = part('arm_left', [-400, -300, 300], [-320, 300, 650]);
const TOP = part('top', [-400, -300, 650], [400, 300, 680]);

describe('OC-30 step 4 (sc-5a): mirror twins must match', () => {
  it('twins named left and right, built as mirror images, match', () => {
    const pairs = pairsOf([TOP, ARM, mirror('arm_right', ARM)]);
    expect(pairs).toEqual([expect.objectContaining({ a: 'arm_left', b: 'arm_right', by: 'name', worstMm: 0, ok: true })]);
  });

  it('a twin moved out by 15 mm, or widened by 15 mm, differs', () => {
    const moved = part('arm_right', [335, -300, 300], [415, 300, 650]);
    expect(pairsOf([TOP, ARM, moved])[0]).toMatchObject({ worstMm: 15, ok: false });
    const wide = part('arm_right', [320, -300, 300], [415, 300, 650]);
    expect(pairsOf([TOP, ARM, wide])[0]).toMatchObject({ worstMm: 15, ok: false });
    // Within the tolerance: the same.
    const near = part('arm_right', [320, -300, 300], [400 + TWIN_TOLERANCE_MM - 0.5, 300, 650]);
    expect(pairsOf([TOP, ARM, near])[0]?.ok).toBe(true);
  });

  it('parts off the centre plane pair by position, a moved one differs', () => {
    const leg = part('leg_1', [-380, -280, 0], [-340, -240, 300]);
    expect(pairsOf([TOP, leg, mirror('leg_2', leg)])[0]).toMatchObject({ a: 'leg_1', b: 'leg_2', by: 'position', ok: true });
    expect(pairsOf([TOP, leg, part('leg_2', [355, -280, 0], [395, -240, 300])])[0]).toMatchObject({ by: 'position', worstMm: 15, ok: false });
  });

  it('a row of like parts is not a set of twins (no single mirror candidate)', () => {
    const ribs = Array.from({ length: 9 }, (_v, k) => part(`rib_${k}`, [-405 + k * 90 + 5, -300, 0], [-405 + k * 90 + 25, -290, 600]));
    expect(pairsOf([TOP, ...ribs])).toEqual([]);
  });

  it('a part on the centre plane has no twin', () => {
    expect(pairsOf([TOP, part('apron', [-380, -300, 600], [380, -280, 650])])).toEqual([]);
  });

  it('a name pair that is not alike (a chaise on one side) is not compared', () => {
    const chaise = part('seat_right', [0, -300, 300], [400, 1300, 450]);
    expect(pairsOf([TOP, part('seat_left', [-400, -300, 300], [0, 300, 450]), chaise])).toEqual([]);
  });

  it('a build not centred on x = 0 is not read for twins: one offset instead of a line per pair', () => {
    const shifted = [TOP, ARM, mirror('arm_right', ARM)].map((each) => ({ ...each, boxes: each.boxes.map((box) => ({ min: [box.min[0] + 30, box.min[1], box.min[2]] as [number, number, number], max: [box.max[0] + 30, box.max[1], box.max[2]] as [number, number, number] })) }));
    expect(twinRead(glbPartMeshes(boxesGlb(shifted))!)).toEqual({ offCentreMm: 30 });
    expect(Array.isArray(twinRead(glbPartMeshes(boxesGlb([TOP, ARM, mirror('arm_right', ARM)]))!))).toBe(true);
  });

  it('a twin tapered by 15 mm at its top differs', () => {
    const tapered: GlbPart = { name: 'arm_right', material: 'oak', boxes: [{ min: [320, -300, 300], max: [400, 300, 650], top: { min: [320, -300], max: [415, 300] } }] };
    expect(pairsOf([TOP, ARM, tapered])[0]?.ok).toBe(false);
  });
});
