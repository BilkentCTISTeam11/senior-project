import { beforeEach, describe, expect, it } from 'vitest';
import { designOf, effectiveRoom, resolveFloorPlacement } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { buildPlacedItem } from '../buildPlacedItem';
import { placementHintOf } from '../editor.store';
import { hostItem, loadScene, product, room as flatRoom, state } from '../recessTestKit';
import { joineryPlacementInput } from './placementObstacles';

/** Room 6 x 6, 3 m high, no raised areas. A TV unit stands on wall 0 (z = 0) from x = 1 to 3: footprint z 0..0.4, y 0.3..0.85. */
const walled = { ...flatRoom, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] };
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const sofa = product('sofa', { anchorType: 'FLOOR', width: 1.8, depth: 0.9, height: 0.8 });
const lamp = product('lamp', { anchorType: 'WALL', width: 0.2, depth: 0.2, height: 0.3 });
const rug = product('rug', { anchorType: 'FLOOR', width: 1.5, depth: 1, height: 0.02, categorySlug: 'hali' });
const tv = { id: 'tv', kind: 'JOINERY', wallId: 'w0', from: 1, to: 3, depth: 0.4, height: 0.55, baseY: 0.3, type: 'tv-unit' };
const sceneWith = (items: PlacedItem[], zones: unknown[] = [tv]) => ({ ...emptyScene('r'), items, designZones: zones } as never);
const item = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => hostItem(id, productId, { position: { x, y: 0, z }, ...extra });
const pos = (id: string) => state().scene!.items.find((i) => i.id === id)!.position;
const codes = () => (state().validation?.issues ?? []).map((i) => i.code);

beforeEach(() => {
  state().setDragging(false);
});

describe('joineryPlacementInput', () => {
  it('is empty for a room without obstacles (the exact old path) and carries the obstacles and the height with them', () => {
    expect(joineryPlacementInput(effectiveRoom(walled, emptyScene('r')), 0.9)).toEqual({});
    const eff = effectiveRoom(walled, sceneWith([]));
    const input = joineryPlacementInput(eff, 0.9);
    expect(input.itemHeight).toBe(0.9);
    expect(input.obstacles).toBe(designOf(eff).obstacles);
  });
});

describe('moving a floor item into joinery (a FLAT room: the rules run because the layer has obstacles)', () => {
  it('a move into the box is held where the item was, and the hint says joinery', () => {
    loadScene(sceneWith([item('c', 'chair', 4, 2)]), [chair], walled);
    state().setDragging(true);
    state().moveItem('c', { x: 2, y: 0, z: 0.3 }, undefined, { snap: false });
    expect(pos('c')).toMatchObject({ x: 4, z: 2 });
    expect(state().placementHint).toMatchObject({ kind: 'joinery' });
    expect(placementHintOf({ y: 0, position: [2, 0.3], levelId: 'base', reason: 'BLOCKED_JOINERY' } as never, 0)).toMatchObject({ kind: 'joinery', seq: 1 });
  });

  it('a move clear of the box goes through, and a move beside it is free', () => {
    loadScene(sceneWith([item('c', 'chair', 4, 2)]), [chair], walled);
    state().moveItem('c', { x: 2, y: 0, z: 1.5 }, undefined, { snap: false });
    expect(pos('c')).toMatchObject({ x: 2, z: 1.5 });
    state().moveItem('c', { x: 4.5, y: 0, z: 0.3 }, undefined, { snap: false });
    expect(pos('c')).toMatchObject({ x: 4.5, z: 0.3 });
  });

  it('a rug is exempt (it lies flat), like it is for structures', () => {
    loadScene(sceneWith([item('r', 'rug', 4, 2)]), [rug], walled);
    state().moveItem('r', { x: 2, y: 0, z: 0.5 }, undefined, { snap: false });
    expect(pos('r')).toMatchObject({ x: 2, z: 0.5 });
  });

  it('a design without joinery moves exactly as before (no hint, no hold)', () => {
    loadScene({ ...emptyScene('r'), items: [item('c', 'chair', 4, 2)] }, [chair], walled);
    state().setDragging(true);
    state().moveItem('c', { x: 2, y: 0, z: 0.3 }, undefined, { snap: false });
    expect(pos('c')).toMatchObject({ x: 2, z: 0.3 });
    expect(state().placementHint).toBeNull();
  });
});

describe('the validator agrees (a wall lamp above the unit is allowed)', () => {
  it('a sofa standing in the unit is a BLOCK; a wall lamp above it is not', () => {
    loadScene(sceneWith([item('s', 'sofa', 2, 0.5)]), [sofa], walled);
    expect(codes()).toContain('JOINERY_ITEM_OVERLAP');
    const hung = hostItem('l', 'lamp', { anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1.5, z: 0.1 }, rotationY: 0 } as Partial<PlacedItem>);
    loadScene(sceneWith([hung]), [lamp], walled);
    expect(codes()).not.toContain('JOINERY_ITEM_OVERLAP');
  });
});

describe('adding and captured replacement', () => {
  it('buildPlacedItem passes the obstacles on a flat room too: at a BLOCKED position the asked-for position is kept (no previous one to hold), the engine says blocked', () => {
    const scn = sceneWith([]);
    const built = buildPlacedItem(walled, scn, chair, { position: { x: 2, z: 0.3 }, rotationY: 0 });
    expect(built.anchor).toBe('FLOOR');
    expect(built.position).toMatchObject({ x: 2, z: 0.3 });
    // The engine result for the same input: blocked in the box, free outside.
    const eff = effectiveRoom(walled, scn);
    const footprint = { cx: 2, cz: 0.3, width: 0.5, depth: 0.5, rotationY: 0 };
    expect(resolveFloorPlacement({ room: eff, footprint, ...joineryPlacementInput(eff, 0.9) }).reason).toBe('BLOCKED_JOINERY');
    expect(resolveFloorPlacement({ room: eff, footprint: { ...footprint, cz: 2 }, ...joineryPlacementInput(eff, 0.9) }).reason).not.toBe('BLOCKED_JOINERY');
  });

  it('adding an item whose default position is free works unchanged; one on the box is created where asked and flagged', () => {
    loadScene(sceneWith([]), [chair], walled);
    state().addItem(chair, { x: 4.5, z: 3 });
    expect(state().scene!.items).toHaveLength(1);
    expect(codes()).not.toContain('JOINERY_ITEM_OVERLAP');
    state().addItem(chair, { x: 2, z: 0.3 });
    expect(state().scene!.items).toHaveLength(2);
    expect(codes()).toContain('JOINERY_ITEM_OVERLAP');
  });
});

describe('held-move feedback', () => {
  it('the hint is set once when the hold starts and not rewritten on every pointer move (seq stays)', () => {
    loadScene(sceneWith([item('c', 'chair', 4, 2)]), [chair], walled);
    state().setDragging(true);
    state().moveItem('c', { x: 2, y: 0, z: 0.3 }, undefined, { snap: false });
    const first = state().placementHint;
    expect(first).toMatchObject({ kind: 'joinery' });
    state().moveItem('c', { x: 2.1, y: 0, z: 0.3 }, undefined, { snap: false });
    state().moveItem('c', { x: 2.2, y: 0, z: 0.2 }, undefined, { snap: false });
    expect(state().placementHint).toBe(first);
    state().moveItem('c', { x: 4.5, y: 0, z: 3 }, undefined, { snap: false });
    expect(state().placementHint).toBeNull();
  });

  it('a fast drag that jumps over the box is held too (swept from -> target, no tunnelling)', () => {
    loadScene(sceneWith([item('c', 'chair', 0.5, 0.2)]), [chair], walled);
    state().setDragging(true);
    state().moveItem('c', { x: 3.6, y: 0, z: 0.2 }, undefined, { snap: false });
    expect(pos('c')).toMatchObject({ x: 0.5, z: 0.2 });
    expect(state().placementHint).toMatchObject({ kind: 'joinery' });
    // a move that stays clear of the box is free
    state().moveItem('c', { x: 0.5, y: 0, z: 1.5 }, undefined, { snap: false });
    expect(pos('c')).toMatchObject({ x: 0.5, z: 1.5 });
  });
});
