import { describe, expect, it } from 'vitest';
import type { CurtainRail, SceneDocument } from '@keyif/scene-schema';
import { guestsOf } from './guests';
import {
  allBeddingProducts, bedItem, cacheFamilies, guestRoom, loadBedding, pillow1, pillow2, SEAT_Y, spreadOf, state, throwBig,
} from './bedding.fixtures';
import { cand, entry, obj, product } from './match/matchTestKit';

/**
 * Merge of main (66-D bedding layers) into M9 (M9-7a `turnItems` / M9-7 review H1+H2 `withoutItems`): the two combined paths.
 * (a) the 66-D reseat after a turn lives in the shared `turnLooseItem`, so `setRotation` and `turnItems` ("Çevir 180°") both settle the upper layers;
 * (b) `removeItem` runs M9's `withoutItems(…, room)` (hidden boxes back, created rail gone) and then 66-D's reseat, in ONE commit.
 */
const guests = () => guestsOf(state().scene!, 'bed');
const of = (productId: string) => guests().find((g) => g.productId === productId)!;
/** A wall item on wall 0 OUTSIDE the created rail's span: only the geometric test (which needs the room) lets that rail go. */
const mirror = product('mirror', { anchorType: 'WALL', allowedAnchors: ['WALL'], width: 0.6, depth: 0.05, height: 0.8 });
const THROW_BIG = 0.04, SPREAD = 0.012;
const down = (x: number, z: number) => ({ origin: { x, y: 4, z }, direction: { x: 0, y: -1, z: 0 } });
const dropAt = (product: Parameters<ReturnType<typeof state>['addItem']>[0], x: number, z: number) => {
  expect(state().addItem(product).ok).toBe(true);
  state().previewSurface(down(x, z).origin, down(x, z).direction);
  expect(state().surfacePick!.reason).toBeNull();
  expect(state().placeSurface()).toBe(true);
};

/**
 * A big throw (1.30 x 0.57) across the bed at z 3.0 and a pillow just past its foot edge at z 3.6: they do not overlap, so the pillow rests on the seat.
 * Turned a quarter, the throw runs along the bed (z 2.35..3.65) and now lies under the pillow, which must lift onto it in the same commit.
 */
function throwBesidePillow() {
  loadBedding([bedItem(160)]);
  dropAt(throwBig, 3, 3.0);
  dropAt(pillow1, 3, 3.6);
  expect(of('throw-big').position.y).toBeCloseTo(SEAT_Y, 6);
  expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y, 6);
}

describe('merge M9 x 66-D (a): a turned lower bedding layer re-seats the upper layers', () => {
  it('turnItems (the "Çevir" batch) lifts the pillow onto the turned throw in one commit; undo settles it back', () => {
    throwBesidePillow();
    const past = state().past.length;
    expect(state().turnItems([of('throw-big').id], Math.PI / 2)).toBe(true);
    expect(state().past.length).toBe(past + 1);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + THROW_BIG, 6);
    state().undo();
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y, 6);
  });

  it('setRotation still does the same (the reseat moved into the shared turnLooseItem, not lost)', () => {
    throwBesidePillow();
    const past = state().past.length;
    state().setRotation(of('throw-big').id, Math.PI / 2);
    expect(state().past.length).toBe(past + 1);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + THROW_BIG, 6);
    // and turning it back across the bed lowers the pillow again
    state().rotateItem(of('throw-big').id, -Math.PI / 2);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y, 6);
  });

  it('a 180° turn of the lower layer (the "Çevir 180°" button) keeps a lifted pillow lifted', () => {
    throwBesidePillow();
    state().setRotation(of('throw-big').id, Math.PI / 2);
    expect(state().turnItems([of('throw-big').id], Math.PI)).toBe(true);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + THROW_BIG, 6);
  });
});

describe('merge M9 x 66-D (b): deleting a matched lower layer restores its boxes, drops its rail and re-seats the bedding in ONE commit', () => {
  it('the hidden boxes it hid come back (the user-hidden one stays), the rail it created goes (the user rail stays, a wall item off its span does not keep it), the pillows settle; one undo restores all', () => {
    // The bedspread was placed by the MATCH apply: it hid a twin box ('twin') and (synthetically, to exercise both H1 and H2 here) created a rail.
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', spreadOf(160));
    state().addOnTop('bed', pillow2);
    const spreadId = of('spread-160').id;
    const createdRail: CurtainRail = { id: 'rail-match', wallIndex: 0, offset: 2, length: 2, height: 2.5, mount: 'WALL', createdByItemId: spreadId };
    const userRail: CurtainRail = { id: 'rail-user', wallIndex: 2, offset: 2, length: 2, height: 2.5, mount: 'WALL' };
    const current = state().scene!;
    const scene: SceneDocument = {
      ...current,
      items: [
        ...current.items.map((i) => (i.id === spreadId ? { ...i, origin: 'MATCH' as const } : i)),
        { id: 'mirror-1', productId: 'mirror', variantId: null, assetVersion: 1, anchor: 'WALL', wallIndex: 0, position: { x: 7, y: 1.2, z: 0.025 }, rotationY: 0, origin: 'MANUAL' },
      ],
      capturedEdits: [
        { capturedId: 'twin', hidden: true, hiddenByItemId: spreadId },
        { capturedId: 'mine', hidden: true },
      ],
      curtainRails: [createdRail, userRail],
    };
    const room = { ...guestRoom, capturedObjects: [obj('twin', 'textiles.bedspread', 6, 6), obj('mine', 'decor.plant', 7, 7)] };
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene, products: [...allBeddingProducts, mirror] });
    cacheFamilies();
    expect(state().scene!.items.some((i) => i.id === 'mirror-1')).toBe(true);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);

    const past = state().past.length;
    state().requestRemoveItem(spreadId);
    if (state().deleteTarget) state().confirmRemoveItem();
    expect(state().past.length).toBe(past + 1);
    expect(guests().map((g) => g.productId)).toEqual(['pillow-2']);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
    const edits = state().scene!.capturedEdits ?? [];
    expect(edits.find((e) => e.capturedId === 'twin')).toBeUndefined();
    expect(edits.find((e) => e.capturedId === 'mine')).toMatchObject({ hidden: true });
    expect((state().scene!.curtainRails ?? []).map((r) => r.id)).toEqual(['rail-user']);

    state().undo();
    expect(guests()).toHaveLength(2);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
    expect(state().scene!.capturedEdits?.find((e) => e.capturedId === 'twin')).toMatchObject({ hidden: true, hiddenByItemId: spreadId });
    expect((state().scene!.curtainRails ?? []).map((r) => r.id)).toEqual(['rail-match', 'rail-user']);
  });
});

/** A bed with a MATCH bedspread (it replaced the scanned box 'box') and a pillow pair resting on it (lifted by the spread). */
function matchedSpreadUnderPillows() {
  loadBedding([bedItem(160)]);
  state().addOnTop('bed', spreadOf(160));
  state().addOnTop('bed', pillow2);
  const spreadId = of('spread-160').id;
  const current = state().scene!;
  const scene: SceneDocument = {
    ...current,
    items: current.items.map((i) => (i.id === spreadId ? { ...i, origin: 'MATCH' as const } : i)),
    capturedEdits: [{ capturedId: 'box', replacedByItemId: spreadId }],
  };
  const room = { ...guestRoom, capturedObjects: [obj('box', 'decor.plant', 6, 6)] };
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene, products: [...allBeddingProducts, product('p1')] });
  cacheFamilies();
  expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
  return spreadId;
}

describe('merge M9 x 66-D (c): the matcher\'s own removals re-seat the bedding too', () => {
  it('revertMatch of a matched lower layer settles the pillows in the same commit; one undo restores both', () => {
    const spreadId = matchedSpreadUnderPillows();
    const past = state().past.length;
    const plan = state().revertMatch({ proposal: null, decisions: undefined }, [spreadId]);
    expect(plan!.removed).toEqual([spreadId]);
    expect(state().past.length).toBe(past + 1);
    expect(guests().map((g) => g.productId)).toEqual(['pillow-2']);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
    state().undo();
    expect(guests()).toHaveLength(2);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
  });

  it('applyMatchPicks with removeItemIds (a swap away from the lower layer) settles the pillows in the same commit; one undo restores both', () => {
    const spreadId = matchedSpreadUnderPillows();
    const past = state().past.length;
    const plan = state().applyMatchPicks([{ entry: entry('box', { candidates: [cand('p1')] }), productId: 'p1' }], { allowEdited: true, removeItemIds: [spreadId] });
    expect(plan!.skipped).toEqual([]);
    expect(plan!.placed).toHaveLength(1);
    expect(state().past.length).toBe(past + 1);
    expect(state().scene!.items.some((i) => i.id === spreadId)).toBe(false);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
    state().undo();
    expect(state().scene!.items.some((i) => i.id === spreadId)).toBe(true);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
  });
});
