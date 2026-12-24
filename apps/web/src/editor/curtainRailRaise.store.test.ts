/**
 * ClickUp z8tj1jaqrq: a WALL rail lower than the curtain hung on it cut through the fabric. It is raised to the curtain's height, as
 * far as the ceiling allows, in the same undo step, and never lowered.
 */
import { describe, expect, it } from 'vitest';
import { railHeight } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { emptySceneOf } from './windowRailStoreScenario';
import { product } from './recessTestKit';
import { type EditorProduct } from './editor.api';
import { raiseWallRail, useEditorStore } from './editor.store';

const window1 = {
  id: 'w',
  wallIndex: 0,
  type: 'WINDOW' as const,
  width: 1.2,
  height: 1.2,
  sillHeight: 0.9,
  offset: 1.4,
  swing: 'NONE' as const,
};
const roomOf = (ceilingHeight = 2.7): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 3),
  ceilingHeight,
  openings: [window1],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const curtain = (id: string, height: number): EditorProduct =>
  product(id, { anchorType: 'WALL', categorySlug: 'perde', width: 1.4, depth: 0.1, height });
const SHORT = curtain('short', 2.1);
const LONG = curtain('long', 2.5);

const store = () => useEditorStore.getState();
const rails = () => store().scene!.curtainRails!;
const itemOf = (id: string) => store().scene!.items.find((i) => i.id === id)!;
const setup = (room = roomOf(), curtainRails: CurtainRail[] = []) =>
  useEditorStore.setState({
    scene: { ...emptySceneOf(), curtainRails },
    room,
    products: { short: SHORT, long: LONG },
    past: [],
    future: [],
    dirty: false,
    selectedId: null,
    curtainLayersEnabled: true,
    placementNotice: null,
  });
/** A wall rail over the window: head 2.1, so it starts at 2.25. */
const wallRail = () => {
  expect(store().addCurtainRail('w', 'WALL')).toBe(true);
  expect(rails()[0]!.height).toBeCloseTo(2.25);
  return rails()[0]!.id;
};
const add = (p: EditorProduct) => {
  const result = store().addItem(p);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
};
/** Two wall rails on wall 0: a high one (2.6) over the left half and a low one (2.25) over the right. */
const twoRails: CurtainRail[] = [
  { id: 'high', wallIndex: 0, offset: 0, length: 1.6, height: 2.6, mount: 'WALL' },
  { id: 'low', wallIndex: 0, offset: 3, length: 1.6, height: 2.25, mount: 'WALL' },
];

describe('a low wall rail is raised to the curtain hung on it', () => {
  it('on add, in one undo step', () => {
    setup();
    wallRail();
    const past = store().past.length;
    const id = add(LONG);
    expect(rails()[0]!.height).toBeCloseTo(2.5);
    expect(itemOf(id).position.y).toBeCloseTo(0);
    expect(store().past).toHaveLength(past + 1);
    store().undo();
    expect(rails()[0]!.height).toBeCloseTo(2.25);
    expect(store().scene!.items).toHaveLength(0);
  });

  it('only as far as the ceiling allows', () => {
    setup(roomOf(2.52));
    wallRail();
    const id = add(LONG);
    expect(rails()[0]!.height).toBeCloseTo(2.47);
    expect(itemOf(id).position.y).toBe(0);
  });

  it('a rail already high enough and a ceiling korniş stay, by reference', () => {
    setup();
    const railId = wallRail();
    add(SHORT);
    const { scene, room, products } = store();
    expect(rails()[0]!.height).toBeCloseTo(2.25);
    expect(raiseWallRail(scene!, room!, products, railId, 2.1)).toBe(scene);
    const korniş = {
      ...scene!,
      curtainRails: [{ ...rails()[0]!, mount: 'CEILING' as const, height: 2 }],
    };
    expect(raiseWallRail(korniş, room!, products, railId, 2.5)).toBe(korniş);
  });

  it('on a layer add, with the other curtains re-hung on the new rod', () => {
    setup();
    const railId = wallRail();
    const first = add(SHORT);
    expect(store().setCurtainRailLayerCount(railId, 2).ok).toBe(true);
    const free = rails()[0]!.layers!.findIndex((l) => l.itemId === undefined);
    expect(store().addCurtainToLayer(railId, free, LONG).ok).toBe(true);
    expect(rails()[0]!.height).toBeCloseTo(2.5);
    expect(itemOf(first).position.y).toBeCloseTo(0.4);
  });

  it('on replacing with a taller one', () => {
    setup();
    wallRail();
    const id = add(SHORT);
    const past = store().past.length;
    expect(store().replaceItem(id, LONG).ok).toBe(true);
    expect(rails()[0]!.height).toBeCloseTo(2.5);
    expect(itemOf(id).position.y).toBeCloseTo(0);
    expect(store().past).toHaveLength(past + 1);
  });

  it('on switching a korniş with a stale low height to a wall rail', () => {
    setup(roomOf(), [
      { id: 'r', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.25, mount: 'CEILING' },
    ]);
    add(LONG);
    store().setCurtainRailMount('r', 'WALL');
    expect(rails()[0]!.height).toBeCloseTo(railHeight(rails()[0]!, store().room!));
    expect(rails()[0]!.height).toBeGreaterThanOrEqual(2.5);
  });

  it('on a move onto a lower rail', () => {
    setup(roomOf(), twoRails);
    const id = add(LONG);
    expect(rails()[1]!.height).toBeCloseTo(2.25);
    store().moveItem(id, { x: 3.8, y: 0, z: 0.22 }, 0);
    expect(rails()[1]!.height).toBeCloseTo(2.5);
    expect(itemOf(id).position.y).toBeCloseTo(0);
  });

  it('on a drag only when it lands, undone as one step; passing over changes nothing', () => {
    setup(roomOf(), twoRails);
    const id = add(LONG);
    const past = store().past.length;
    store().setDragging(true);
    store().moveItem(id, { x: 3.8, y: 0, z: 0.22 }, 0);
    expect(rails()[1]!.height).toBeCloseTo(2.25);
    store().moveItem(id, { x: 0.8, y: 0, z: 0.22 }, 0);
    store().setDragging(false);
    expect(rails()[1]!.height).toBeCloseTo(2.25);

    store().setDragging(true);
    store().moveItem(id, { x: 3.8, y: 0, z: 0.22 }, 0);
    store().setDragging(false);
    expect(rails()[1]!.height).toBeCloseTo(2.5);
    expect(store().past).toHaveLength(past + 1);
    store().undo();
    expect(rails()[1]!.height).toBeCloseTo(2.25);
    expect(itemOf(id).position.x).toBeCloseTo(0.8);
  });

  it('a height set by hand is not below the tallest curtain, up to the ceiling', () => {
    setup();
    const railId = wallRail();
    add(LONG);
    const past = store().past.length;
    store().setCurtainRailHeight(railId, 2.2);
    expect(rails()[0]!.height).toBeCloseTo(2.5);
    expect(store().past).toHaveLength(past);
    store().setCurtainRailHeight(railId, 2.6);
    expect(rails()[0]!.height).toBeCloseTo(2.6);
  });
});
