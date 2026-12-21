import { blockedPoses, freeBesideSides, itemDims, oppositeBlockedBy, resolveAgainstWall, wallBlockedBy, type ProductDims } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { buildReal, execute, outcomeOf, type Built, type Run } from '../../../test/placement-bench/renoda-bench/harness';
import { canonicalFromSlots, type SlotResolver } from './targeted-move';
import type { CanonicalDestination } from '@keyif/scene-engine';

/**
 * FIX-02 live run 3 on the REAL seeded living room (fixtures/living-real.json: T-shaped plan; sofa 1.88,1.35 facing +x with the rug under it; coffee table 3.08,1.35;
 * arm-a 3.08,2.70; lamps 4.38,2.62 / 4.38,3.12; TV unit 5.18,1.35 facing west; door on wall 4, window on wall 0). The bench `living` scene is NOT this room.
 */
const real = () => {
  const built = buildReal();
  const products = new Map<string, ProductDims>();
  for (const p of built.world.products) if (p.dims) products.set(p.id, { productId: p.id, width: p.dims[0], depth: p.dims[1], height: p.dims[2], anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: p.category } as ProductDims);
  return { built, slot: { room: built.world.room, items: built.scene.items, products } };
};
const run = async (move: string[], canonical: readonly CanonicalDestination[], brief: string): Promise<{ built: Built; run: Run }> => {
  const built = buildReal();
  const r = await execute({ world: built.world, scene: built.scene, brief, moveItemIds: move, relations: () => ({ relations: [] }), canonical, userRequest: brief, executor: 'on', hierarchical: 'off' });
  return { built, run: r };
};
const finalOf = (b: Built, r: Run): SceneDocument => r.out?.scene ?? b.scene;
const at = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!;

describe('real living room (live run 3)', () => {
  it('A3: neither end of the sofa has room for the armchair beside it (35 cm to the north wall, the room ends at z 2.6): honest "neither side"; near the sofa works', async () => {
    const { slot } = real();
    expect(freeBesideSides(slot, 'arm-a', 'sofa')).toEqual([]);
    const refused = canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], ['sofa'], { side: () => undefined, wall: () => undefined, wallCount: 8, several: false, count: 1, freeSides: () => [] });
    expect(refused).toMatchObject({ ok: false, error: 'DESTINATION_INVALID', reason: expect.stringContaining('use near') });
    const { built, run: r } = await run(['arm-a'], [{ kind: 'near', referenceId: 'sofa' }], 'Berjeri kanepenin yanına al.');
    expect(outcomeOf(r), JSON.stringify(r.out?.intentOutcome)).toBe('satisfied');
    expect(Math.hypot(at(finalOf(built, r), 'arm-a').position.x - 3.075, at(finalOf(built, r), 'arm-a').position.z - 2.7)).toBeGreaterThan(0.01);
  });
  it('D9: two lamps beside the sofa: no side is free, so the pair is refused with the reason (never a card that cannot be placed)', () => {
    const { slot } = real();
    expect(freeBesideSides(slot, 'lamp-a', 'sofa')).toEqual([]);
    const resolver: SlotResolver = { side: () => undefined, wall: () => undefined, wallCount: 8, several: true, count: 2, freeSides: () => freeBesideSides(slot, 'lamp-a', 'sofa') };
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], ['sofa'], resolver)).toMatchObject({ ok: false, error: 'DESTINATION_INVALID' });
    // one free side: both lamps take it (beside each other); two free sides: one per side
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], ['sofa'], { ...resolver, freeSides: () => ['left'] })).toEqual({ ok: true, destination: [{ kind: 'beside', referenceId: 'sofa', side: 'left' }] });
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], ['sofa'], { ...resolver, freeSides: () => ['right', 'left'] })).toEqual({ ok: true, destination: [{ kind: 'beside', referenceId: 'sofa', side: 'both' }] });
  });
  it('A2: opposite the TV: the axis is taken by the sofa and the coffee table, so there is no spot (occupied) and the scene is kept', async () => {
    const { slot } = real();
    const blockers = oppositeBlockedBy(slot, 'arm-a', 'tv');
    expect(blockers).toEqual(expect.arrayContaining(['sofa']));
    const { built, run: r } = await run(['arm-a'], [{ kind: 'opposite', referenceId: 'tv' }], 'Berjeri televizyonun karşısına koy.');
    expect(outcomeOf(r)).not.toBe('satisfied');
    expect(at(finalOf(built, r), 'arm-a').position.x).toBeCloseTo(3.075, 3);
  });
  it('B8: the wall opposite the window is wall index 2 (3 for the user) and the sofa has no free pose on it (TV unit, lamps)', () => {
    const { slot } = real();
    expect(resolveAgainstWall(slot as never, 'sofa', 'opposite-window')).toBe(2);
    expect(wallBlockedBy(slot, 'sofa', 2)?.length).toBeGreaterThan(0);
    expect(wallBlockedBy(slot, 'sofa', 0)).toBeUndefined(); // the north wall behind the sofa side is free for it
  });
  it('blockedPoses ignores the rug and the moved item', () => {
    const { slot } = real();
    expect(blockedPoses(slot, 'sofa', [{ offset: [0, 0], rotation: 0 }])).toBeUndefined(); // its own place (the rug under it never blocks)
    expect(itemDims(slot.items[0]!, slot.products)).toBeDefined();
  });
  it('C2 / H8 on the real room: the outcome is honest (satisfied only with the scene changed; otherwise the scene is kept)', async () => {
    const c2 = await run(['arm-a'], [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'window', distanceM: 0.5 }], 'Berjeri 50 cm pencereye doğru taşı.');
    const h8 = await run(['sofa'], [{ kind: 'near', openingId: 'door' }], 'Kanepeyi kapının önüne koy.');
    for (const [name, r] of [['C2', c2], ['H8', h8]] as const) {
      const moved = r.built.scene.items.some((i) => { const f = at(finalOf(r.built, r.run), i.id); return Math.abs(f.position.x - i.position.x) > 1e-6 || Math.abs(f.position.z - i.position.z) > 1e-6; });
      expect(outcomeOf(r.run) === 'satisfied' ? moved : !moved, `${name}: ${outcomeOf(r.run)} ${JSON.stringify(r.run.out?.intentOutcome)}`).toBe(true);
    }
    // the chat refuses C2 up front: the exact spot 50 cm toward the window (centre 3.6, 0) is inside the coffee table
    const { slot } = real();
    const L = Math.hypot(3.6 - 3.075, -2.7);
    expect(blockedPoses(slot, 'arm-a', [{ offset: [0.5 * (3.6 - 3.075) / L, 0.5 * -2.7 / L], rotation: 0 }])).toEqual(['coffee']);
  });
});
