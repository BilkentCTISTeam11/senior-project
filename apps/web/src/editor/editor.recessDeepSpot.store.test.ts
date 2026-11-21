import { describe, expect, it } from 'vitest';
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { newCeilingOffenders } from '@keyif/scene-engine';
import { dimsOf } from './editor.store';
import { roomChangeImpact } from './roomChangeImpact';
import { impactErrors } from './sheets/DimensionsTab';
import { assetOf, loadScene, product, room, sceneOf, state } from './recessTestKit';

/**
 * CV2-04g S2b: Family B (deep anti-glare recessed spots), placed against the real validator. Ring = cut-out + 16 mm; the
 * minimum drops are 15 mm (Ø75, depth 95 mm), 25 mm (Ø90, 105 mm) and 40 mm (Ø110, 120 mm). A flat ceiling allows 80 mm.
 */
const deep = (id: string, ringMm: number, depthMm: number, extra: Partial<EditorProduct> = {}): EditorProduct => {
  const w = ringMm / 1000;
  const h = depthMm / 1000 + 0.003;
  const current = assetOf(`${id}-asset`, [w, w, h], { recessShape: 'CIRCLE' });
  return product(id, {
    anchorType: 'CEILING',
    allowedAnchors: ['CEILING'],
    fixtureType: 'SPOT',
    categorySlug: 'spot',
    width: w,
    depth: w,
    height: h,
    resolvedRecessDepth: depthMm / 1000,
    recessEligible: true,
    recessPlacementReason: null,
    asset: current,
    currentValidatedAsset: current,
    ...extra,
  });
};
const b60 = () => deep('b60', 76, 85);
const b75 = () => deep('b75', 91, 95);
const b90 = () => deep('b90', 106, 105);
const b110 = () => deep('b110', 126, 120);
const family = [b60(), b75(), b90(), b110()];
const flatA = () => deep('a90', 90, 70);

const dropRoom = (elevation: number): RoomDocument => ({
  ...room,
  ceilingAreas: [{ id: 'drop', x: 1, z: 1, width: 4, depth: 4, elevation }],
});
const items = () => state().scene!.items;

describe('Family B placement (S2b)', () => {
  it('places Ø75 under a 20 mm drop at plane - height + depth, with no notice', () => {
    loadScene(sceneOf([]), family, dropRoom(0.02));
    const result = state().addItem(b75(), { x: 3, z: 3 }, { fallbackMembers: family });
    expect(result.ok).toBe(true);
    expect(items()[0]!.productId).toBe('b75');
    expect(items()[0]!.position.y).toBeCloseTo(3 - 0.02 - 0.098 + 0.095, 9);
    expect(state().placementNotice).toBeNull();
  });

  it('falls back from Ø110 to the largest smaller member that fits under a 20 mm drop and says so', () => {
    loadScene(sceneOf([]), family, dropRoom(0.02));
    const result = state().addItem(b110(), { x: 3, z: 3 }, { fallbackMembers: family });
    expect(result.ok).toBe(true);
    // Ø90 needs 25 mm (does not fit), Ø75 needs 15 mm (fits): the largest SMALLER member that fits.
    expect(items()).toHaveLength(1);
    expect(items()[0]!.productId).toBe('b75');
    expect(state().products.b75).toBeDefined();
    expect(state().placementNotice).toBe('editor.recess.fallbackSize');
    expect(state().placementNoticeParams).toEqual({ key: 'editor.recess.fallbackSize', values: { size: 75 } });
    expect(state().validation!.ok).toBe(true);
    expect(state().past.length).toBe(1);
  });

  it('never falls back to a LARGER member', () => {
    loadScene(sceneOf([]), family, dropRoom(0.001));
    const result = state().addItem(b75(), { x: 3, z: 3 }, { fallbackMembers: [b110(), b90()] });
    expect(result.ok).toBe(false);
    expect(items()).toHaveLength(0);
  });

  it('refuses every Family B member on a flat ceiling with the dropOnly copy', () => {
    loadScene(sceneOf([]), family);
    for (const member of family) {
      const result = state().addItem(member, { x: 3, z: 3 }, { fallbackMembers: family });
      expect(result).toEqual({ ok: false, reason: 'editor.recess.ceiling.dropOnly' });
      expect(state().placementNotice).toBe('editor.recess.ceiling.dropOnly');
    }
    expect(items()).toHaveLength(0);
    expect(state().past.length).toBe(0);
  });

  it('a drop below the smallest member refuses with dropOnly too', () => {
    loadScene(sceneOf([]), family, dropRoom(0.002));
    expect(state().addItem(b110(), { x: 3, z: 3 }, { fallbackMembers: family })).toEqual({
      ok: false,
      reason: 'editor.recess.ceiling.dropOnly',
    });
  });

  it('without the family the refusal carries the numbers for the clearance copy', () => {
    loadScene(sceneOf([]), family);
    const result = state().addItem(b75(), { x: 3, z: 3 });
    expect(result).toEqual({
      ok: false,
      reason: 'editor.recess.ceiling.clearance',
      params: { need: 9.5, have: 8 },
    });
    expect(state().placementNoticeParams).toEqual({
      key: 'editor.recess.ceiling.clearance',
      values: { need: 9.5, have: 8 },
    });
  });

  it('Family A is never refused for depth on a flat ceiling, with or without members', () => {
    loadScene(sceneOf([]), [flatA()]);
    expect(state().addItem(flatA(), { x: 3, z: 3 }, { fallbackMembers: [flatA()] }).ok).toBe(true);
  });
});

describe('Family B swap (S2b)', () => {
  const placedB = (id: string, productId: string, y: number): PlacedItem => ({
    id,
    productId,
    variantId: null,
    assetVersion: 1,
    position: { x: 3, y, z: 3 },
    rotationY: 0,
    anchor: 'CEILING',
    origin: 'MANUAL',
  });
  const familied = (p: EditorProduct): EditorProduct => ({ ...p, familyId: 'fam', familyAxis: 'SIZE' }) as EditorProduct;

  it('refuses a swap that does not fit: item unchanged, no undo entry, numbers in the result', () => {
    const members = family.map(familied);
    loadScene(sceneOf([placedB('s', 'b75', 3 - 0.02 - 0.098 + 0.095)]), members, dropRoom(0.02));
    const before = { scene: state().scene, past: state().past.length };
    const result = state().swapFamilyMember('s', members[3]!, members[1]!);
    expect(result).toEqual({
      ok: false,
      reason: 'editor.recess.ceiling.clearance',
      params: { need: 12, have: 10 },
    });
    expect({ scene: state().scene, past: state().past.length }).toEqual(before);
  });

  it('allows a swap that fits (one undo step)', () => {
    const members = family.map(familied);
    loadScene(sceneOf([placedB('s', 'b75', 3 - 0.04 - 0.098 + 0.095)]), members, dropRoom(0.04));
    const past = state().past.length;
    expect(state().swapFamilyMember('s', members[3]!, members[1]!).ok).toBe(true);
    expect(items()[0]!.productId).toBe('b110');
    expect(state().past.length).toBe(past + 1);
  });
});

describe('room edit under a placed Family B (S2b)', () => {
  const scene = () =>
    sceneOf([
      {
        id: 's',
        productId: 'b75',
        variantId: null,
        assetVersion: 1,
        position: { x: 3, y: 3 - 0.02 - 0.098 + 0.095, z: 3 },
        rotationY: 0,
        anchor: 'CEILING',
        origin: 'MANUAL',
      },
    ]);
  const products = Object.fromEntries(family.map((p) => [p.id, p]));

  it.each([
    ['the drop shrinks below the minimum', dropRoom(0.01)],
    ['the drop is removed', room],
  ])('refuses the edit when %s, naming the spot', (_, next) => {
    loadScene(scene(), family, dropRoom(0.02));
    const impact = roomChangeImpact(dropRoom(0.02), next, state().scene!, products);
    expect(impact.recessSpots).toEqual(['s']);
    expect(impact.blocked.map((b) => b.id)).not.toContain('s');
    const t = ((key: string, o?: Record<string, unknown>) => (o ? `${key}:${JSON.stringify(o)}` : key)) as never;
    const lines = impactErrors(t, impact, dropRoom(0.02), next, { [`b75`]: 'Spot' } as never, 'tr');
    expect(lines.some((l) => l.includes('reasonRecessDrop'))).toBe(true);
  });

  it('parity: the editor impact and the server-side offender check agree on the recessed spots', () => {
    loadScene(scene(), family, dropRoom(0.02));
    const impact = roomChangeImpact(dropRoom(0.02), room, state().scene!, products);
    const server = newCeilingOffenders(dropRoom(0.02), room, state().scene!, dimsOf(products));
    expect(server.recessSpots).toEqual(['s']);
    expect(impact.recessSpots).toEqual(server.recessSpots);
  });

  it('LV-8d-3: an edit that turns the area under the spot into a thin slab is refused with the slab copy, not the drop copy; parity with the server predicate', () => {
    const slabRoom = (thickness?: number): RoomDocument => ({
      ...dropRoom(0.1),
      ceilingAreas: [{ ...dropRoom(0.1).ceilingAreas[0]!, ...(thickness ? { thickness } : {}) }],
    });
    loadScene(scene(), family, slabRoom());
    const impact = roomChangeImpact(slabRoom(), slabRoom(0.05), state().scene!, products);
    expect(impact.recessSpots).toEqual(['s']);
    expect(impact.recessSlabSpots).toEqual(['s']);
    expect(newCeilingOffenders(slabRoom(), slabRoom(0.05), state().scene!, dimsOf(products)).recessSpots).toEqual(['s']);
    const t = ((key: string, o?: Record<string, unknown>) => (o ? `${key}:${JSON.stringify(o)}` : key)) as never;
    const lines = impactErrors(t, impact, slabRoom(), slabRoom(0.05), { b75: 'Spot' } as never, 'tr');
    expect(lines.some((l) => l.includes('reasonRecessSlab'))).toBe(true);
    expect(lines.some((l) => l.includes('reasonRecessDrop'))).toBe(false);
    // a drop that merely shrinks keeps the drop copy
    const shrunk = roomChangeImpact(dropRoom(0.02), dropRoom(0.01), state().scene!, products);
    expect(shrunk.recessSlabSpots).toBeUndefined();
  });

  it('allows an edit that keeps the drop deep enough', () => {
    loadScene(scene(), family, dropRoom(0.02));
    expect(roomChangeImpact(dropRoom(0.02), dropRoom(0.05), state().scene!, products).recessSpots).toEqual([]);
  });
});
