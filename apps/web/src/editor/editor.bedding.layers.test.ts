import { describe, expect, it } from 'vitest';
import { guestsOf } from './guests';
import {
  bedItem, duvetOf, loadBedding, pillow1, pillow2, SEAT_Y, spreadOf, state, throwSmall,
} from './bedding.fixtures';

const guests = () => guestsOf(state().scene!, 'bed');
const of = (productId: string) => guests().find((g) => g.productId === productId)!;
const overlaps = () => state().validation!.issues.filter((i) => i.code === 'ITEM_OVERLAP');
const SPREAD = 0.012, DUVET = 0.05, THROW = 0.05;
const down = (x: number, z: number) => ({ origin: { x, y: 4, z }, direction: { x: 0, y: -1, z: 0 } });
/** Drops `product` on the bed at (x, z) through the surface pick. */
const dropAt = (product: Parameters<ReturnType<typeof state>['addItem']>[0], x: number, z: number) => {
  expect(state().addItem(product).ok).toBe(true);
  state().previewSurface(down(x, z).origin, down(x, z).direction);
  expect(state().surfacePick!.reason).toBeNull();
  expect(state().placeSurface()).toBe(true);
};

describe('task 66-D part 4: the layer lift', () => {
  it('pillows are added on a full-cover bedspread: no overlap warning, they rest on it', () => {
    loadBedding([bedItem(160)]);
    expect(state().addOnTop('bed', spreadOf(160)).ok).toBe(true);
    expect(state().addOnTop('bed', pillow2).ok).toBe(true);
    expect(state().addOnTop('bed', pillow1).ok).toBe(true); // the head zone is taken: the free-spot search treats the spread as free space
    expect(guests()).toHaveLength(3);
    expect(of('spread-160').position.y).toBeCloseTo(SEAT_Y, 6);
    for (const pillow of [of('pillow-2'), of('pillow-1')]) expect(pillow.position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
    expect(overlaps()).toEqual([]);
    expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });

  it('a pillow dropped on the duvet rests on it; a pillow over a throw over the duvet stacks', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', duvetOf(160));
    dropAt(throwSmall, 3, 3.4);
    expect(of('throw-small').position.y).toBeCloseTo(SEAT_Y + DUVET, 6);
    dropAt(pillow1, 3, 3.4);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + DUVET + THROW, 6);
    expect(overlaps()).toEqual([]);
  });

  it('two duvets on one bed still warn: only different layers overlap by design', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', duvetOf(160));
    dropAt(duvetOf(160), 3, 3.4);
    expect(overlaps()).toHaveLength(1);
  });

  it('dragging a pillow over the duvet keeps its lift, and back at the head it settles to the seat; one undo per drag', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', duvetOf(160));
    state().addOnTop('bed', pillow1);
    const pillow = of('pillow-1');
    expect(pillow.position.y).toBeCloseTo(SEAT_Y, 6);
    const past = state().past.length;
    state().select(pillow.id);
    state().setDragging(true);
    state().moveSurfaceGuest(pillow.id, down(3, 3.4).origin, down(3, 3.4).direction);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + DUVET, 6);
    state().moveSurfaceGuest(pillow.id, down(3.2, 3.6).origin, down(3.2, 3.6).direction);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + DUVET, 6); // the lift is kept while the drag goes on
    state().setDragging(false);
    expect(state().past.length).toBe(past + 1);
    state().setDragging(true);
    state().moveSurfaceGuest(pillow.id, down(3, 2.3).origin, down(3, 2.3).direction);
    state().setDragging(false);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y, 6);
    state().undo();
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + DUVET, 6);
    expect(overlaps()).toEqual([]);
  });

  it('deleting the bedspread re-seats the pillows in the same commit; undo restores the lift', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', spreadOf(160));
    state().addOnTop('bed', pillow2);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
    const past = state().past.length;
    state().requestRemoveItem(of('spread-160').id);
    expect(state().past.length).toBe(past + 1);
    expect(guests().map((g) => g.productId)).toEqual(['pillow-2']);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
    state().undo();
    expect(guests()).toHaveLength(2);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
  });

  it('moving the duvet under a pillow lifts it in the same commit, and moving it away settles it again', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', duvetOf(160));
    state().addOnTop('bed', pillow2);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
    const past = state().past.length;
    state().moveItem(of('duvet-160').id, { ...of('duvet-160').position, z: 2.6 });
    expect(state().past.length).toBe(past + 1);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + DUVET, 6);
    state().moveItem(of('duvet-160').id, { ...of('duvet-160').position, z: 3.4 });
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
  });

  it('adding a bedspread under pillows that are already there lifts them', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', pillow2);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
    state().addOnTop('bed', spreadOf(160));
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
  });

  it('the bed carries a lifted pillow rigidly when it moves', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', spreadOf(160));
    state().addOnTop('bed', pillow2);
    state().moveItem('bed', { x: 4, y: 0, z: 4 });
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
    expect(of('pillow-2').position.x).toBeCloseTo(4, 6);
  });
});

describe('task 66-D part 4: the other ways a lower layer changes', () => {
  it('deleting the throw between a duvet and a pillow lowers the pillow onto the duvet', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', duvetOf(160));
    dropAt(throwSmall, 3, 3.4);
    dropAt(pillow1, 3, 3.4);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + DUVET + THROW, 6);
    const past = state().past.length;
    state().requestRemoveItem(of('throw-small').id);
    expect(state().past.length).toBe(past + 1);
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + DUVET, 6);
    state().undo();
    expect(of('pillow-1').position.y).toBeCloseTo(SEAT_Y + DUVET + THROW, 6);
  });

  it('switching a lower layer off the bed (setItemAnchor) settles the pillows in the same commit', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', spreadOf(160));
    state().addOnTop('bed', pillow2);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
    const past = state().past.length;
    expect(state().setItemAnchor(of('spread-160').id, 'FLOOR')).toBe(true);
    expect(state().past.length).toBe(past + 1);
    expect(guests().map((g) => g.productId)).toEqual(['pillow-2']);
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y, 6);
    state().undo();
    expect(of('pillow-2').position.y).toBeCloseTo(SEAT_Y + SPREAD, 6);
  });
});
