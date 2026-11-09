import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { EMPTY_CEILING_HOLE_FEED, selectCeilingHoles } from './ceilingHoleSelectors';
import { useEditorStore } from './editor.store';
import { assetOf, loadScene, product, sceneOf, state } from './recessTestKit';

/** CV2-04g S2: which guests cut a hole, the freeze while dragging, and plane identity across edits. */
const spot = (id = 'rec100') => {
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
  });
};
const legacy = () =>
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
const feed = () => selectCeilingHoles(state());
const ids = () => [...(feed().get('flat')?.holes ?? [])].map((h) => h.guestId).sort();

describe('selectCeilingHoles (CV2-04g S2)', () => {
  it('is the stable empty feed without a recessed guest', () => {
    loadScene(sceneOf([placed('old', 'legacy', 3, 3, 2.92)]), [legacy(), spot()]);
    expect(feed()).toBe(EMPTY_CEILING_HOLE_FEED);
  });

  it('one hole per valid guest; a guest with a BLOCK of its own is drawn uncut', () => {
    loadScene(
      sceneOf([
        placed('a', 'rec100', 3, 3),
        placed('b', 'rec100', 4, 3),
        placed('near', 'rec100', 0.06, 3),
      ]),
      [spot()],
    );
    expect(state().validation!.ok).toBe(false);
    expect(ids()).toEqual(['a', 'b']);
    // Two spots whose rings overlap both have a BLOCK: neither is cut.
    loadScene(sceneOf([placed('a', 'rec100', 3, 3), placed('b', 'rec100', 3.05, 3)]), [spot()]);
    expect(feed()).toBe(EMPTY_CEILING_HOLE_FEED);
  });

  it('keeps plane identity across an unrelated edit and rebuilds only the changed plane', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3), placed('old', 'legacy', 5, 5, 2.92)]), [
      spot(),
      legacy(),
    ]);
    const first = feed();
    state().commit((s) => ({
      ...s,
      items: s.items.map((i) =>
        i.id === 'old' ? { ...i, position: { ...i.position, x: 5.2 } } : i,
      ),
    }));
    expect(feed()).toBe(first);
    state().commit((s) => ({ ...s, items: [...s.items, placed('b', 'rec100', 4, 3)] }));
    const second = feed();
    expect(second).not.toBe(first);
    expect(second.get('flat')!.holes.map((h) => h.guestId)).toEqual(['a', 'b']);
  });

  it('freezes during a drag: the dragged guest is excluded once, pointer moves return the same feed, the commit rebuilds', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3), placed('b', 'rec100', 4, 3)]), [spot()]);
    const initial = feed();
    expect(ids()).toEqual(['a', 'b']);
    state().select('a');
    state().setDragging(true);
    const frozen = feed();
    expect(frozen.get('flat')!.holes.map((h) => h.guestId)).toEqual(['b']);
    for (const x of [2.9, 2.5, 2, 1.5]) {
      state().moveItem('a', { x, y: 0, z: 3 });
      expect(feed()).toBe(frozen);
    }
    state().setDragging(false);
    const committed = feed();
    expect(committed).not.toBe(frozen);
    const holes = committed.get('flat')!.holes;
    expect(holes.map((h) => h.guestId)).toEqual(['a', 'b']);
    const polygon = holes[0]!.polygon;
    const cx = polygon.reduce((sum, p) => sum + p[0], 0) / polygon.length;
    expect(cx).toBeCloseTo(1.5, 6);
    // Undo restores the first plane (same content), and the plane object is reused.
    state().undo();
    expect(
      feed()
        .get('flat')!
        .holes.map((h) => h.guestId),
    ).toEqual(['a', 'b']);
    expect(feed()).toEqual(initial);
  });

  it('cancelling a drag restores the original holes with the original plane identity', () => {
    loadScene(sceneOf([placed('a', 'rec100', 3, 3)]), [spot()]);
    const initial = feed();
    state().select('a');
    state().setDragging(true, 7);
    state().moveItem('a', { x: 2, y: 0, z: 3 });
    expect(feed().size).toBe(0);
    state().cancelDrag();
    expect(useEditorStore.getState().dragging).toBe(false);
    expect(feed()).toBe(initial);
  });
});
