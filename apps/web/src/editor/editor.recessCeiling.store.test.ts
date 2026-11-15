import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { ceilingRecessProductRefusal, useEditorStore } from './editor.store';
import type { EditorProduct } from './editor.api';
import { assetOf, loadScene, product, room, sceneOf, state } from './recessTestKit';

/**
 * CV2-04g S2: the editor store with the real validator. The Ø100 recessed ceiling spot (model 68 mm, depth 65 mm, CIRCLE
 * flange) as the API resolves it with the flag on, the same product as it arrives with the flag off, and a legacy 54-B spot.
 */
const spot = (id = 'rec100', extra: Partial<EditorProduct> = {}): EditorProduct => {
  const current = assetOf(`${id}-asset`, [0.1, 0.1, 0.068], { recessShape: 'CIRCLE' });
  return product(id, {
    anchorType: 'CEILING',
    allowedAnchors: ['CEILING'],
    fixtureType: 'SPOT',
    width: 0.1,
    depth: 0.1,
    height: 0.068,
    resolvedRecessDepth: 0.065,
    recessEligible: true,
    recessPlacementReason: null,
    asset: current,
    currentValidatedAsset: current,
    ...extra,
  });
};
const flagOffSpot = (id = 'rec100') => spot(id, { resolvedRecessDepth: 0, recessEligible: false });
const legacySpot = () =>
  product('legacy', {
    anchorType: 'CEILING',
    allowedAnchors: ['CEILING'],
    fixtureType: 'SPOT',
    width: 0.1,
    depth: 0.1,
    height: 0.08,
  });
const PINNED = 3 - 0.068 + 0.065;
const placed = (id: string, productId: string, x: number, z: number, y = PINNED): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
});
const items = () => state().scene!.items;
const baseline = () => ({ scene: state().scene, past: state().past.length });

describe('recessed ceiling spot in the editor store (CV2-04g S2)', () => {
  it('adds a spot pinned at the product depth, with no per-item recess entry', () => {
    loadScene(sceneOf([]), [spot()]);
    const result = state().addItem(state().products.rec100!, { x: 3, z: 3 });
    expect(result.ok).toBe(true);
    expect(items()[0]!.position.y).toBeCloseTo(PINNED, 9);
    expect(state().scene!.lighting.fixtures ?? []).toEqual([]);
    expect(state().validation!.ok).toBe(true);
  });

  it('refuses a spot whose ring would overlap another ceiling item, before commit, with the ceiling notice', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3)]), [spot()]);
    const before = baseline();
    const result = state().addItem(state().products.rec100!, { x: 3.05, z: 3 });
    expect(result).toEqual({ ok: false, reason: 'editor.recess.ceiling.overlap' });
    expect(state().placementNotice).toBe('editor.recess.ceiling.overlap');
    expect(baseline()).toEqual(before);
    // Touching is allowed.
    expect(state().addItem(state().products.rec100!, { x: 3.1, z: 3 }).ok).toBe(true);
  });

  it('refuses a spot closer than 3 cm to a wall (ring included)', () => {
    loadScene(sceneOf([]), [spot()]);
    const result = state().addItem(state().products.rec100!, { x: 0.05 + 0.02, z: 3 });
    expect(result).toEqual({ ok: false, reason: 'editor.recess.ceiling.margin' });
    expect(items()).toHaveLength(0);
  });

  it('refuses a spot over a legacy ceiling spot', () => {
    loadScene(sceneOf([placed('old', 'legacy', 3, 3, 3 - 0.08)]), [spot(), legacySpot()]);
    expect(state().addItem(state().products.rec100!, { x: 3, z: 3 })).toEqual({
      ok: false,
      reason: 'editor.recess.ceiling.overlap',
    });
  });

  it('flag off: add, replace and copy of a CIRCLE product with no resolved depth are refused with the flagOff notice', () => {
    expect(ceilingRecessProductRefusal(flagOffSpot())).toBe('editor.recess.reasons.flagOff');
    expect(ceilingRecessProductRefusal(spot())).toBeNull();
    expect(ceilingRecessProductRefusal(legacySpot())).toBeNull();
    loadScene(
      sceneOf([
        placed('keep', 'legacy', 1, 1, 3 - 0.08),
        placed('flat', 'rec100', 4, 4, 3 - 0.068),
      ]),
      [flagOffSpot(), legacySpot()],
    );
    const before = baseline();
    expect(state().addItem(state().products.rec100!)).toEqual({
      ok: false,
      reason: 'editor.recess.reasons.flagOff',
    });
    expect(state().placementNotice).toBe('editor.recess.reasons.flagOff');
    expect(state().replaceItem('keep', state().products.rec100!)).toEqual({
      ok: false,
      reason: 'editor.recess.reasons.flagOff',
    });
    unlimited();
    expect(state().duplicateItem('flat')).toEqual({
      ok: false,
      reason: 'editor.recess.reasons.flagOff',
    });
    expect(baseline()).toEqual(before);
  });

  it('flag off: a saved recessed spot still loads, prices and moves as an ordinary flush spot', () => {
    loadScene(sceneOf([placed('flat', 'rec100', 4, 4, 3 - 0.068)]), [flagOffSpot()]);
    expect(state().validation!.issues).toEqual([]);
    expect(items()[0]!.position.y).toBeCloseTo(3 - 0.068, 9);
    state().moveItem('flat', { x: 2, y: 0, z: 2 });
    expect(items()[0]!.position).toMatchObject({ x: 2, z: 2 });
    expect(items()[0]!.position.y).toBeCloseTo(3 - 0.068, 9);
  });

  it('ignores a stored per-item recess for an eligible guest and does not store a new one', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3)]), [spot()]);
    state().setFixtureLight('a', { recess: 0.05 });
    expect(items()[0]!.position.y).toBeCloseTo(PINNED, 9);
    expect(state().scene!.lighting.fixtures?.find((f) => f.itemId === 'a')?.recess).toBeUndefined();
  });

  it('keeps the 54-B recess for a legacy spot', () => {
    loadScene(sceneOf([placed('old', 'legacy', 3, 3, 3 - 0.08)]), [legacySpot()]);
    state().setFixtureLight('old', { recess: 0.05 });
    expect(state().scene!.lighting.fixtures?.find((f) => f.itemId === 'old')?.recess).toBe(0.05);
    expect(items()[0]!.position.y).toBeCloseTo(3 - 0.08 + 0.05, 9);
  });

  it('a move that would break the ceiling rules is refused and a legal one re-pins at the product depth', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3), placed('b', 'rec100', 4, 3)]), [spot()]);
    state().moveItem('a', { x: 3.95, y: 0, z: 3 });
    expect(items().find((i) => i.id === 'a')!.position.x).toBe(3);
    expect(state().placementNotice).toBe('editor.recess.ceiling.overlap');
    state().moveItem('a', { x: 2, y: 0, z: 2 });
    const a = items().find((i) => i.id === 'a')!;
    expect(a.position).toMatchObject({ x: 2, z: 2 });
    expect(a.position.y).toBeCloseTo(PINNED, 9);
    // Mid-drag the spot just stops; the reason is shown at the drop.
    state().select('a');
    state().setDragging(true);
    state().moveItem('a', { x: 3.95, y: 0, z: 3 });
    expect(items().find((i) => i.id === 'a')!.position.x).toBe(2);
    state().setDragging(false);
  });

  // LV-8d-3: a thin slab (a cloud panel) takes no recessed spot; the notice says so (not the depth copy).
  const cloudRoom = (thickness?: number) => ({
    ...room,
    ceilingAreas: [{ id: 'cloud', x: 2, z: 2, width: 2, depth: 2, elevation: 0.3, ...(thickness ? { thickness } : {}) }],
  });

  it('a drop onto a slab is refused with the slab notice before commit; the solid twin and the flat ceiling take the spot', () => {
    loadScene(sceneOf([]), [spot()], cloudRoom(0.05));
    const before = baseline();
    expect(state().addItem(state().products.rec100!, { x: 3, z: 3 })).toEqual({ ok: false, reason: 'editor.recess.ceiling.slab' });
    expect(state().placementNotice).toBe('editor.recess.ceiling.slab');
    expect(baseline()).toEqual(before);
    expect(state().addItem(state().products.rec100!, { x: 5, z: 5 }).ok).toBe(true);
    loadScene(sceneOf([]), [spot()], cloudRoom());
    expect(state().addItem(state().products.rec100!, { x: 3, z: 3 }).ok).toBe(true);
  });

  it('a move (and a drag) onto a slab is refused with the slab notice, not the depth notice', () => {
    loadScene(sceneOf([placed('a', 'rec100', 5, 5)]), [spot()], cloudRoom(0.05));
    state().moveItem('a', { x: 3, y: 0, z: 3 });
    expect(items().find((i) => i.id === 'a')!.position).toMatchObject({ x: 5, z: 5 });
    expect(state().placementNotice).toBe('editor.recess.ceiling.slab');
    state().select('a');
    state().setDragging(true);
    state().moveItem('a', { x: 3, y: 0, z: 3 });
    expect(items().find((i) => i.id === 'a')!.position).toMatchObject({ x: 5, z: 5 });
    state().setDragging(false);
    expect(state().placementNotice).toBe('editor.recess.ceiling.slab');
  });

  it('a copy lands pinned at the product depth', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3)]), [spot()]);
    unlimited();
    const copy = state().duplicateItem('a');
    expect(copy.ok).toBe(true);
    const created = items().find((i) => i.id !== 'a')!;
    expect(created.position.y).toBeCloseTo(PINNED, 9);
    expect(state().validation!.ok).toBe(true);
  });

  it('a loaded scene with a spot saved flush under the old rule is re-pinned at the product depth', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3, 3 - 0.068)]), [spot()]);
    expect(items()[0]!.position.y).toBeCloseTo(PINNED, 9);
    expect(room.ceilingHeight).toBe(3);
  });
});

/** The copy path waits for the plan limit; unlimited here. */
function unlimited() {
  useEditorStore.setState({ placementLimit: null });
}
